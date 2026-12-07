import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchEastmoneyEtfScanInput } from './eastmoney-scan-source';
import { fetchEastmoneyEtfUniverse } from './eastmoney-universe';
import { runEastmoneyEtfScan } from './scan-runner';

vi.mock('./eastmoney-scan-source', () => ({ fetchEastmoneyEtfScanInput: vi.fn() }));
vi.mock('./eastmoney-universe', () => ({ fetchEastmoneyEtfUniverse: vi.fn() }));

describe('runEastmoneyEtfScan', () => {
  beforeEach(() => vi.resetAllMocks());

  it('retains failed securities with their reasons and reports progress', async () => {
    vi.mocked(fetchEastmoneyEtfUniverse).mockResolvedValue({
      schemaVersion: 1,
      source: 'eastmoney-clist',
      fetchedAt: '2026-12-07T06:00:00.000Z',
      total: 2,
      count: 2,
      rows: [
        { code: '510300', name: '沪深300ETF', exchange: 'SH', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown', classificationSource: 'eastmoney-clist' },
        { code: '159915', name: '创业板ETF', exchange: 'SZ', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown', classificationSource: 'eastmoney-clist' },
      ],
    });
    vi.mocked(fetchEastmoneyEtfScanInput)
      .mockRejectedValueOnce(new Error('历史行情请求失败'))
      .mockRejectedValueOnce(new Error('报价时间戳无效'));

    const progress: Array<{ completed: number; total: number; failed: number }> = [];
    const snapshot = await runEastmoneyEtfScan(new AbortController().signal, (value) => progress.push(value));

    expect(snapshot.rows.map((row) => row.code)).toEqual(['510300', '159915']);
    expect(snapshot.rows.map((row) => row.issues[0])).toEqual(['历史行情请求失败', '报价时间戳无效']);
    expect(snapshot.rows.every((row) => row.periods.daily.status === 'unavailable')).toBe(true);
    expect(progress.at(-1)).toEqual({ completed: 2, total: 2, failed: 2 });
  });
});
