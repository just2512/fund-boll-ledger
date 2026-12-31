import { afterEach, describe, expect, it, vi } from 'vitest';
import { invoke, isTauri, type InvokeArgs } from '@tauri-apps/api/core';
import { fetch as tauriHttpFetch } from '@tauri-apps/plugin-http';
import { fetchWithTransientRetry } from './eastmoney-request';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: vi.fn(() => false), invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));

afterEach(() => {
  vi.mocked(isTauri).mockReturnValue(false);
  vi.mocked(tauriHttpFetch).mockReset();
  vi.mocked(invoke).mockReset();
  vi.unstubAllGlobals();
});

/** Native response body as produced by the `eastmoney_ipv4_fetch` Rust command. */
function nativeResponse(body: string, status = 200, headers: Record<string, string> = {}): string {
  return JSON.stringify({
    status,
    headers: Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
    body,
    requestId: '1',
    resolvedIpv4: ['117.184.38.143:443'],
  });
}

describe('Eastmoney transient request retry', () => {
  it('uses the Rust-backed Tauri HTTP client in the native application', async () => {
    const url = 'https://example.test/data';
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

  it('does not repeat a request when the required history TLS backend is unavailable', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(invoke).mockRejectedValue(new Error(
      'EASTMONEY_TLS_BACKEND_UNAVAILABLE: no OpenSSL-compatible curl.exe installed',
    ));

    await expect(fetchWithTransientRetry(
      'https://push2his.eastmoney.com/api/qt/stock/kline/get',
      {},
      '东方财富行情',
    )).rejects.toThrow('EASTMONEY_TLS_BACKEND_UNAVAILABLE');
    expect(vi.mocked(invoke)).toHaveBeenCalledTimes(1);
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

describe('Eastmoney native IPv4 request path', () => {
  it('sends the two Eastmoney hosts through the IPv4 Rust command and keeps the response body', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    for (const url of [
      'https://push2.eastmoney.com/api/qt/stock/get?secid=1.510300',
      'https://push2.eastmoney.com/api/qt/ulist.np/get?secids=1.510300',
      'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=1.510300',
    ]) {
      vi.mocked(invoke).mockReset();
      vi.mocked(invoke).mockResolvedValue(JSON.parse(nativeResponse('{"ok":true}')));
      const browserFetch = vi.fn();
      vi.stubGlobal('fetch', browserFetch);

      const response = await fetchWithTransientRetry(url, {}, '东方财富行情');

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
      expect(invoke).toHaveBeenCalledWith('eastmoney_ipv4_fetch', expect.objectContaining({
        request: expect.objectContaining({ url, headers: expect.any(Array) }),
      }));
      expect(browserFetch).not.toHaveBeenCalled();
    }
  });

  it('routes the SZSE official ETF report endpoint through the native IPv4 command', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    const url = new URL('https://fund.szse.cn/api/report/ShowReport/data');
    url.searchParams.set('SHOWTYPE', 'JSON');
    url.searchParams.set('CATALOGID', '1000_lf');
    url.searchParams.set('TABKEY', 'tab1');
    url.searchParams.set('selectJjlb', 'ETF');
    url.searchParams.set('PAGENO', '1');
    const referer = 'https://fund.szse.cn/marketdata/etf/';
    const body = '[{"metadata":{"recordcount":0},"data":[]}]';
    vi.mocked(invoke).mockResolvedValue(JSON.parse(nativeResponse(body)));

    const response = await fetchWithTransientRetry(
      url,
      { headers: { Referer: referer } },
      'SZSE official ETF list',
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(body);
    expect(invoke).toHaveBeenCalledWith('eastmoney_ipv4_fetch', {
      request: expect.objectContaining({
        url: url.href,
        headers: expect.arrayContaining(['referer: https://fund.szse.cn/marketdata/etf/']),
        requestId: expect.any(String),
      }),
    });
    expect(tauriHttpFetch).not.toHaveBeenCalled();
  });

  it('routes the SZSE www official stock report endpoint through the native IPv4 command', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    const url = new URL('https://www.szse.cn/api/report/ShowReport/data');
    url.searchParams.set('SHOWTYPE', 'JSON');
    url.searchParams.set('CATALOGID', '1110');
    url.searchParams.set('TABKEY', 'tab1');
    url.searchParams.set('PAGENO', '1');
    const body = '[{"metadata":{"recordcount":0},"data":[]}]';
    vi.mocked(invoke).mockResolvedValue(JSON.parse(nativeResponse(body)));

    const response = await fetchWithTransientRetry(
      url,
      { headers: { Referer: 'https://www.szse.cn/' } },
      'SZSE official stock list',
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(body);
    expect(invoke).toHaveBeenCalledWith('eastmoney_ipv4_fetch', {
      request: expect.objectContaining({
        url: url.href,
        headers: expect.arrayContaining(['referer: https://www.szse.cn/']),
        requestId: expect.any(String),
      }),
    });
    expect(tauriHttpFetch).not.toHaveBeenCalled();
  });

  it('keeps unapproved paths on the existing plugin fetch instead of widening the native allowlist', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(tauriHttpFetch).mockResolvedValue(new Response('ok', { status: 200 }));

    await fetchWithTransientRetry('https://fund.szse.cn/other/path', {}, 'other SZSE path');

    expect(tauriHttpFetch).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalled();
  });
  it('keeps non-Eastmoney URLs on the existing plugin fetch in the native app', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(tauriHttpFetch).mockResolvedValue(new Response('ok', { status: 200 }));
    vi.mocked(invoke).mockResolvedValue(JSON.parse(nativeResponse('ok')));

    await fetchWithTransientRetry('https://example.test/data', {}, '其它来源');

    expect(tauriHttpFetch).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('keeps the browser fetch path unchanged when not running in Tauri', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await fetchWithTransientRetry('https://push2his.eastmoney.com/api/qt/stock/kline/get', {}, '东方财富行情');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalled();
    expect(tauriHttpFetch).not.toHaveBeenCalled();
  });

  it('removes the native AbortSignal listener after a request settles', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(invoke).mockResolvedValue(JSON.parse(nativeResponse('ok')));
    const controller = new AbortController();

    const response = await fetchWithTransientRetry(
      'https://push2.eastmoney.com/api/qt/stock/get?secid=1.510300',
      { signal: controller.signal },
      '东方财富行情',
    );

    expect(response.status).toBe(200);
    vi.mocked(invoke).mockClear();
    controller.abort();
    // A completed request must not retain a listener that issues a stale cancel command.
    expect(invoke).not.toHaveBeenCalled();
  });

  it('preserves the Retry-After header so existing retry rules still apply', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(invoke)
      .mockResolvedValueOnce(JSON.parse(nativeResponse('slow down', 429, { 'Retry-After': '0' })))
      .mockResolvedValueOnce(JSON.parse(nativeResponse('{"ok":true}')));

    const response = await fetchWithTransientRetry(
      'https://push2his.eastmoney.com/api/qt/stock/kline/get',
      {},
      '东方财富行情',
    );

    expect(response.status).toBe(200);
    expect(vi.mocked(invoke)).toHaveBeenCalledTimes(2);
  });

  it('retries retryable native statuses at most twice and surfaces the final status', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(invoke).mockResolvedValue(JSON.parse(nativeResponse('busy', 503, { 'Retry-After': '0' })));

    await expect(fetchWithTransientRetry(
      'https://push2his.eastmoney.com/api/qt/stock/kline/get',
      {},
      '东方财富行情',
    )).rejects.toThrow('东方财富行情 HTTP 503');
    expect(vi.mocked(invoke)).toHaveBeenCalledTimes(3);
  });

  it('does not retry a non-retryable native status', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(invoke).mockResolvedValue(JSON.parse(nativeResponse('bad', 404)));

    await expect(fetchWithTransientRetry(
      'https://push2.eastmoney.com/api/qt/stock/get',
      {},
      '东方财富行情',
    )).rejects.toThrow('东方财富行情 HTTP 404');
    expect(vi.mocked(invoke)).toHaveBeenCalledTimes(1);
  });

  it('cancels the in-flight native request when the AbortSignal fires', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    const inFlightRequestIds: string[] = [];
    vi.mocked(invoke).mockImplementation((command: string, args?: InvokeArgs) => {
      if (command === 'eastmoney_ipv4_fetch') {
        // Remember the handle the caller handed us so cancellation can target it.
        const request = (args as { request?: { requestId?: string } } | undefined)?.request;
        const id = request?.requestId ?? '';
        inFlightRequestIds.push(id);
        // Never settles on its own: only the abort listener settles this test.
        return new Promise(() => undefined);
      }
      return Promise.resolve(undefined);
    });
    const controller = new AbortController();
    const pending = fetchWithTransientRetry(
      'https://push2his.eastmoney.com/api/qt/stock/kline/get',
      { signal: controller.signal },
      '东方财富行情',
    );
    // Let the native request register its abort listener before cancelling.
    await Promise.resolve();
    await Promise.resolve();
    controller.abort();
    // Give the abort listener a microtask turn to run.
    await Promise.resolve();

    expect(inFlightRequestIds).toHaveLength(1);
    expect(inFlightRequestIds[0]).not.toBe('');
    expect(vi.mocked(invoke)).toHaveBeenCalledWith(
      'eastmoney_ipv4_cancel',
      { requestId: inFlightRequestIds[0] },
    );
    await pending.catch(() => undefined);
  });

  it('keeps the SSE official host on the existing plugin HTTP path', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(tauriHttpFetch).mockResolvedValue(new Response('ok', { status: 200 }));
    vi.mocked(invoke).mockResolvedValue(JSON.parse(nativeResponse('ok')));

    await fetchWithTransientRetry('https://query.sse.com.cn/commonSoaQuery.do', {}, 'SSE');

    expect(invoke).not.toHaveBeenCalled();
    expect(tauriHttpFetch).toHaveBeenCalledTimes(1);
  });
});
