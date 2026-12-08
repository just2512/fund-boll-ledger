import { isTauri } from '@tauri-apps/api/core';
import { fetch as tauriHttpFetch } from '@tauri-apps/plugin-http';

const MAX_ATTEMPTS = 3;
const BASE_RETRY_DELAY_MS = 300;
const MAX_RETRY_DELAY_MS = 10_000;
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

function requestFetch(input: RequestInfo | URL, init: RequestInit): Promise<Response> {
  // Tauri production uses the Rust HTTP client to avoid WebView CORS; browser preview keeps native fetch.
  return isTauri() ? tauriHttpFetch(input, init) : globalThis.fetch(input, init);
}

function retryAfterMilliseconds(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

function waitForRetry(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DOMException('请求已取消', 'AbortError'));
  return new Promise((resolve, reject) => {
    const finish = () => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    };
    const timer = setTimeout(finish, delayMs);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(new DOMException('请求已取消', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Retry only transient transport failures and explicitly retryable HTTP statuses.
 * Retry-After is respected; each request is capped at three total attempts.
 */
export async function fetchWithTransientRetry(
  input: RequestInfo | URL,
  init: RequestInit,
  sourceLabel: string,
): Promise<Response> {
  const signal = init.signal ?? undefined;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    if (signal?.aborted) throw new DOMException('请求已取消', 'AbortError');

    let response: Response;
    try {
      response = await requestFetch(input, init);
    } catch (error) {
      if (signal?.aborted || attempt === MAX_ATTEMPTS - 1) throw error;
      await waitForRetry(BASE_RETRY_DELAY_MS * (2 ** attempt), signal);
      continue;
    }

    if (response.ok) return response;
    // Discard non-success bodies before retrying or throwing to release the response stream.
    try { await response.body?.cancel(); } catch { /* Preserve the HTTP status as the primary error. */ }
    if (!RETRYABLE_STATUS.has(response.status) || attempt === MAX_ATTEMPTS - 1) {
      throw new Error(`${sourceLabel} HTTP ${response.status}`);
    }

    const serverDelay = retryAfterMilliseconds(response.headers.get('Retry-After'));
    const delay = serverDelay ?? BASE_RETRY_DELAY_MS * (2 ** attempt);
    if (delay > MAX_RETRY_DELAY_MS) {
      throw new Error(`${sourceLabel} HTTP ${response.status}（Retry-After 超出单次等待上限）`);
    }
    await waitForRetry(delay, signal);
  }
  throw new Error(`${sourceLabel} 请求重试次数已用尽`);
}
