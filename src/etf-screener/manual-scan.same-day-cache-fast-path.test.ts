import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
const PREVIOUS_DATE = '2026-12-11';
const AFTER_CLOSE_FETCHED_AT = '2026-12-14T07:30:00.000Z';
const EASTMONEY_TLS_ERROR = '请求失败：EASTMONEY_TLS_BACKEND_UNAVAILABLE: no OpenSSL-compatible curl.exe installed';
const BAOSTOCK_BLACKLIST_ERROR = 'BAOSTOCK_BLACKLISTED: 10001011 黑名单用户，请与管理员联系';

type TestBar = { date: string; close: number; open: number; high: number; low: number; volume: number; amount: number };

function weekdaysEnding(endDate: string, count: number): TestBar[] {
  const cursor = new Date(`${endDate}T00:00:00.000Z`);
  const bars: TestBar[] = [];
  while (bars.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) {
      const close = 3 + bars.length * 0.001;
      bars.unshift({ date: cursor.toISOString().slice(0, 10), open: close, high: close + 0.01, low: close - 0.01, close, volume: 1000, amount: 100000 });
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
  bars: TestBar[],
  fetchedAt: string,
  options: { historyComplete?: boolean; nextPageEnd?: string } = {},
): Promise<void> {
  const parserVersion = provider === 'eastmoney'
    ? 'eastmoney-kline-v2'
    : provider === 'BaoStock'
      ? 'baostock-rust-v2'
      : 'tencent-kline-v2';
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
    ...options,
  }));
}

function providerResult(provider: string, bars: TestBar[]) {
  return {
    validity: 'VALID',
    series: {
      interval: 'daily',
      asOfDate: bars[bars.length - 1]?.date ?? TRADING_DATE,
      bars: bars.map((bar) => ({ date: bar.date, close: bar.close })),
      excludedInProgressBar: false,
      source: provider,
    },
    sourceBars: bars.map((bar) => ({ ...bar })),
  } as never;
}

/** Trip the process-local Eastmoney TLS cooldown through one real scan path. */
async function primeEastmoneyOutage(): Promise<void> {
  const { repository } = repositoryFixture();
  const target = item();
  const staleBars = weekdaysEnding(PREVIOUS_DATE, 70);
  const deepBars = weekdaysEnding(TRADING_DATE, 70);
  await saveCache(repository, target, 'eastmoney', staleBars, `${PREVIOUS_DATE}T08:00:00.000Z`);
  const loadDailyHistory = vi.fn(async () => { throw new Error(EASTMONEY_TLS_ERROR); });
  vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
    async (_request, _quote, provider) => providerResult(provider, deepBars),
  );
  const snapshot = await runManualEtfScan(
    new AbortController().signal,
    () => undefined,
    dependencies(target, repository, loadDailyHistory),
    dailyOnlyConfig(30),
  );
  expect(snapshot.rows[0].periods.daily.status).toBe('ready');
  // Process-lifetime provider outages may already be tripped by an earlier test
  // in this file; either way the scan must have produced a healthy fallback row.
  expect(fetchNoAdjustTechnicalHistoryFromProvider).toHaveBeenCalledWith(
    expect.objectContaining({ code: target.code }),
    expect.anything(),
    '腾讯行情',
    expect.anything(),
    expect.anything(),
  );
}

