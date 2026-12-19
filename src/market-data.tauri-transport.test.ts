import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { fetch as tauriHttpFetch } from '@tauri-apps/plugin-http';
import { fetchLatestFallbackQuote, fetchLatestQuote, fetchTencentQuoteBatch, marketQuoteRequestKey } from './market-data';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: vi.fn(), invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));

function nativeResponse(body: string, status = 200): string {
  return JSON.stringify({
    status,
    headers: ['Content-Type: application/json'],
    body,
    requestId: '1',
    resolvedIpv4: ['127.0.0.1:443'],
  });
}

function tencentQuoteBody(code = '510300'): string {
  const fields = Array.from({ length: 50 }, () => '');
  fields[0] = '1';
  fields[1] = '沪深300ETF';
  fields[2] = code;
  fields[3] = '4.125';
  fields[4] = '4.000';
  fields[30] = '20261218150000';
  fields[32] = '3.13';
  return `v_sh${code}="${fields.join('~')}";`;
}

function baiduQuoteBody(code = '510300'): string {
  return JSON.stringify({
    ResultCode: '0',
    Result: {
      code,
      name: '沪深300ETF',
      cur: { price: '4.125', increase: '0.125', ratio: '3.13' },
    },
  });
}

afterEach(() => {
  vi.mocked(isTauri).mockReset();
  vi.mocked(invoke).mockReset();
  vi.mocked(tauriHttpFetch).mockReset();
  vi.unstubAllGlobals();
});

describe('Tauri market-data transport', () => {
  it('routes Eastmoney market-data requests through the native IPv4 command', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    const browserFetch = vi.fn();
    vi.stubGlobal('fetch', browserFetch);
    vi.mocked(invoke).mockResolvedValue(JSON.parse(nativeResponse(JSON.stringify({
      data: { f57: '510300', f58: '沪深300ETF', f43: '4.125', f60: '4.000', f86: '1797577200' },
    }))));

    const quote = await fetchLatestQuote({ code: '510300', market: '沪市' });

    expect(quote).toMatchObject({ code: '510300', price: '4.125', previousClose: '4.000', source: '东方财富' });
    expect(invoke).toHaveBeenCalledWith('eastmoney_ipv4_fetch', {
      request: expect.objectContaining({
        url: expect.stringContaining('https://push2.eastmoney.com/api/qt/stock/get?'),
        requestId: expect.any(String),
      }),
    });
    expect(tauriHttpFetch).not.toHaveBeenCalled();
    expect(browserFetch).not.toHaveBeenCalled();
  });

  it('falls back to Tencent through the Tauri Rust HTTP backend instead of WebView fetch', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    const browserFetch = vi.fn();
    vi.stubGlobal('fetch', browserFetch);
    vi.mocked(invoke).mockRejectedValue(new Error('Eastmoney native transport failed'));
    vi.mocked(tauriHttpFetch).mockResolvedValue(new Response(tencentQuoteBody(), { status: 200 }));

    const quote = await fetchLatestQuote({ code: '510300', market: '沪市' });

    expect(quote).toMatchObject({ code: '510300', price: '4.125', previousClose: '4.000', source: '腾讯行情' });
    expect(tauriHttpFetch).toHaveBeenCalledWith(
      expect.stringContaining('https://qt.gtimg.cn/q=sh510300'),
      expect.objectContaining({ cache: 'no-store' }),
    );
    expect(browserFetch).not.toHaveBeenCalled();
  });

  it('propagates caller cancellation to the in-flight Tauri Rust HTTP request', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    let observedSignal: AbortSignal | undefined;
    vi.mocked(tauriHttpFetch).mockImplementation((_input, init) => new Promise<Response>((_resolve, reject) => {
      observedSignal = init?.signal ?? undefined;
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('请求已取消', 'AbortError'));
      }, { once: true });
    }));
    const controller = new AbortController();

    const pending = fetchLatestFallbackQuote({ code: '510300', market: '沪市' }, controller.signal);
    await vi.waitFor(() => expect(observedSignal).toBeDefined());
    controller.abort();

    await expect(pending).rejects.toThrow('行情请求已取消');
    expect(observedSignal?.aborted).toBe(true);
  });

  it('falls back to Baidu through the Tauri Rust HTTP backend when Tencent also fails', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    const browserFetch = vi.fn();
    vi.stubGlobal('fetch', browserFetch);
    vi.mocked(invoke).mockRejectedValue(new Error('Eastmoney native transport failed'));
    vi.mocked(tauriHttpFetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith('https://qt.gtimg.cn/')) throw new Error('Tencent unavailable');
      if (url.startsWith('https://finance.pae.baidu.com/')) return new Response(baiduQuoteBody(), { status: 200 });
      throw new Error('unexpected URL ' + url);
    });

    const quote = await fetchLatestQuote({ code: '510300', market: '沪市' });

    expect(quote).toMatchObject({ code: '510300', price: '4.125', source: '百度行情' });
    expect(tauriHttpFetch).toHaveBeenCalledWith(
      expect.stringContaining('https://finance.pae.baidu.com/vapi/v1/getquotation'),
      expect.objectContaining({ cache: 'no-store' }),
    );
    expect(browserFetch).not.toHaveBeenCalled();
  });

  it('routes the scanner Tencent batch quote request through the Tauri Rust HTTP backend', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    const browserFetch = vi.fn();
    vi.stubGlobal('fetch', browserFetch);
    vi.mocked(tauriHttpFetch).mockResolvedValue(new Response(
      `${tencentQuoteBody('510300')}\nv_sz159915="";`,
      { status: 200 },
    ));

    const requests = [
      { code: '510300', market: '沪市' as const },
      { code: '159915', market: '深市' as const },
    ];
    const quotes = await fetchTencentQuoteBatch(requests);

    expect(quotes.get(marketQuoteRequestKey(requests[0]))).toMatchObject({
      code: '510300', source: '腾讯行情', price: '4.125',
    });
    expect(tauriHttpFetch).toHaveBeenCalledWith(
      expect.stringContaining('https://qt.gtimg.cn/q=sh510300,sz159915'),
      expect.objectContaining({ cache: 'no-store' }),
    );
    expect(browserFetch).not.toHaveBeenCalled();
  });

  it('keeps the Tauri HTTP capability scoped to the explicit Tencent and Baidu endpoints', () => {
    const capabilities = JSON.parse(readFileSync('src-tauri/capabilities/default.json', 'utf8'));
    const httpPermission = capabilities.permissions.find((permission: { identifier?: string }) =>
      permission.identifier === 'http:default');
    expect(httpPermission.allow.map((entry: { url: string }) => entry.url)).toEqual(expect.arrayContaining([
      'https://qt.gtimg.cn/*',
      'https://ifzq.gtimg.cn/*',
      'https://finance.pae.baidu.com/*',
      'https://sp0.baidu.com/*',
    ]));
  });
});
