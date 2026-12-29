import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHistoryCacheRecord, type HistoryCacheRecord } from './history';
import { runManualEtfScan, type ManualEtfScanDependencies } from './manual-scan';
import { createHistoryCacheRepository, type HistoryCacheDriver } from './history-cache-storage';
import type { EastmoneyEtfDailyHistoryRequest } from './eastmoney-scan-source';
import type { ScanUniverseItem } from './official-scan-universe';
import { emptyFilterConfig } from './presets';
import { fetchNoAdjustTechnicalHistoryFromProvider } from '../market-data';

vi.mock('../market-data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../market-data')>();
  return { ...actual, fetchNoAdjustTechnicalHistoryFromProvider: vi.fn() };
});

const TRADING_DATE = '2026-12-14';
const AFTER_CLOSE_FETCHED_AT = '2026-12-14T07:30:00.000Z';

function weekdaysEnding(endDate: string, count: number): Array<{ date: string; close: number }> {
  const cursor = new Date(`${endDate}T00:00:00.000Z`);
  const bars: Array<{ date: string; close: number }> = [];
  while (bars.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) {
      bars.unshift({ date: cursor.toISOString().slice(0, 10), close: 3 + bars.length * 0.001 });
    }
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return bars;
}

function item(): ScanUniverseItem {
  return {
    code: '510300',
    name: '510300ETF',
    exchange: 'SH',
    assetClass: 'unknown',
    marketScope: 'unknown',
    listingDate: 'unknown',
    instrumentStatus: 'unknown',
  };
}

function quote(target: ScanUniverseItem) {
  return {
    code: target.code,
    name: target.name,
    tradingDate: TRADING_DATE,
    quoteTime: `${TRADING_DATE} 15:00:00（北京时间）`,
    source: '东方财富' as const,
  };
}

async function saveCache(
  repository: ReturnType<typeof createHistoryCacheRepository>,
  target: ScanUniverseItem,
  provider: 'eastmoney' | 'BaoStock' | '腾讯行情',
  bars: Array<{ date: string; close: number }>,
  fetchedAt: string,
): Promise<void> {
  const parserVersion = provider === 'eastmoney'
    ? 'eastmoney-kline-v2'
    : provider === 'BaoStock'
      ? 'baostock-rust-v1'
      : 'tencent-kline-v1';
  await repository.save(createHistoryCacheRecord({
    identity: {
      assetType: 'etf',
      code: target.code,
      exchange: target.exchange,
      provider,
      adjustment: 'none',
      timeframe: '1d',
      schemaVersion: 1,
      parserVersion,
    },
    fetchedAt,
    bars,
  }));
}

function repositoryFixture() {
  const values = new Map<string, unknown>();
  const driver: HistoryCacheDriver = {
    get: vi.fn(async (key: string) => values.get(key)),
    put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
    getAll: vi.fn(async () => [...values.entries()].map(([key, value]) => ({ key, value }))),
  };
  return { values, driver, repository: createHistoryCacheRepository(driver) };
}

function dependencies(
  target: ScanUniverseItem,
  repository: ReturnType<typeof createHistoryCacheRepository>,
  loadDailyHistory: ManualEtfScanDependencies['loadDailyHistory'],
): ManualEtfScanDependencies {
  return {
    loadUniverse: vi.fn(async () => ({ rows: [target] })),
    loadInput: vi.fn(async () => { throw new Error('warm cache must not use the cold scan path'); }),
    loadQuote: vi.fn(async () => { throw new Error('batch quote should be used'); }),
    loadQuotes: vi.fn(async () => new Map([[`${target.exchange}:${target.code}`, quote(target)]])),
    loadDailyHistory,
    getHistoryCacheRepository: () => repository,
    now: () => '2026-12-14T08:00:00.000Z',
  };
}

function dailyOnlyConfig(minBars: number) {
  const base = emptyFilterConfig();
  return {
    ...base,
    daily: { ...base.daily, enabled: true, minBars },
  };
}

describe('same-day complete cache fast path', () => {
  beforeEach(() => {
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset();
  });

  it('reuses a fresh post-close primary cache when no complete fallback cache exists, even below minBars', async () => {
    const { driver, repository } = repositoryFixture();
    const target = item();
    await saveCache(
      repository,
      target,
      'eastmoney',
      weekdaysEnding(TRADING_DATE, 20),
      AFTER_CLOSE_FETCHED_AT,
    );
    const loadDailyHistory = vi.fn(async (
      _item: ScanUniverseItem,
      _signal: AbortSignal,
      _request?: EastmoneyEtfDailyHistoryRequest,
    ) => { throw new Error('same-day complete cache must not request history'); });
    const progress = vi.fn();
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      progress,
      dependencies(target, repository, loadDailyHistory),
      dailyOnlyConfig(30),
    );

    expect(driver.getAll).toHaveBeenCalledTimes(1);
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    expect(snapshot.rows[0].historySource).toBe('东方财富');
    expect(snapshot.rows[0].periods.daily.lastBarDate).toBe(TRADING_DATE);
    expect(snapshot.rows[0].periods.daily.status).toBe('insufficient_history');
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({
      completed: 1, total: 1, failed: 0, cacheHits: 1, cacheMisses: 0, cacheErrors: 0,
    }));
  });

  it('still lets a complete fresh fallback cache win when the fresh primary cache is below minBars', async () => {
    const { repository } = repositoryFixture();
    const target = item();
    await saveCache(
      repository,
      target,
      'eastmoney',
      weekdaysEnding(TRADING_DATE, 20),
      AFTER_CLOSE_FETCHED_AT,
    );
    await saveCache(
      repository,
      target,
      '腾讯行情',
      weekdaysEnding(TRADING_DATE, 70),
      AFTER_CLOSE_FETCHED_AT,
    );
    const loadDailyHistory = vi.fn(async () => { throw new Error('fresh caches must not request history'); });
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(target, repository, loadDailyHistory),
      dailyOnlyConfig(30),
    );

    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    expect(snapshot.rows[0].historySource).toBe('腾讯行情');
    expect(snapshot.rows[0].periods.daily.lastBarDate).toBe(TRADING_DATE);
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
  });
});
