import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHistoryCacheRecord, type HistoryCacheRecord } from './history';
import { runManualEtfScan, type ManualEtfScanDependencies } from './manual-scan';
import { createHistoryCacheRepository, type HistoryCacheDriver } from './history-cache-storage';
import type { EastmoneyEtfDailyHistoryRequest } from './eastmoney-scan-source';
import type { ScanUniverseItem } from './official-scan-universe';
import { defaultFilterConfig, emptyFilterConfig } from './presets';
import { RPS_STRATEGY_ID } from './types';
import { fetchNoAdjustTechnicalHistoryFromProvider, hasSufficientTechnicalHistory } from '../market-data';

vi.mock('../market-data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../market-data')>();
  return { ...actual, fetchNoAdjustTechnicalHistoryFromProvider: vi.fn() };
});

const TRADING_DATE = '2026-12-14';
const PREVIOUS_DATE = '2026-12-11';
const REQUIREMENTS = { minimumDailyBars: 160, minimumWeeklyBars: 160, minimumMonthlyBars: 100 };

function completeBar(date: string, close: number) {
  return {
    date,
    open: close,
    high: close + 0.01,
    low: close - 0.01,
    close,
    volume: 1000,
    amount: 100_000,
  };
}

type TestBar = ReturnType<typeof completeBar>;

function weekdaysEnding(endDate: string, count: number): TestBar[] {
  const cursor = new Date(`${endDate}T00:00:00.000Z`);
  const bars: TestBar[] = [];
  while (bars.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) {
      bars.unshift(completeBar(cursor.toISOString().slice(0, 10), 3 + bars.length * 0.0001));
    }
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return bars;
}

const ITEM: ScanUniverseItem = {
  code: '510300',
  name: '沪深300ETF',
  exchange: 'SH',
  assetClass: 'unknown',
  marketScope: 'unknown',
  listingDate: 'unknown',
  instrumentStatus: 'unknown',
};

const QUOTE = {
  code: ITEM.code,
  name: ITEM.name,
  tradingDate: TRADING_DATE,
  quoteTime: `${TRADING_DATE} 15:00:00（北京时间）`,
  source: '东方财富' as const,
};

function repositoryFixture() {
  const values = new Map<string, unknown>();
  const driver: HistoryCacheDriver = {
    get: vi.fn(async (key: string) => values.get(key)),
    put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
  };
  return { values, driver, repository: createHistoryCacheRepository(driver) };
}

async function saveCache(
  repository: ReturnType<typeof createHistoryCacheRepository>,
  provider: 'eastmoney' | 'BaoStock' | '腾讯行情',
  bars: Array<{ date: string; close: number }>,
  fetchedAt: string,
): Promise<void> {
  const parserVersion = provider === 'eastmoney'
    ? 'eastmoney-kline-v2'
    : provider === 'BaoStock' ? 'baostock-rust-v2' : 'tencent-kline-v2';
  await repository.save(createHistoryCacheRecord({
    identity: {
      assetType: 'etf', code: ITEM.code, exchange: ITEM.exchange, provider,
      adjustment: 'none', timeframe: '1d', schemaVersion: 1, parserVersion,
    },
    fetchedAt,
    bars,
  }));
}

function dependencies(
  repository: ReturnType<typeof createHistoryCacheRepository>,
  loadDailyHistory: ManualEtfScanDependencies['loadDailyHistory'],
): ManualEtfScanDependencies {
  return {
    loadUniverse: vi.fn(async () => ({ rows: [ITEM] })),
    loadInput: vi.fn(async () => { throw new Error('warm cache must not use the cold scan path'); }),
    loadQuote: vi.fn(async () => { throw new Error('batch quote should be used'); }),
    loadQuotes: vi.fn(async () => new Map([[`SH:${ITEM.code}`, QUOTE]])),
    loadDailyHistory,
    getHistoryCacheRepository: () => repository,
    now: () => `${TRADING_DATE}T08:00:00.000Z`,
  };
}

