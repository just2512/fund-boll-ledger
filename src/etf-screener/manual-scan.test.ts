import { describe, expect, it, vi } from 'vitest';
import { runManualEtfScan, type ManualEtfScanDependencies } from './manual-scan';
import type { EtfUniverseItem } from './eastmoney-universe';
import type { ScanInputRow } from './scan-engine';

const universeRows: EtfUniverseItem[] = [
  { code: '510300', name: '沪深300ETF', exchange: 'SH', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown', classificationSource: 'eastmoney-clist' },
  { code: '159915', name: '创业板ETF', exchange: 'SZ', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown', classificationSource: 'eastmoney-clist' },
];

function input(item: EtfUniverseItem): ScanInputRow {
  const daily = Array.from({ length: 220 }, (_, index) => {
    const date = new Date(Date.UTC(2025, 0, 1 + index));
    return { date: date.toISOString().slice(0, 10), close: 3 + index * 0.002 };
  }).filter((bar) => {
    const day = new Date(`${bar.date}T00:00:00.000Z`).getUTCDay();
    return day !== 0 && day !== 6;
  });
  const tradingDate = daily[daily.length - 1].date;
  return {
    code: item.code,
    name: item.name,
    exchange: item.exchange,
    assetClass: 'unknown',
    marketScope: 'unknown',
    instrumentStatus: 'unknown',
    daily,
    historySource: '东方财富',
    quoteSource: '东方财富',
    quoteTime: `${tradingDate} 15:00:00（北京时间）`,
    tradingDate,
  };
}

function dependencies(loadInput: ManualEtfScanDependencies['loadInput']): ManualEtfScanDependencies {
  return {
    loadUniverse: vi.fn(async () => ({ rows: universeRows })),
    loadInput,
  };
}

describe('manual ETF scan orchestration', () => {
  it('builds one confirmed snapshot from same-source ETF rows and reports progress', async () => {
    const onProgress = vi.fn();
    const deps = dependencies(async (item) => input(item));
    const snapshot = await runManualEtfScan(new AbortController().signal, onProgress, deps);

    expect(snapshot.mode).toBe('confirmed');
    expect(snapshot.adjustment).toBe('none');
    expect(snapshot.rows.map((row) => row.code)).toEqual(['510300', '159915']);
    expect(snapshot.rows.every((row) => row.periods.daily.status === 'ready')).toBe(true);
    expect(onProgress).toHaveBeenLastCalledWith({ completed: 2, total: 2, failed: 0 });
  });

  it('keeps a failed ETF visible as an unavailable row with its error reason', async () => {
    const onProgress = vi.fn();
    const deps = dependencies(async (item) => {
      if (item.code === '159915') throw new Error('HTTP 503');
      return input(item);
    });
    const snapshot = await runManualEtfScan(new AbortController().signal, onProgress, deps);

    expect(snapshot.rows).toHaveLength(2);
    expect(snapshot.rows[1].periods.daily.status).toBe('unavailable');
    expect(snapshot.rows[1].issues).toEqual(['HTTP 503']);
    expect(onProgress).toHaveBeenLastCalledWith({ completed: 2, total: 2, failed: 1 });
  });

  it('does not turn an all-failed pool into an empty successful scan', async () => {
    const deps = dependencies(async (item) => { throw new Error(`${item.code} unavailable`); });
    await expect(runManualEtfScan(new AbortController().signal, () => undefined, deps))
      .rejects.toThrow('ETF 行情全部不可用');
  });

  it('does not publish a partial snapshot after cancellation', async () => {
    const controller = new AbortController();
    const deps = dependencies(async (item) => {
      if (item.code === '510300') {
        controller.abort();
        return input(item);
      }
      return input(item);
    });
    await expect(runManualEtfScan(controller.signal, () => undefined, deps))
      .rejects.toThrow('ETF 扫描已取消');
  });
});
