import { describe, expect, it, vi } from 'vitest';
import { createHistoryCacheRecord, type HistoryCacheRecord } from './history';
import { runManualEtfScan, type ManualEtfScanDependencies } from './manual-scan';
import { createHistoryCacheRepository, type HistoryCacheDriver } from './history-cache-storage';
import type { ScanUniverseItem } from './official-scan-universe';
import type { ScanInputRow } from './scan-engine';

const item: ScanUniverseItem = {
  code: '510300', name: '沪深300ETF', exchange: 'SH',
  assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown',
};

function weekdays(count: number): string[] {
  const dates: string[] = [];
  const cursor = new Date('2025-01-01T00:00:00.000Z');
  while (dates.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

function ohlcvBars(count: number) {
  return weekdays(count).map((date, index) => {
    const close = 3 + index * 0.002;
    return { date, close, open: close - 0.01, high: close + 0.02, low: close - 0.02, volume: 1000 + index, amount: 1_000_000 + index };
  });
}

function inputFrom(bars: ReturnType<typeof ohlcvBars>): ScanInputRow {
  const last = bars[bars.length - 1];
  return {
    code: item.code, name: item.name, exchange: item.exchange,
    assetClass: 'unknown', marketScope: 'unknown', instrumentStatus: 'unknown',
    daily: bars, historySource: '东方财富', quoteSource: '东方财富',
    quoteTime: `${last.date} 15:00:00（北京时间）`, tradingDate: last.date,
  };
}

function memoryRepository() {
  const values = new Map<string, unknown>();
  const driver: HistoryCacheDriver = {
    get: vi.fn(async (key: string) => values.get(key)),
    put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
  };
  return { values, repository: createHistoryCacheRepository(driver) };
}

function depsFor(
  repository: ReturnType<typeof createHistoryCacheRepository>,
  bars: ReturnType<typeof ohlcvBars>,
  loadDailyHistory: ManualEtfScanDependencies['loadDailyHistory'],
  now: string,
): ManualEtfScanDependencies {
  const quote = {
    code: item.code, name: item.name, tradingDate: bars[bars.length - 1].date,
    quoteTime: `${bars[bars.length - 1].date} 14:59:00（北京时间）`, source: '东方财富' as const,
  };
  return {
    loadUniverse: vi.fn(async () => ({ rows: [item] })),
    loadInput: vi.fn(async () => inputFrom(bars)),
    loadQuote: vi.fn(async () => quote),
    loadQuotes: vi.fn(async () => new Map([[`SH:${item.code}`, quote]])),
    loadDailyHistory,
    getHistoryCacheRepository: () => repository,
    now: () => now,
  };
}

describe('OHLCV history cache integration', () => {
  it('stores Eastmoney OHLCV in the production cache after a manual scan', async () => {
    const { values, repository } = memoryRepository();
    const bars = ohlcvBars(220);
    const now = `${bars[bars.length - 1].date}T06:00:00.000Z`;
    const loadDailyHistory = vi.fn(async () => bars);
    await runManualEtfScan(
      new AbortController().signal, () => undefined,
      depsFor(repository, bars, loadDailyHistory, now),
    );
    const record = [...values.values()][0] as HistoryCacheRecord;
    expect(record.provider).toBe('eastmoney');
    expect(record.parserVersion).toBe('eastmoney-kline-v2');
    expect(record.bars).toEqual(bars);
    expect(record.bars[0]).toMatchObject({
      open: expect.any(Number), high: expect.any(Number), low: expect.any(Number),
      volume: expect.any(Number), amount: expect.any(Number),
    });
  });

  it('isolates a close-only v1 Eastmoney cache from the v2 OHLCV parser', async () => {
    const { values, repository } = memoryRepository();
    const bars = ohlcvBars(220);
    const now = `${bars[bars.length - 1].date}T06:00:00.000Z`;
    const closeOnly = bars.map(({ date, close }) => ({ date, close }));
    await repository.save(createHistoryCacheRecord({
      identity: {
        assetType: 'etf', code: item.code, exchange: item.exchange, provider: 'eastmoney',
        adjustment: 'none', timeframe: '1d', schemaVersion: 1, parserVersion: 'eastmoney-kline-v1',
      },
      fetchedAt: now,
      bars: closeOnly,
    }));
    const loadDailyHistory = vi.fn(async () => bars);
    await runManualEtfScan(
      new AbortController().signal, () => undefined,
      depsFor(repository, bars, loadDailyHistory, now),
    );
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    const records = [...values.values()] as HistoryCacheRecord[];
    expect(records).toEqual(expect.arrayContaining([
      expect.objectContaining({ parserVersion: 'eastmoney-kline-v2', bars }),
    ]));
  });
});
