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
const PREVIOUS_DATE = '2026-12-11';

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

function item(code = '510300', exchange: 'SH' | 'SZ' = 'SH'): ScanUniverseItem {
  return {
    code,
    name: `${code}ETF`,
    exchange,
    assetClass: 'unknown',
    marketScope: 'unknown',
    listingDate: 'unknown',
    instrumentStatus: 'unknown',
  };
}

function quote(target: ScanUniverseItem, tradingDate = TRADING_DATE, time = '15:00:00') {
  return {
    code: target.code,
    name: target.name,
    tradingDate,
    quoteTime: `${tradingDate} ${time}（北京时间）`,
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
    ? 'eastmoney-kline-v1'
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

describe('post-close warm history cache refresh', () => {
  beforeEach(() => {
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset();
  });

  it('refreshes a warm cache with exactly one bounded primary increment and publishes the same-day bar', async () => {
    const { values, repository } = repositoryFixture();
    const target = item();
    const oldBars = weekdaysEnding(PREVIOUS_DATE, 70);
    const oldLast = oldBars[oldBars.length - 1];
    await saveCache(repository, target, 'eastmoney', oldBars, `${PREVIOUS_DATE}T08:00:00.000Z`);
    const loadDailyHistory = vi.fn(async (
      _item: ScanUniverseItem,
      _signal: AbortSignal,
      request?: EastmoneyEtfDailyHistoryRequest,
    ) => {
      expect(request).toBe(PREVIOUS_DATE);
      return [oldLast, { date: TRADING_DATE, close: oldLast.close + 0.1 }];
    });
    const progress = vi.fn();
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      progress,
      dependencies(target, repository, loadDailyHistory),
      emptyFilterConfig(),
    );

    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    expect(snapshot.rows[0].historySource).toBe('东方财富');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].periods.daily.lastBarDate).toBe(TRADING_DATE);
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({
      completed: 1, total: 1, failed: 0, cacheHits: 1, cacheErrors: 0,
    }));

    const stored = [...values.values()].filter((value): value is HistoryCacheRecord => Boolean(value));
    expect(stored.every((record) => record.assetType === 'etf')).toBe(true);
    expect(stored.some((record) => record.lastBarDate === TRADING_DATE)).toBe(true);
    expect(snapshot.rows[0]).not.toHaveProperty('fundId');
    expect(snapshot.rows[0]).not.toHaveProperty('tradeId');
  });

  it('never fabricates the quote date when the increment has no same-day bar and no fallback cache exists', async () => {
    const { repository } = repositoryFixture();
    const target = item();
    const oldBars = weekdaysEnding(PREVIOUS_DATE, 70);
    const oldLast = oldBars[oldBars.length - 1];
    await saveCache(repository, target, 'eastmoney', oldBars, `${PREVIOUS_DATE}T08:00:00.000Z`);
    const loadDailyHistory = vi.fn(async () => [oldLast]);
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(target, repository, loadDailyHistory),
      emptyFilterConfig(),
    );

    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    expect(snapshot.rows[0].periods.daily.status).toBe('unavailable');
    expect(snapshot.rows[0].periods.daily.lastBarDate).toBeUndefined();
    expect(snapshot.rows[0].periods.daily.reason).toContain('缺少对应日线');
  });

  it('uses at most one approved fallback provider increment instead of a multi-provider race', async () => {
    const { repository } = repositoryFixture();
    const target = item();
    const oldBars = weekdaysEnding(PREVIOUS_DATE, 70);
    const oldLast = oldBars[oldBars.length - 1];
    await saveCache(repository, target, 'eastmoney', oldBars, `${PREVIOUS_DATE}T08:00:00.000Z`);
    await saveCache(repository, target, 'BaoStock', oldBars, `${PREVIOUS_DATE}T08:00:00.000Z`);
    const providerCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        providerCalls.push(provider);
        return {
          validity: 'VALID',
          series: {
            interval: 'daily',
            asOfDate: TRADING_DATE,
            bars: [oldLast, { date: TRADING_DATE, close: oldLast.close + 0.1 }],
            excludedInProgressBar: false,
            source: provider,
          },
        } as never;
      },
    );
    const loadDailyHistory = vi.fn(async () => { throw new Error('primary history unavailable'); });
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(target, repository, loadDailyHistory),
      emptyFilterConfig(),
    );

    expect(providerCalls).toEqual(['BaoStock']);
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(snapshot.rows[0].historySource).toBe('BaoStock');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].periods.daily.lastBarDate).toBe(TRADING_DATE);
  });

  it('keeps unavailable when neither the primary nor the single fallback has the same-day bar', async () => {
    const { repository } = repositoryFixture();
    const target = item();
    const oldBars = weekdaysEnding(PREVIOUS_DATE, 70);
    const oldLast = oldBars[oldBars.length - 1];
    await saveCache(repository, target, 'eastmoney', oldBars, `${PREVIOUS_DATE}T08:00:00.000Z`);
    await saveCache(repository, target, 'BaoStock', oldBars, `${PREVIOUS_DATE}T08:00:00.000Z`);
    const providerCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        providerCalls.push(provider);
        return {
          validity: 'VALID',
          series: {
            interval: 'daily',
            asOfDate: PREVIOUS_DATE,
            bars: [oldLast],
            excludedInProgressBar: false,
            source: provider,
          },
        } as never;
      },
    );
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(target, repository, vi.fn(async () => [oldLast])),
      emptyFilterConfig(),
    );

    expect(providerCalls).toHaveLength(1);
    expect(snapshot.rows[0].periods.daily.status).toBe('unavailable');
    expect(snapshot.rows[0].periods.daily.lastBarDate).toBeUndefined();
    expect(snapshot.rows[0].periods.daily.reason).toContain('缺少对应日线');
  });

  it('keeps the same-day confirmed cache path at zero history requests for all 1721 rows', async () => {
    const { repository } = repositoryFixture();
    const items: ScanUniverseItem[] = Array.from({ length: 1721 }, (_, index) => {
      const exchange = index % 2 === 0 ? 'SH' as const : 'SZ' as const;
      return item(`${510000 + index}`, exchange);
    });
    const bars = weekdaysEnding(TRADING_DATE, 70);
    const quotes = new Map<string, ReturnType<typeof quote>>();
    for (const target of items) {
      await saveCache(repository, target, 'eastmoney', bars, `${TRADING_DATE}T08:00:00.000Z`);
      quotes.set(`${target.exchange}:${target.code}`, quote(target));
    }
    const loadDailyHistory = vi.fn(async () => { throw new Error('same-day cache must not request history'); });
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: items })),
      loadInput: vi.fn(async () => { throw new Error('same-day cache must not use the cold scan path'); }),
      loadQuote: vi.fn(async () => { throw new Error('batch quote should be used'); }),
      loadQuotes: vi.fn(async () => quotes),
      loadDailyHistory,
      getHistoryCacheRepository: () => repository,
    };
    const progress = vi.fn();
    const snapshot = await runManualEtfScan(new AbortController().signal, progress, deps, emptyFilterConfig());

    expect(snapshot.rows).toHaveLength(1721);
    expect(new Set(snapshot.rows.map((row) => row.code)).size).toBe(1721);
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({
      completed: 1721, total: 1721, failed: 0, cacheErrors: 0,
    }));
    expect(progress.mock.lastCall?.[0].cacheHits).toBeGreaterThanOrEqual(1721);
  }, 30_000);

  it('keeps the cold-cache full history path and does not apply the warm-cache shortcut', async () => {
    const { repository } = repositoryFixture();
    const target = item();
    const bars = weekdaysEnding(TRADING_DATE, 70);
    const loadDailyHistory = vi.fn(async (
      _item: ScanUniverseItem,
      _signal: AbortSignal,
      request?: EastmoneyEtfDailyHistoryRequest,
    ) => {
      expect(typeof request).toBe('object');
      return bars;
    });
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(target, repository, loadDailyHistory),
      emptyFilterConfig(),
    );

    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].periods.daily.lastBarDate).toBe(TRADING_DATE);
  });

  it('resumes an incomplete cache instead of treating it as a warm complete cache', async () => {
    const { repository } = repositoryFixture();
    const target = item();
    const bars = weekdaysEnding(TRADING_DATE, 70);
    const firstPage = bars.slice(0, 10);
    await repository.save(createHistoryCacheRecord({
      identity: {
        assetType: 'etf', code: target.code, exchange: target.exchange,
        provider: 'eastmoney', adjustment: 'none', timeframe: '1d',
        schemaVersion: 1, parserVersion: 'eastmoney-kline-v1',
      },
      fetchedAt: `${PREVIOUS_DATE}T08:00:00.000Z`,
      bars: firstPage,
      historyComplete: false,
      nextPageEnd: '20200101',
    }));
    const loadDailyHistory = vi.fn(async (
      _item: ScanUniverseItem,
      _signal: AbortSignal,
      request?: EastmoneyEtfDailyHistoryRequest,
    ) => {
      expect(typeof request).toBe('object');
      if (typeof request === 'object') {
        expect(request.resume?.nextPageEnd).toBe('20200101');
        await request.onCheckpoint?.({ bars, historyComplete: true });
      }
      return bars;
    });
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(target, repository, loadDailyHistory),
      emptyFilterConfig(),
    );

    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].periods.daily.lastBarDate).toBe(TRADING_DATE);
  });
  it('reuses a complete cache fetched after the same-day close by the previous build', async () => {
    const { repository } = repositoryFixture();
    const target = item();
    const oldBars = weekdaysEnding(PREVIOUS_DATE, 70);
    await saveCache(repository, target, 'eastmoney', oldBars, `${TRADING_DATE}T08:00:00.000Z`);
    await saveCache(repository, target, 'BaoStock', oldBars, `${TRADING_DATE}T08:00:00.000Z`);
    const loadDailyHistory = vi.fn(async () => { throw new Error('recent legacy cache must be reused'); });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async () => { throw new Error('recent legacy fallback cache must be reused'); },
    );

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(target, repository, loadDailyHistory),
      emptyFilterConfig(),
    );

    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    expect(snapshot.rows[0].periods.daily.status).toBe('unavailable');
    expect(snapshot.rows[0].periods.daily.lastBarDate).toBeUndefined();
  });

  it('reuses a validated no-new-bar probe on the same-day repeat and retries after the cooldown', async () => {
    const { repository } = repositoryFixture();
    const target = item();
    const oldBars = weekdaysEnding(PREVIOUS_DATE, 70);
    const oldLast = oldBars[oldBars.length - 1];
    await saveCache(repository, target, 'eastmoney', oldBars, `${PREVIOUS_DATE}T08:00:00.000Z`);
    await saveCache(repository, target, 'BaoStock', oldBars, `${PREVIOUS_DATE}T08:00:00.000Z`);

    const providerCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        providerCalls.push(provider);
        return {
          validity: 'VALID',
          series: {
            interval: 'daily',
            asOfDate: PREVIOUS_DATE,
            bars: [oldLast],
            excludedInProgressBar: false,
            source: provider,
          },
        } as never;
      },
    );

    let now = '2026-12-14T08:00:00.000Z';
    const loadDailyHistory = vi.fn(async () => [oldLast]);
    const deps = dependencies(target, repository, loadDailyHistory);
    deps.now = () => now;

    const first = await runManualEtfScan(
      new AbortController().signal, () => undefined, deps, emptyFilterConfig(),
    );
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(providerCalls).toEqual(['BaoStock']);
    expect(first.rows[0].periods.daily.status).toBe('unavailable');

    const second = await runManualEtfScan(
      new AbortController().signal, () => undefined, deps, emptyFilterConfig(),
    );
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(providerCalls).toEqual(['BaoStock']);
    expect(second.rows[0].periods.daily.status).toBe('unavailable');
    expect(second.rows[0].periods.daily.lastBarDate).toBeUndefined();

    now = '2026-12-14T08:16:00.000Z';
    await runManualEtfScan(
      new AbortController().signal, () => undefined, deps, emptyFilterConfig(),
    );
    expect(loadDailyHistory).toHaveBeenCalledTimes(2);
    expect(providerCalls).toEqual(['BaoStock', 'BaoStock']);
  });

});
