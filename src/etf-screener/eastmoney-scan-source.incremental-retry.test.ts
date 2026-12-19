import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchEastmoneyEtfDailyHistory, fetchEastmoneyEtfScanQuote } from './eastmoney-scan-source';

function retryableResponse(): Response {
  return new Response('', { status: 503 });
}

function incrementalSuccess(): Response {
  return new Response(JSON.stringify({
    data: { code: '510300', klines: ['2026-12-14,4.50,4.60,4.70,4.40,1000,4600,0,0,0,0'] },
  }), { status: 200 });
}

describe('Eastmoney incremental retry budget', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.stubGlobal('fetch', vi.fn(async () => retryableResponse()));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('attempts a one-page increment only once and then hands off', async () => {
    await expect(fetchEastmoneyEtfDailyHistory('510300', 'SH', undefined, '2026-12-14'))
      .rejects.toThrow('东方财富行情 HTTP 503');
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it('makes a single request when the one-page increment succeeds', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(incrementalSuccess());
    const bars = await fetchEastmoneyEtfDailyHistory('510300', 'SH', undefined, '2026-12-14');
    expect(bars).toEqual([{
      date: '2026-12-14', close: 4.6, open: 4.5, high: 4.7, low: 4.4, volume: 1000, amount: 4600,
    }]);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it('keeps three attempts for a full cold history page', async () => {
    await expect(fetchEastmoneyEtfDailyHistory('510300', 'SH'))
      .rejects.toThrow('东方财富行情 HTTP 503');
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(3);
  });

  it('keeps three attempts for quote requests', async () => {
    await expect(fetchEastmoneyEtfScanQuote('510300', 'SH'))
      .rejects.toThrow('东方财富行情 HTTP 503');
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(3);
  });

  it('keeps Retry-After retry behavior on the default budget', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response('', { status: 429, headers: { 'Retry-After': '0' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: { f57: '510300', f58: '沪深300ETF', f86: '1796468400' },
      }), { status: 200 }));
    const quote = await fetchEastmoneyEtfScanQuote('510300', 'SH');
    expect(quote.code).toBe('510300');
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
  });

  it('still aborts during a retry wait', async () => {
    let firstCall!: () => void;
    const started = new Promise<void>((resolve) => { firstCall = resolve; });
    vi.mocked(fetch).mockImplementation(async () => {
      firstCall();
      return retryableResponse();
    });
    const controller = new AbortController();
    const pending = expect(fetchEastmoneyEtfDailyHistory('510300', 'SH', controller.signal))
      .rejects.toThrow('ETF 扫描已取消');
    await started;
    controller.abort();
    await pending;
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });
});
