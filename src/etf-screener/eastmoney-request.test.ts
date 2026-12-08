import { afterEach, describe, expect, it, vi } from 'vitest';
import { isTauri } from '@tauri-apps/api/core';
import { fetch as tauriHttpFetch } from '@tauri-apps/plugin-http';
import { fetchWithTransientRetry } from './eastmoney-request';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: vi.fn(() => false) }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));

afterEach(() => {
  vi.mocked(isTauri).mockReturnValue(false);
  vi.mocked(tauriHttpFetch).mockReset();
  vi.unstubAllGlobals();
});

describe('Eastmoney transient request retry', () => {
  it('uses the Rust-backed Tauri HTTP client in the native application', async () => {
    const url = 'https://push2.eastmoney.com/api/qt/clist/get?pn=1';
    const controller = new AbortController();
    const browserFetch = vi.fn();
    vi.stubGlobal('fetch', browserFetch);
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(tauriHttpFetch).mockResolvedValue(new Response('{"ok":true}', {status: 200}));

    const response = await fetchWithTransientRetry(url, {signal: controller.signal}, '东方财富 ETF 列表');

    expect(response.status).toBe(200);
    expect(tauriHttpFetch).toHaveBeenCalledWith(url, {signal: controller.signal});
    expect(browserFetch).not.toHaveBeenCalled();
  });

  it('honors Retry-After on HTTP 429 and succeeds on the next attempt', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('rate limited', {
        status: 429,
        headers: { 'Retry-After': '0' },
      }))
      .mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const response = await fetchWithTransientRetry('https://example.test/data', {}, '东方财富行情');

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('cancels a retryable response body before issuing the next attempt', async () => {
    let bodyCancelled = false;
    const firstBody = new ReadableStream<Uint8Array>({
      cancel() { bodyCancelled = true; },
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(firstBody, {
        status: 429,
        headers: { 'Retry-After': '0' },
      }))
      .mockImplementationOnce(async () => {
        expect(bodyCancelled).toBe(true);
        return new Response('{"ok":true}', { status: 200 });
      });
    vi.stubGlobal('fetch', fetchMock);

    const response = await fetchWithTransientRetry('https://example.test/data', {}, '东方财富行情');

    expect(response.status).toBe(200);
    expect(bodyCancelled).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries transient 5xx at most twice after the first attempt', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValue(new Response('upstream error', {
        status: 503,
        headers: { 'Retry-After': '0' },
      }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchWithTransientRetry('https://example.test/data', {}, '东方财富行情'))
      .rejects.toThrow('东方财富行情 HTTP 503');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not retry permanent 4xx responses', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('bad request', { status: 400 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchWithTransientRetry('https://example.test/data', {}, '东方财富行情'))
      .rejects.toThrow('东方财富行情 HTTP 400');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not issue a request after cancellation', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    controller.abort();

    await expect(fetchWithTransientRetry('https://example.test/data', {
      signal: controller.signal,
    }, '东方财富行情')).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
