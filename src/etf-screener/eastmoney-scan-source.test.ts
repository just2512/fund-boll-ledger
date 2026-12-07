import { describe, expect, it, vi } from 'vitest';
import { fetchEastmoneyEtfScanInput, parseEastmoneyScanDailyPage, parseEastmoneyScanQuote } from './eastmoney-scan-source';

describe('Eastmoney ETF scan response parsing', () => {
  it('requires quote code and a trusted source timestamp', () => {
    const parsed = parseEastmoneyScanQuote({
      data: { f57: '510300', f58: '沪深300ETF', f86: '1796622000' },
    }, '510300');
    expect(parsed.code).toBe('510300');
    expect(parsed.name).toBe('沪深300ETF');
    expect(parsed.tradingDate).toMatch(/^2026-\d{2}-\d{2}$/);
    expect(parsed.quoteTime).toContain('北京时间');
  });

  it('rejects quote data for another security', () => {
    expect(() => parseEastmoneyScanQuote({
      data: { f57: '510500', f86: '1796622000' },
    }, '510300')).toThrow('代码不匹配');
  });

  it('parses positive close prices from daily K lines', () => {
    const bars = parseEastmoneyScanDailyPage({
      data: {
        code: '510300',
        klines: [
          '2026-12-03,4.50,4.55,4.60,4.48,1000,4550000,0,0,0,0',
          '2026-12-04,4.55,4.58,4.61,4.53,1200,5496000,0,0,0,0',
        ],
      },
    }, '510300');
    expect(bars).toEqual([
      { date: '2026-12-03', close: 4.55 },
      { date: '2026-12-04', close: 4.58 },
    ]);
  });

  it('rejects malformed daily bars instead of silently dropping them', () => {
    expect(() => parseEastmoneyScanDailyPage({ data: { code: '510300', klines: ['bad,row'] } }, '510300')).toThrow('无效日期或收盘价');
  });

  it('rejects impossible calendar dates in daily K lines', () => {
    expect(() => parseEastmoneyScanDailyPage({
      data: { code: '510300', klines: ['2026-02-30,4.50,4.55,4.60,4.48,1000,4550000,0,0,0,0'] },
    }, '510300')).toThrow('无效日期或收盘价');
  });

  it('rejects history for another security', () => {
    expect(() => parseEastmoneyScanDailyPage({
      data: { code: '159915', klines: [] },
    }, '510300')).toThrow('代码不匹配');
  });
  it('reports user cancellation separately from request timeout', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      }),
    ));
    const controller = new AbortController();
    const pending = fetchEastmoneyEtfScanInput('510300', 'SH', '沪深300ETF', controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow('ETF 扫描已取消');
    vi.unstubAllGlobals();
  });
});