function providerResult(provider: string, bars: Array<{ date: string; close: number }>) {
  const sourceBars = bars.map((bar) => completeBar(bar.date, bar.close));
  return {
    validity: 'VALID',
    series: {
      interval: 'daily',
      asOfDate: bars[bars.length - 1]?.date ?? TRADING_DATE,
      bars: bars.map((bar) => ({ date: bar.date, close: bar.close })),
      excludedInProgressBar: false,
      source: provider,
    },
    sourceBars,
  } as never;
}

describe('post-close history depth selection', () => {
  beforeEach(() => {
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset();
  });

  it('selects BaoStock when Eastmoney and Tencent are complete but below the active monthly minBars', async () => {
    const { values, repository } = repositoryFixture();
    const eastmoneyBars = weekdaysEnding(PREVIOUS_DATE, 200);
    const tencentBars = weekdaysEnding(PREVIOUS_DATE, 300);
    const baoStockBars = weekdaysEnding(PREVIOUS_DATE, 2400);
    const oldLast = baoStockBars[baoStockBars.length - 1];
    await saveCache(repository, 'eastmoney', eastmoneyBars, `${PREVIOUS_DATE}T08:00:00.000Z`);
    await saveCache(repository, '腾讯行情', tencentBars, `${PREVIOUS_DATE}T08:00:00.000Z`);
    await saveCache(repository, 'BaoStock', baoStockBars, `${PREVIOUS_DATE}T08:00:00.000Z`);
    expect(hasSufficientTechnicalHistory(eastmoneyBars, QUOTE, REQUIREMENTS)).toBe(false);
    expect(hasSufficientTechnicalHistory(tencentBars, QUOTE, REQUIREMENTS)).toBe(false);
    expect(hasSufficientTechnicalHistory(baoStockBars, QUOTE, REQUIREMENTS)).toBe(true);

    const providerCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        providerCalls.push(provider);
        return providerResult(provider, [oldLast, { date: TRADING_DATE, close: oldLast.close + 0.1 }]);
      },
    );
    const loadDailyHistory = vi.fn(async () => { throw new Error('Eastmoney history must not be requested'); });
    const config = defaultFilterConfig();
    const configBefore = JSON.stringify(config);
    const progress = vi.fn();
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      progress,
      dependencies(repository, loadDailyHistory),
      config,
    );

    expect(providerCalls).toEqual(['BaoStock']);
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(snapshot.rows[0].historySource).toBe('BaoStock');
    expect(snapshot.rows[0].periods.monthly.status).toBe('ready');
    expect(snapshot.rows[0].periods.daily.lastBarDate).toBe(TRADING_DATE);
    expect(JSON.stringify(config)).toBe(configBefore);
    expect(progress.mock.lastCall?.[0].cacheHits).toBeGreaterThanOrEqual(1);
    const baoStockRecord = [...values.values()].find(
      (value) => (value as HistoryCacheRecord).provider === 'BaoStock',
    ) as HistoryCacheRecord;
    expect(baoStockRecord.lastBarDate).toBe(TRADING_DATE);
  });

  it('reports data_error when the selected sufficient source has no same-day confirmed bar', async () => {
    const { repository } = repositoryFixture();
    const eastmoneyBars = weekdaysEnding(PREVIOUS_DATE, 200);
    const baoStockBars = weekdaysEnding(PREVIOUS_DATE, 2400);
    const oldLast = baoStockBars[baoStockBars.length - 1];
    await saveCache(repository, 'eastmoney', eastmoneyBars, `${PREVIOUS_DATE}T08:00:00.000Z`);
    await saveCache(repository, 'BaoStock', baoStockBars, `${PREVIOUS_DATE}T08:00:00.000Z`);
    const providerCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        providerCalls.push(provider);
        return providerResult(provider, [oldLast]);
      },
    );
    const loadDailyHistory = vi.fn(async () => [oldLast]);
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(providerCalls).toEqual(['BaoStock']);
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(snapshot.rows[0].periods.daily.status).toBe('data_error');
    expect(snapshot.rows[0].periods.daily.lastBarDate).toBeUndefined();
    expect(snapshot.rows[0].periods.daily.reason).toContain('已核验开市日');
  });

  it('updates the deepest complete cache when every provider is below minBars and never fakes a pass', async () => {
    const { repository } = repositoryFixture();
    const eastmoneyBars = weekdaysEnding(PREVIOUS_DATE, 200);
    const tencentBars = weekdaysEnding(PREVIOUS_DATE, 300);
    const baoStockBars = weekdaysEnding(PREVIOUS_DATE, 400);
    const oldLast = baoStockBars[baoStockBars.length - 1];
    await saveCache(repository, 'eastmoney', eastmoneyBars, `${PREVIOUS_DATE}T08:00:00.000Z`);
    await saveCache(repository, '腾讯行情', tencentBars, `${PREVIOUS_DATE}T08:00:00.000Z`);
    await saveCache(repository, 'BaoStock', baoStockBars, `${PREVIOUS_DATE}T08:00:00.000Z`);
    const providerCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        providerCalls.push(provider);
        return providerResult(provider, [oldLast, { date: TRADING_DATE, close: oldLast.close + 0.1 }]);
      },
    );
    const loadDailyHistory = vi.fn(async () => { throw new Error('deepest cache must be refreshed instead'); });
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(providerCalls).toEqual(['BaoStock']);
    expect(snapshot.rows[0].historySource).toBe('BaoStock');
    expect(snapshot.rows[0].periods.monthly.status).toBe('insufficient_history');
    expect(snapshot.rows[0].periods.monthly.status).not.toBe('ready');
  });

  it('keeps the cold full-history path unchanged', async () => {
    const { repository } = repositoryFixture();
    const deepBars = weekdaysEnding(TRADING_DATE, 2400);
    const loadDailyHistory = vi.fn(async (
      _item: ScanUniverseItem,
      _signal: AbortSignal,
      request?: EastmoneyEtfDailyHistoryRequest,
    ) => {
      expect(typeof request).toBe('object');
      return deepBars;
    });
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(snapshot.rows[0].periods.monthly.status).toBe('ready');
  });

  it('keeps incomplete checkpoint/resume behavior unchanged', async () => {
    const { repository } = repositoryFixture();
    const deepBars = weekdaysEnding(TRADING_DATE, 2400);
    const firstPage = deepBars.slice(-10);
    await repository.save(createHistoryCacheRecord({
      identity: {
        assetType: 'etf', code: ITEM.code, exchange: ITEM.exchange,
        provider: 'eastmoney', adjustment: 'none', timeframe: '1d',
        schemaVersion: 1, parserVersion: 'eastmoney-kline-v2',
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
        await request.onCheckpoint?.({ bars: deepBars, historyComplete: true });
      }
      return deepBars;
    });
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(snapshot.rows[0].periods.monthly.status).toBe('ready');
  });

  it('respects the RPS 121-bar depth on the warm-cache after-close path', async () => {
    const { repository } = repositoryFixture();
    await saveCache(repository, 'eastmoney', weekdaysEnding(TRADING_DATE, 120), `${TRADING_DATE}T08:00:00.000Z`);
    await saveCache(repository, 'BaoStock', weekdaysEnding(TRADING_DATE, 121), `${TRADING_DATE}T08:00:00.000Z`);
    const providerCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        providerCalls.push(provider);
        throw new Error('fresh sufficient warm cache must be reused');
      },
    );
    const loadDailyHistory = vi.fn(async () => {
      throw new Error('fresh sufficient warm cache must not request Eastmoney increment');
    });
    const config = { ...emptyFilterConfig(), strategies: [RPS_STRATEGY_ID] as const };

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, loadDailyHistory),
      config,
    );

    expect(providerCalls).toEqual([]);
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(snapshot.rows[0].historySource).toBe('BaoStock');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].periods.daily.barCount).toBe(121);
    const rps = snapshot.rows[0].strategyResults?.find((result) => result.strategyId === RPS_STRATEGY_ID);
    expect(rps).toBeDefined();
    expect(rps?.status).not.toBe('UNKNOWN');
    expect(rps?.poolTotal).toBe(1);
    expect(rps?.poolRankable).toBe(1);
  });
});
