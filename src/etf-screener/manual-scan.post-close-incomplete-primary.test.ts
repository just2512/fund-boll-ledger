import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHistoryCacheRecord, type HistoryCacheRecord } from './history';
import { runManualEtfScan, type ManualEtfScanDependencies } from './manual-scan';
import { createHistoryCacheRepository, type HistoryCacheDriver } from './history-cache-storage';
import type { EastmoneyEtfDailyHistoryRequest } from './eastmoney-scan-source';
import type { ScanUniverseItem } from './official-scan-universe';
import { defaultFilterConfig } from './presets';
import { fetchNoAdjustTechnicalHistoryFromProvider } from '../market-data';

vi.mock('../market-data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../market-data')>();
  return { ...actual, fetchNoAdjustTechnicalHistoryFromProvider: vi.fn() };
});

const TRADING_DATE = '2026-12-14';
const PREVIOUS_DATE = '2026-12-11';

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

function providerIdentity(provider: 'eastmoney' | 'BaoStock' | '腾讯行情') {
  return {
    assetType: 'etf' as const,
    code: ITEM.code,
    exchange: ITEM.exchange,
    provider,
    adjustment: 'none' as const,
    timeframe: '1d' as const,
    schemaVersion: 1,
    parserVersion: provider === 'eastmoney'
      ? 'eastmoney-kline-v2'
      : provider === 'BaoStock' ? 'baostock-rust-v2' : 'tencent-kline-v1',
  };
}

async function saveCache(
  repository: ReturnType<typeof createHistoryCacheRepository>,
  provider: 'eastmoney' | 'BaoStock' | '腾讯行情',
  bars: Array<{ date: string; close: number }>,
  fetchedAt: string,
): Promise<void> {
  await repository.save(createHistoryCacheRecord({
    identity: providerIdentity(provider),
    fetchedAt,
    bars,
  }));
}

