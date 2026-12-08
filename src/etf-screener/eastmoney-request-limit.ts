const MAX_CONCURRENT_EASTMONEY_REQUESTS = 4;
const MIN_EASTMONEY_REQUEST_INTERVAL_MS = 150;

type ReleasePermit = () => void;

interface RequestWaiter {
  signal?: AbortSignal;
  resolve: (release: ReleasePermit) => void;
  reject: (error: unknown) => void;
  onAbort?: () => void;
}

const waiting: RequestWaiter[] = [];
let activeRequests = 0;
let lastStartedAt = 0;
let nextStartTimer: ReturnType<typeof setTimeout> | undefined;

function cancelledError(): DOMException {
  return new DOMException('请求已取消', 'AbortError');
}

function removeAbortListener(waiter: RequestWaiter): void {
  if (waiter.signal && waiter.onAbort) {
    waiter.signal.removeEventListener('abort', waiter.onAbort);
  }
}

/** FIFO source-level scheduler shared by ETF universe, quote and history requests. */
function drainQueue(): void {
  if (nextStartTimer || activeRequests >= MAX_CONCURRENT_EASTMONEY_REQUESTS) return;

  while (waiting.length > 0) {
    const waiter = waiting[0];
    if (waiter.signal?.aborted) {
      waiting.shift();
      removeAbortListener(waiter);
      waiter.reject(cancelledError());
      continue;
    }

    const now = Date.now();
    // Wall-clock adjustments must not leave the shared queue waiting until an old timestamp.
    if (now < lastStartedAt) lastStartedAt = 0;
    const elapsed = now - lastStartedAt;
    const delay = lastStartedAt === 0
      ? 0
      : Math.max(0, MIN_EASTMONEY_REQUEST_INTERVAL_MS - elapsed);
    if (delay > 0) {
      nextStartTimer = setTimeout(() => {
        nextStartTimer = undefined;
        drainQueue();
      }, delay);
      return;
    }

    waiting.shift();
    removeAbortListener(waiter);
    activeRequests += 1;
    lastStartedAt = now;

    let released = false;
    waiter.resolve(() => {
      if (released) return;
      released = true;
      activeRequests -= 1;
      drainQueue();
    });
    // Schedule the next start independently of request completion, up to the concurrency cap.
    drainQueue();
    return;
  }
}

function acquirePermit(signal?: AbortSignal): Promise<ReleasePermit> {
  if (signal?.aborted) return Promise.reject(cancelledError());

  return new Promise<ReleasePermit>((resolve, reject) => {
    const waiter: RequestWaiter = { signal, resolve, reject };
    waiter.onAbort = () => {
      const index = waiting.indexOf(waiter);
      if (index < 0) return;
      waiting.splice(index, 1);
      removeAbortListener(waiter);
      reject(cancelledError());
      if (waiting.length === 0 && nextStartTimer) {
        clearTimeout(nextStartTimer);
        nextStartTimer = undefined;
      }
      drainQueue();
    };
    waiting.push(waiter);
    signal?.addEventListener('abort', waiter.onAbort, { once: true });
    if (signal?.aborted) waiter.onAbort();
    drainQueue();
  });
}

/**
 * Limit all requests to one provider to four in flight and at least 150 ms
 * between starts. A queued request can be cancelled before it reaches fetch.
 */
export async function runWithEastmoneyRequestLimit<T>(
  signal: AbortSignal | undefined,
  action: () => Promise<T>,
): Promise<T> {
  const release = await acquirePermit(signal);
  try {
    if (signal?.aborted) throw cancelledError();
    return await action();
  } finally {
    release();
  }
}