function repositoryFixture() {
  const values = new Map<string, unknown>();
  const driver: HistoryCacheDriver = {
    get: vi.fn(async (key: string) => values.get(key)),
    put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
    scan: vi.fn(async (onEntry: (key: string, value: unknown) => void) => {
      for (const [key, value] of values.entries()) onEntry(key, value);
    }),
    getMany: vi.fn(async (keys: readonly string[]) => {
      const found = new Map<string, unknown>();
      for (const key of keys) if (values.has(key)) found.set(key, values.get(key));
      return found;
    }),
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

  afterEach(async () => {
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset();
    // Expire process-local provider cooldowns through the normal state loader.
    const futureNow = Date.now() + 60 * 60 * 1000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(futureNow);
    try {
      await expect(runManualEtfScan(
        new AbortController().signal,
        () => undefined,
        {
          loadUniverse: vi.fn(async () => ({ rows: [] })),
          loadInput: vi.fn(async () => { throw new Error('cooldown cleanup must not load a symbol'); }),
        },
      )).rejects.toThrow('沪深交易所官方 ETF 池为空');
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('does not bypass fallback for a stale primary cache when Eastmoney trips during the scan', async () => {
    const { repository } = repositoryFixture();
    const target = item();
    await saveCache(
      repository,
      target,
      'eastmoney',
      weekdaysEnding(PREVIOUS_DATE, 70),
      `${PREVIOUS_DATE}T08:00:00.000Z`,
    );
    const deepBars = weekdaysEnding(TRADING_DATE, 70);
    const loadDailyHistory = vi.fn(async () => { throw new Error(EASTMONEY_TLS_ERROR); });
    const fallbackCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        fallbackCalls.push(provider);
        if (provider === 'BaoStock') throw new Error(BAOSTOCK_BLACKLIST_ERROR);
        return providerResult(provider, deepBars);
      },
    );

    const progress = vi.fn();
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      progress,
      dependencies(target, repository, loadDailyHistory),
      dailyOnlyConfig(30),
    );

    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(fallbackCalls).toContain('腾讯行情');
    expect(snapshot.rows[0].historySource).toBe('腾讯行情');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].periods.daily.lastBarDate).toBe(TRADING_DATE);
    expect(snapshot.rows[0].periods.daily.barCount).toBe(70);
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ completed: 1, failed: 0 }));
  });

  it('keeps using fallback for a stale primary cache when Eastmoney is already unhealthy before the scan', async () => {
    await primeEastmoneyOutage();
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset();
    const { repository } = repositoryFixture();
    const target = item();
    await saveCache(
      repository,
      target,
      'eastmoney',
      weekdaysEnding(PREVIOUS_DATE, 70),
      `${PREVIOUS_DATE}T08:00:00.000Z`,
    );
    const deepBars = weekdaysEnding(TRADING_DATE, 70);
    const loadDailyHistory = vi.fn(async () => { throw new Error('tripped Eastmoney must not be requested'); });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        if (provider === 'BaoStock') throw new Error(BAOSTOCK_BLACKLIST_ERROR);
        return providerResult(provider, deepBars);
      },
    );

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(target, repository, loadDailyHistory),
      dailyOnlyConfig(30),
    );

    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(fetchNoAdjustTechnicalHistoryFromProvider).toHaveBeenCalledWith(
      expect.objectContaining({ code: target.code }),
      expect.anything(),
      '腾讯行情',
      expect.anything(),
      expect.anything(),
    );
    expect(snapshot.rows[0].historySource).toBe('腾讯行情');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].periods.daily.lastBarDate).toBe(TRADING_DATE);
  });

  it('keeps fresh complete primary reuse when Eastmoney is unhealthy and no complete fallback cache exists', async () => {
    await primeEastmoneyOutage();
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset();
    const loadDailyHistory = vi.fn(async () => { throw new Error('fresh complete cache must not request Eastmoney'); });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async () => { throw new Error('fresh complete cache must not request fallback providers'); },
    );

    for (const [barCount, expectedStatus] of [[20, 'insufficient_history'], [70, 'ready']] as const) {
      const { repository } = repositoryFixture();
      const target = item();
      await saveCache(
        repository,
        target,
        'eastmoney',
        weekdaysEnding(TRADING_DATE, barCount),
        AFTER_CLOSE_FETCHED_AT,
      );
      const progress = vi.fn();
      const snapshot = await runManualEtfScan(
        new AbortController().signal,
        progress,
        dependencies(target, repository, loadDailyHistory),
        dailyOnlyConfig(30),
      );
      expect(snapshot.rows[0].historySource).toBe('东方财富');
      expect(snapshot.rows[0].periods.daily.status).toBe(expectedStatus);
      expect(snapshot.rows[0].periods.daily.lastBarDate).toBe(TRADING_DATE);
      expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({
        completed: 1, failed: 0, cacheHits: 1, cacheMisses: 0, cacheErrors: 0,
      }));
    }

    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
  });

  it('does not treat an incomplete fallback cache as complete for the fast-path condition', async () => {
    const { repository } = repositoryFixture();
    const target = item();
    await saveCache(repository, target, 'eastmoney', weekdaysEnding(TRADING_DATE, 20), AFTER_CLOSE_FETCHED_AT);
    await saveCache(
      repository,
      target,
      '腾讯行情',
      weekdaysEnding(TRADING_DATE, 70),
      AFTER_CLOSE_FETCHED_AT,
      { historyComplete: false, nextPageEnd: '20200101' },
    );
    const loadDailyHistory = vi.fn(async () => { throw new Error('fresh primary cache must be reused'); });
    const progress = vi.fn();
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      progress,
      dependencies(target, repository, loadDailyHistory),
      dailyOnlyConfig(30),
    );

    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    expect(snapshot.rows[0].historySource).toBe('东方财富');
    expect(snapshot.rows[0].periods.daily.status).toBe('insufficient_history');
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ cacheHits: 1, cacheMisses: 0 }));
  });

  it('does not treat a corrupt fallback cache as complete for the fast-path condition', async () => {
    const { values, driver, repository } = repositoryFixture();
    const target = item();
    await saveCache(repository, target, 'eastmoney', weekdaysEnding(TRADING_DATE, 20), AFTER_CLOSE_FETCHED_AT);
    await saveCache(repository, target, '腾讯行情', weekdaysEnding(TRADING_DATE, 70), AFTER_CLOSE_FETCHED_AT);
    const tencentKey = [...values.keys()].find((key) => key.includes('tencent-kline-v2'));
    expect(tencentKey).toBeDefined();
    const tencentRecord = values.get(tencentKey!) as HistoryCacheRecord;
    values.set(tencentKey!, { ...tencentRecord, barCount: tencentRecord.barCount + 1 });

    const loadDailyHistory = vi.fn(async () => { throw new Error('fresh primary cache must be reused'); });
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(target, repository, loadDailyHistory),
      dailyOnlyConfig(30),
    );

    expect(driver.scan).toHaveBeenCalledTimes(1);
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    expect(snapshot.rows[0].historySource).toBe('东方财富');
    expect(snapshot.rows[0].periods.daily.status).toBe('insufficient_history');
  });

  it('does not fast-path away a marked-complete stale fallback cache when the fresh primary is below minBars', async () => {
    const { repository } = repositoryFixture();
    const target = item();
    await saveCache(repository, target, 'eastmoney', weekdaysEnding(TRADING_DATE, 20), AFTER_CLOSE_FETCHED_AT);
    const staleTencentBars = weekdaysEnding(PREVIOUS_DATE, 70);
    const staleTail = staleTencentBars[staleTencentBars.length - 1];
    await saveCache(
      repository,
      target,
      '腾讯行情',
      staleTencentBars,
      `${PREVIOUS_DATE}T08:00:00.000Z`,
    );
    const fallbackCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        fallbackCalls.push(provider);
        if (provider !== '腾讯行情') throw new Error('unexpected fallback provider');
        const close = staleTail.close + 0.01;
        return providerResult('腾讯行情', [
          staleTail,
          { date: TRADING_DATE, open: close, high: close + 0.01, low: close - 0.01, close, volume: 1000, amount: 100000 },
        ]);
      },
    );
    const loadDailyHistory = vi.fn(async () => { throw new Error('primary is fresh and must not be requested'); });

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(target, repository, loadDailyHistory),
      dailyOnlyConfig(30),
    );

    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(fallbackCalls).toEqual(['腾讯行情']);
    expect(snapshot.rows[0].historySource).toBe('腾讯行情');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].periods.daily.lastBarDate).toBe(TRADING_DATE);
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

    expect(driver.scan).toHaveBeenCalledTimes(1);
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
