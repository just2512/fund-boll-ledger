import { invoke, isTauri } from '@tauri-apps/api/core';
import { fetch as tauriHttpFetch } from '@tauri-apps/plugin-http';

const MAX_ATTEMPTS = 3;
const BASE_RETRY_DELAY_MS = 300;
const MAX_RETRY_DELAY_MS = 10_000;
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

/** Existing Eastmoney endpoints already using the native IPv4 request. */
const EASTMONEY_NATIVE_HOSTS = ['push2.eastmoney.com', 'push2his.eastmoney.com'];
const SZSE_NATIVE_HOSTS = ['fund.szse.cn', 'www.szse.cn'];
const SZSE_NATIVE_PATH = '/api/report/ShowReport/data';

let nativeRequestSeq = 0;

/** Monotonic sequence so ids stay unique inside the same millisecond. */
function nextNativeRequestSeq(): string {
  nativeRequestSeq += 1;
  return nativeRequestSeq.toString(36);
}

interface NativeEastmoneyResponse {
  status: number;
  headers: string[];
  body: string;
  requestId: string;
  resolvedIpv4: string[];
}

function isNativeIpv4Url(input: RequestInfo | URL): boolean {
  const raw = typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.href
      : input.url;
  try {
    const url = new URL(raw);
    if (EASTMONEY_NATIVE_HOSTS.includes(url.hostname)) return true;
    return url.protocol === 'https:'
      && (url.port === '' || url.port === '443')
      && SZSE_NATIVE_HOSTS.includes(url.hostname)
      && url.pathname === SZSE_NATIVE_PATH;
  } catch {
    return false;
  }
}

function headerLines(headers: Headers): string[] {
  const lines: string[] = [];
  headers.forEach((value, name) => lines.push(`${name}: ${value}`));
  return lines;
}

function toWebResponse(payload: NativeEastmoneyResponse): Response {
  const headers = new Headers();
  for (const line of payload.headers) {
    const separator = line.indexOf(':');
    if (separator <= 0) continue;
    headers.append(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
  }
  return new Response(payload.body, { status: payload.status, headers });
}

/**
 * Tauri production routes the existing Eastmoney endpoints and the one approved
 * SZSE official ETF report endpoint through the Rust command that pins IPv4
 * addresses. Other native requests use Tauri's Rust HTTP backend, which avoids
 * WebView CORS limits; browser requests keep global fetch.
 */
export function fetchWithTauriTransport(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  if (typeof isTauri !== 'function' || !isTauri()) return globalThis.fetch(input, init);
  if (!isNativeIpv4Url(input)) return tauriHttpFetch(input, init);
  const headers = new Headers(init.headers ?? undefined);
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const signal = init.signal ?? undefined;
  // The request id is created here, so cancellation is already bound while the
  // native request is still in flight instead of only after it has returned.
  const requestId = `${Date.now().toString(36)}-${nextNativeRequestSeq()}`;
  const pending = invoke<NativeEastmoneyResponse>('eastmoney_ipv4_fetch', {
    request: { url, headers: headerLines(headers), requestId },
  });
  let onAbort: (() => void) | undefined;
  const cancelled = new Promise<never>((_resolve, reject) => {
    if (!signal) return;
    if (signal.aborted) { reject(new DOMException('请求已取消', 'AbortError')); return; }
    onAbort = () => {
      void invoke('eastmoney_ipv4_cancel', { requestId });
      reject(new DOMException('请求已取消', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
  // The losing branch of the race must not surface as an unhandled rejection.
  const settled = Promise.race([pending, cancelled]);
  pending.catch(() => undefined);
  cancelled.catch(() => undefined);
  return settled
    .finally(() => {
      // A scan shares one AbortSignal across many symbols. Release each listener
      // as soon as its native request settles instead of retaining it until scan end.
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    })
    .then((resolved) => toWebResponse(resolved));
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
 * Retry-After is respected; callers may lower the attempt budget for bounded
 * incremental requests, while the default remains three total attempts.
 */
export async function fetchWithTransientRetry(
  input: RequestInfo | URL,
  init: RequestInit,
  sourceLabel: string,
  maxAttempts = MAX_ATTEMPTS,
): Promise<Response> {
  const signal = init.signal ?? undefined;
  const attempts = Math.max(1, Math.floor(maxAttempts));
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (signal?.aborted) throw new DOMException('请求已取消', 'AbortError');

    let response: Response;
    try {
      response = await fetchWithTauriTransport(input, init);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        signal?.aborted
        || attempt === attempts - 1
        || message.includes('EASTMONEY_TLS_BACKEND_UNAVAILABLE')
      ) throw error;
      await waitForRetry(BASE_RETRY_DELAY_MS * (2 ** attempt), signal);
      continue;
    }

    if (response.ok) return response;
    // Discard non-success bodies before retrying or throwing to release the response stream.
    try { await response.body?.cancel(); } catch { /* Preserve the HTTP status as the primary error. */ }
    if (!RETRYABLE_STATUS.has(response.status) || attempt === attempts - 1) {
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