async function saveIncompleteEastmoney(
  repository: ReturnType<typeof createHistoryCacheRepository>,
): Promise<void> {
  await repository.save(createHistoryCacheRecord({
    identity: providerIdentity('eastmoney'),
    fetchedAt: `${PREVIOUS_DATE}T08:00:00.000Z`,
    bars: weekdaysEnding(PREVIOUS_DATE, 20),
    historyComplete: false,
    nextPageEnd: '20200101',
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
    loadQuotes: vi.fn(async () => new Map([['SH:510300', QUOTE]])),
    loadDailyHistory,
    getHistoryCacheRepository: () => repository,
    now: () => `${TRADING_DATE}T08:00:00.000Z`,
  };
}

function providerResult(provider: string, bars: Array<{ date: string; close: number }>) {
  const sourceBars = provider === 'BaoStock'
    ? bars.map((bar) => completeBar(bar.date, bar.close))
    : bars.map(({ date, close }) => ({ date, close }));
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

describe('post-close fallback cache without a complete primary', () => {
  beforeEach(() => {
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset();
  });

  it('reuses a fresh complete fallback when the Eastmoney cache is missing', async () => {
    const { repository } = repositoryFixture();
    const shallow = weekdaysEnding(TRADING_DATE, 500);
    await saveCache(repository, 'BaoStock', shallow, `${TRADING_DATE}T08:00:00.000Z`);
    await saveCache(repository, '腾讯行情', shallow.map(({ date, close }) => ({ date, close })), `${TRADING_DATE}T08:00:00.000Z`);
    const loadDailyHistory = vi.fn(async () => { throw new Error('no history request expected'); });
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(snapshot.rows[0].historySource).toBe('BaoStock');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].periods.monthly.status).toBe('insufficient_history');
  });

  it('resumes the incomplete Eastmoney checkpoint when warm fallback caches are not strategy-ready', async () => {
    const { repository } = repositoryFixture();
    await saveIncompleteEastmoney(repository);
    const oldBars = weekdaysEnding(PREVIOUS_DATE, 500);
    const oldLast = oldBars[oldBars.length - 1];
    await saveCache(repository, '腾讯行情', oldBars.map(({ date, close }) => ({ date, close })), `${PREVIOUS_DATE}T08:00:00.000Z`);
    const deepBars = weekdaysEnding(TRADING_DATE, 2400);
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => providerResult(provider, [oldLast]),
    );
    const loadDailyHistory = vi.fn(async (
      _item: ScanUniverseItem,
      _signal: AbortSignal,
      request?: EastmoneyEtfDailyHistoryRequest,
    ) => {
      if (typeof request !== 'object' || !request) throw new Error('expected an Eastmoney checkpoint resume request');
      expect(request.resume?.nextPageEnd).toBe('20200101');
      return deepBars;
    });
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(snapshot.rows[0].historySource).toBe('东方财富');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].periods.daily.lastBarDate).toBe(TRADING_DATE);
    expect(snapshot.rows[0].strategyResults?.every((result) => result.status !== 'UNKNOWN')).toBe(true);
  });

  it('retries a 21-bar OHLCV cache when the quote-date bar is still missing', async () => {
    const { repository } = repositoryFixture();
    const oldBars = weekdaysEnding(PREVIOUS_DATE, 500);
    const oldLast = oldBars[oldBars.length - 1];
    await saveCache(repository, 'BaoStock', oldBars, `${PREVIOUS_DATE}T08:00:00.000Z`);
    const providerCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        providerCalls.push(provider);
        const incoming = [oldLast, { date: TRADING_DATE, close: oldLast.close + 0.1 }];
        return providerResult(provider, incoming);
      },
    );
    const loadDailyHistory = vi.fn(async () => { throw new Error('Eastmoney unavailable in this fixture'); });
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(providerCalls).toContain('BaoStock');
    expect(snapshot.rows[0].historySource).toBe('BaoStock');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].periods.daily.lastBarDate).toBe(TRADING_DATE);
    expect(snapshot.rows[0].strategyResults?.every((result) => result.status !== 'UNKNOWN')).toBe(true);
  });

  it('reports data_error when the fallback has no same-day confirmed bar', async () => {
    const { repository } = repositoryFixture();
    const oldBars = weekdaysEnding(PREVIOUS_DATE, 500);
    const oldLast = oldBars[oldBars.length - 1];
    await saveCache(repository, 'BaoStock', oldBars, `${PREVIOUS_DATE}T08:00:00.000Z`);
    const providerCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        providerCalls.push(provider);
        return providerResult(provider, [oldLast]);
      },
    );
    const loadDailyHistory = vi.fn(async () => { throw new Error('Eastmoney unavailable in this fixture'); });
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(new Set(providerCalls)).toEqual(new Set(['BaoStock', '腾讯行情']));
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(snapshot.rows[0].periods.daily.status).toBe('data_error');
    expect(snapshot.rows[0].periods.daily.reason).toContain('已核验开市日');
  });

  it('keeps the incomplete checkpoint/resume path when no provider cache is complete', async () => {
    const { repository } = repositoryFixture();
    await saveIncompleteEastmoney(repository);
    const deepBars = weekdaysEnding(TRADING_DATE, 2400);
    const loadDailyHistory = vi.fn(async (
      _item: ScanUniverseItem,
      _signal: AbortSignal,
      request?: EastmoneyEtfDailyHistoryRequest,
    ) => {
      if (typeof request !== 'object' || !request) throw new Error('expected a resume request');
      expect(request.resume?.nextPageEnd).toBe('20200101');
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

  it('streams the manifest once and batch-loads the warm caches per ETF instead of per-record reads', async () => {
    const { driver, repository } = repositoryFixture();
    const experienced = weekdaysEnding(PREVIOUS_DATE, 2400);
    await saveCache(repository, 'eastmoney', experienced, `${PREVIOUS_DATE}T08:00:00.000Z`);
    await saveCache(repository, 'BaoStock', experienced, `${PREVIOUS_DATE}T08:00:00.000Z`);
    await saveCache(repository, '腾讯行情', experienced, `${PREVIOUS_DATE}T08:00:00.000Z`);
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => providerResult(provider, [experienced[experienced.length - 1]]),
    );
    const loadDailyHistory = vi.fn(async () => { throw new Error('preloaded cache must be reused'); });
    await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(driver.scan).toHaveBeenCalledTimes(1);
    expect(driver.getMany).toHaveBeenCalled();
    expect(driver.get).not.toHaveBeenCalled();
  });

  it('keeps the cold full-history path when every cache is absent', async () => {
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
});
