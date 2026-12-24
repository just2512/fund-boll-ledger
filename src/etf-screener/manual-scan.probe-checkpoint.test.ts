import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHistoryCacheRecord, historyIncrementalStartDate, withSuccessfulHistoryProbe } from './history';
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
    if (day !== 0 && day !== 6) bars.unshift(completeBar(cursor.toISOString().slice(0, 10), 3 + bars.length * 0.001));
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return bars;
}

const ITEM: ScanUniverseItem = {
  code: '510300', name: '沪深300ETF', exchange: 'SH', assetClass: 'unknown',
  marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown',
};

function quote(target = ITEM, time = '15:00:00') {
  return {
    code: target.code, name: target.name, tradingDate: TRADING_DATE,
    quoteTime: `${TRADING_DATE} ${time}（北京时间）`, source: '东方财富' as const,
  };
}

function identity(provider: 'eastmoney' | 'BaoStock' | '腾讯行情') {
  return {
    assetType: 'etf' as const, code: ITEM.code, exchange: ITEM.exchange, provider,
    adjustment: 'none' as const, timeframe: '1d' as const, schemaVersion: 1,
    parserVersion: provider === 'eastmoney' ? 'eastmoney-kline-v2'
      : provider === 'BaoStock' ? 'baostock-rust-v2' : 'tencent-kline-v1',
  };
}

function repositoryFixture() {
  const values = new Map<string, unknown>();
  let failPut = false;
  const driver: HistoryCacheDriver = {
    get: vi.fn(async (key: string) => values.get(key)),
    put: vi.fn(async (key: string, value: any) => {
      if (failPut) throw new Error('IndexedDB write failed');
      values.set(key, value);
    }),
    scan: vi.fn(async (onEntry: (key: string, value: unknown) => void) => {
      for (const [key, value] of values.entries()) onEntry(key, value);
    }),
    getMany: vi.fn(async (keys: readonly string[]) => {
      const found = new Map<string, unknown>();
      for (const key of keys) if (values.has(key)) found.set(key, values.get(key));
      return found;
    }),
  };
  return { values, driver, failWrites: () => { failPut = true; }, repository: createHistoryCacheRepository(driver) };
}

async function saveCache(
  repository: ReturnType<typeof createHistoryCacheRepository>,
  provider: 'eastmoney' | 'BaoStock' | '腾讯行情',
  bars: Array<{ date: string; close: number }>,
  options: {
    fetchedAt?: string;
    historyComplete?: boolean;
    nextPageEnd?: string;
    probeAt?: string;
    probeDate?: string;
  } = {},
): Promise<void> {
  await repository.save(createHistoryCacheRecord({
    identity: identity(provider),
    fetchedAt: options.fetchedAt ?? `${PREVIOUS_DATE}T08:00:00.000Z`,
    bars,
    historyComplete: options.historyComplete ?? true,
    ...(options.nextPageEnd ? { nextPageEnd: options.nextPageEnd } : {}),
    ...(options.probeAt ? { lastSuccessfulProbeAt: options.probeAt } : {}),
    ...(options.probeDate ? { lastSuccessfulProbeTradingDate: options.probeDate } : {}),
  }));
}

function dependencies(
  repository: ReturnType<typeof createHistoryCacheRepository>,
  loadDailyHistory: ManualEtfScanDependencies['loadDailyHistory'],
  now: string,
): ManualEtfScanDependencies {
  return {
    loadUniverse: vi.fn(async () => ({ rows: [ITEM] })),
    loadInput: vi.fn(async () => { throw new Error('warm cache must not use cold path'); }),
    loadQuote: vi.fn(async () => { throw new Error('batch quote should be used'); }),
    loadQuotes: vi.fn(async () => new Map([[`${ITEM.exchange}:${ITEM.code}`, quote()]])),
    loadDailyHistory,
    getHistoryCacheRepository: () => repository,
    now: () => now,
  };
}

async function scan(
  repository: ReturnType<typeof createHistoryCacheRepository>,
  loadDailyHistory: any,
  now: string,
  onProgress: (progress: any) => void = () => undefined,
) {
  return runManualEtfScan(
    new AbortController().signal,
    onProgress,
    dependencies(repository, loadDailyHistory, now),
    defaultFilterConfig(),
  );
}

describe('independent successful-probe checkpoint', () => {
  beforeEach(() => { vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset(); });

  it('persists a successful no-new-bar probe without changing bars and reuses it on the next scan', async () => {
    const { values, repository } = repositoryFixture();
    const oldBars = weekdaysEnding(PREVIOUS_DATE, 70);
    const oldLast = oldBars[oldBars.length - 1];
    await saveCache(repository, 'eastmoney', oldBars);
    const loadDailyHistory = vi.fn(async () => [oldLast]);
    const firstProgress: any[] = [];
    const first = await scan(repository, loadDailyHistory, `${TRADING_DATE}T08:00:00.000Z`, (progress) => firstProgress.push(progress));
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(loadDailyHistory).toHaveBeenCalledWith(ITEM, expect.anything(), '2026-12-10');
    const stored = [...values.values()].find((value: any) => value.provider === 'eastmoney') as any;
    expect(stored.lastSuccessfulProbeAt).toBe(`${TRADING_DATE}T08:00:00.000Z`);
    expect(stored.lastSuccessfulProbeTradingDate).toBe(TRADING_DATE);
    expect(stored.lastBarDate).toBe(oldLast.date);
    expect(stored.fetchedAt).toBe(`${PREVIOUS_DATE}T08:00:00.000Z`);

    const secondProgress: any[] = [];
    const second = await scan(repository, loadDailyHistory, `${TRADING_DATE}T08:05:00.000Z`, (progress) => secondProgress.push(progress));
    expect(firstProgress.at(-1).providerDiagnostics['东方财富']).toMatchObject({
      attempts: 1, nonEmptyResponses: 1, probePersisted: 1,
    });
    expect(secondProgress.at(-1).providerDiagnostics['东方财富'].cooldownHits).toBe(1);
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(second.rows[0].historySource).toBe('东方财富');
    expect(first.rows[0].periods.daily.status).toBe('data_error');
    expect(second.rows[0].periods.daily.status).toBe('data_error');
    expect(second.rows[0].periods.daily.lastBarDate).toBeUndefined();
  });

  it('reports native TLS transport failures separately from cacheErrors', async () => {
    const { repository } = repositoryFixture();
    await saveCache(repository, 'eastmoney', weekdaysEnding(PREVIOUS_DATE, 70));
    const loadDailyHistory = vi.fn(async () => {
      throw new Error('peer closed connection without sending TLS close_notify');
    });
    const progress: any[] = [];

    await scan(repository, loadDailyHistory, `${TRADING_DATE}T08:00:00.000Z`, (value) => progress.push(value));

    expect(progress.at(-1).providerDiagnostics['东方财富']).toMatchObject({
      attempts: 1, nonEmptyResponses: 0, emptyResponses: 0,
      transportErrors: 1, invalidResponses: 0, probePersisted: 0, cooldownHits: 0,
    });
    expect(progress.at(-1).cacheErrors).toBe(0);
  });

  it('reports a failed probe checkpoint without incrementing successful persistence', async () => {
    const { repository, failWrites } = repositoryFixture();
    const oldBars = weekdaysEnding(PREVIOUS_DATE, 70);
    const oldLast = oldBars[oldBars.length - 1];
    await saveCache(repository, 'eastmoney', oldBars);
    failWrites();
    const loadDailyHistory = vi.fn(async () => [oldLast]);
    const progress: any[] = [];

    await scan(repository, loadDailyHistory, `${TRADING_DATE}T08:00:00.000Z`, (value) => progress.push(value));

    expect(progress.at(-1).providerDiagnostics['东方财富']).toMatchObject({
      attempts: 1,
      nonEmptyResponses: 1,
      probePersisted: 0,
      checkpointWriteFailures: 1,
    });
    expect(progress.at(-1).cacheErrors).toBe(1);
  });

  it('reuses the persisted probe after reloading the repository', async () => {
    const { values, repository } = repositoryFixture();
    const oldBars = weekdaysEnding(PREVIOUS_DATE, 70);
    const oldLast = oldBars[oldBars.length - 1];
    await saveCache(repository, 'eastmoney', oldBars);
    const loadDailyHistory = vi.fn(async () => [oldLast]);
    await scan(repository, loadDailyHistory, `${TRADING_DATE}T08:00:00.000Z`);

    const reloadedValues = new Map(values);
    const reloaded = createHistoryCacheRepository({
      get: async (key) => reloadedValues.get(key),
      put: async (key, value) => { reloadedValues.set(key, value); },
    });
    await scan(reloaded, loadDailyHistory, `${TRADING_DATE}T08:05:00.000Z`);
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
  });

  it('expires at the exact 15-minute boundary and retries', async () => {
    const { repository } = repositoryFixture();
    const oldBars = weekdaysEnding(PREVIOUS_DATE, 70);
    const oldLast = oldBars[oldBars.length - 1];
    await saveCache(repository, 'eastmoney', oldBars);
    const loadDailyHistory = vi.fn(async () => [oldLast]);
    await scan(repository, loadDailyHistory, `${TRADING_DATE}T08:00:00.000Z`);
    await scan(repository, loadDailyHistory, `${TRADING_DATE}T08:14:59.000Z`);
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    await scan(repository, loadDailyHistory, `${TRADING_DATE}T08:15:00.000Z`);
    expect(loadDailyHistory).toHaveBeenCalledTimes(2);
  });

  it('reuses a recent BaoStock probe without requesting the primary provider', async () => {
    const { repository } = repositoryFixture();
    const baoStockBars = weekdaysEnding(PREVIOUS_DATE, 100);
    await saveCache(repository, 'BaoStock', baoStockBars, {
      probeAt: `${TRADING_DATE}T08:00:00.000Z`, probeDate: TRADING_DATE,
    });
    const loadDailyHistory = vi.fn(async () => { throw new Error('primary must not be called'); });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async () => { throw new Error('fallback must not be called'); },
    );
    const snapshot = await scan(repository, loadDailyHistory, `${TRADING_DATE}T08:05:00.000Z`);
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    expect(snapshot.rows[0].historySource).toBe('BaoStock');
  });

  it('reuses a recent Tencent probe without requesting another provider', async () => {
    const { repository } = repositoryFixture();
    const tencentBars = weekdaysEnding(PREVIOUS_DATE, 100);
    await saveCache(repository, '腾讯行情', tencentBars, {
      probeAt: `${TRADING_DATE}T08:00:00.000Z`, probeDate: TRADING_DATE,
    });
    const loadDailyHistory = vi.fn(async () => { throw new Error('primary must not be called'); });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async () => { throw new Error('provider must not be called'); },
    );
    const snapshot = await scan(repository, loadDailyHistory, `${TRADING_DATE}T08:05:00.000Z`);
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    expect(snapshot.rows[0].historySource).toBe('腾讯行情');
  });

  it('does not block incomplete history checkpoint/resume', async () => {
    const { repository } = repositoryFixture();
    const firstPage = weekdaysEnding(PREVIOUS_DATE, 20);
    await saveCache(repository, 'eastmoney', firstPage, {
      historyComplete: false, nextPageEnd: '20200101',
      probeAt: `${TRADING_DATE}T08:00:00.000Z`, probeDate: TRADING_DATE,
    });
    const deep = weekdaysEnding(TRADING_DATE, 2400);
    const loadDailyHistory = vi.fn(async (
      _item: ScanUniverseItem,
      _signal: AbortSignal,
      request?: EastmoneyEtfDailyHistoryRequest,
    ) => {
      if (typeof request !== 'object' || !request) throw new Error('expected resume request');
      expect(request.resume?.nextPageEnd).toBe('20200101');
      return deep;
    });
    const snapshot = await scan(repository, loadDailyHistory, `${TRADING_DATE}T08:05:00.000Z`);
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(snapshot.rows[0].periods.monthly.status).toBe('ready');
  });

  it.each([
    ['empty response', async () => []],
    ['network error', async () => { throw new Error('network failed'); }],
    ['missing tail overlap', async () => [{ date: TRADING_DATE, close: 4.5 }]],
    ['overlap conflict', async () => [{ date: PREVIOUS_DATE, close: 9.9 }]],
    ['abort', async () => { throw new DOMException('请求已取消', 'AbortError'); }],
    ['timeout', async () => { throw new Error('request timeout'); }],
    ['parse error', async () => { throw new Error('invalid history payload'); }],
  ])('does not persist a successful probe on %s', async (_name, load) => {
    const { values, repository } = repositoryFixture();
    const oldBars = weekdaysEnding(PREVIOUS_DATE, 70);
    await saveCache(repository, 'eastmoney', oldBars);
    const loadDailyHistory = vi.fn(load as any);
    await scan(repository, loadDailyHistory, `${TRADING_DATE}T08:00:00.000Z`);
    const stored = [...values.values()].find((value: any) => value.provider === 'eastmoney') as any;
    expect(stored.lastSuccessfulProbeAt).toBeUndefined();
    await scan(repository, loadDailyHistory, `${TRADING_DATE}T08:05:00.000Z`);
    expect(loadDailyHistory.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('does not persist a probe when the cache write fails', async () => {
    const { repository, failWrites } = repositoryFixture();
    const oldBars = weekdaysEnding(PREVIOUS_DATE, 70);
    await saveCache(repository, 'eastmoney', oldBars);
    failWrites();
    const loadDailyHistory = vi.fn(async () => [oldBars[oldBars.length - 1]]);
    await scan(repository, loadDailyHistory, `${TRADING_DATE}T08:00:00.000Z`);
    await scan(repository, loadDailyHistory, `${TRADING_DATE}T08:05:00.000Z`);
    expect(loadDailyHistory.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('does not mark cold full-history fetches as incremental probes and reuses the same-day cache', async () => {
    const { values, repository } = repositoryFixture();
    const firstItem: ScanUniverseItem = {
      ...ITEM,
      code: '510000',
      name: '冷缓存首轮东方财富 ETF',
    };
    const items = [ITEM, firstItem];
    const oldBars = weekdaysEnding(PREVIOUS_DATE, 2400);
    const loadDailyHistory = vi.fn(async () => oldBars);
    const providerCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (request, _quote, provider) => {
        providerCalls.push(`${request.code}:${provider}`);
        return {
          validity: 'VALID',
          series: {
            interval: 'daily',
            asOfDate: PREVIOUS_DATE,
            bars: oldBars,
            excludedInProgressBar: false,
            source: provider,
          },
        } as never;
      },
    );
    const quotes = new Map(items.map((item) => [
      `${item.exchange}:${item.code}`,
      quote(item),
    ]));
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: items })),
      loadInput: vi.fn(async () => { throw new Error('cache path is expected'); }),
      loadQuote: vi.fn(async () => { throw new Error('batch quote path is expected'); }),
      loadQuotes: vi.fn(async () => quotes),
      loadDailyHistory,
      getHistoryCacheRepository: () => repository,
      now: () => `${TRADING_DATE}T08:00:00.000Z`,
    };

    await runManualEtfScan(
      new AbortController().signal, () => undefined, deps, defaultFilterConfig(),
    );
    const firstScanHistoryRequestCount = loadDailyHistory.mock.calls.length;
    const firstScanProviderCalls = [...providerCalls];
    expect(firstScanHistoryRequestCount).toBeGreaterThan(0);
    expect(firstScanProviderCalls).toContain(`${ITEM.code}:BaoStock`);

    const storedBaoStock = [...values.values()].find((value: any) =>
      value.code === ITEM.code && value.provider === 'BaoStock',
    ) as any;
    expect(storedBaoStock).toBeDefined();
    expect(storedBaoStock.lastSuccessfulProbeAt).toBeUndefined();
    expect(storedBaoStock.lastSuccessfulProbeTradingDate).toBeUndefined();
    expect(storedBaoStock.lastBarDate).toBe(PREVIOUS_DATE);

    deps.now = () => `${TRADING_DATE}T08:05:00.000Z`;
    await runManualEtfScan(
      new AbortController().signal, () => undefined, deps, defaultFilterConfig(),
    );
    expect(loadDailyHistory).toHaveBeenCalledTimes(firstScanHistoryRequestCount);
    expect(providerCalls).toEqual(firstScanProviderCalls);
  });

  it('keeps probe fields independent for different providers', async () => {
    const oldBars = weekdaysEnding(PREVIOUS_DATE, 70);
    const first = createHistoryCacheRecord({
      identity: identity('eastmoney'), fetchedAt: `${PREVIOUS_DATE}T08:00:00.000Z`, bars: oldBars,
    });
    const probed = withSuccessfulHistoryProbe(first, `${TRADING_DATE}T08:00:00.000Z`, TRADING_DATE);
    const other = createHistoryCacheRecord({
      identity: identity('BaoStock'), fetchedAt: `${PREVIOUS_DATE}T08:00:00.000Z`, bars: oldBars,
    });
    expect(probed.lastSuccessfulProbeAt).toBe(`${TRADING_DATE}T08:00:00.000Z`);
    expect(other.lastSuccessfulProbeAt).toBeUndefined();
    expect(probed.lastBarDate).toBe(first.lastBarDate);
    expect(probed.fetchedAt).toBe(first.fetchedAt);
    expect(probed.bars).toEqual(first.bars);
  });

  it('requests a BaoStock overlap window that includes the cached tail', async () => {
    const { values, repository } = repositoryFixture();
    const oldBars = weekdaysEnding(PREVIOUS_DATE, 70);
    const oldLast = oldBars[oldBars.length - 1];
    await saveCache(repository, 'BaoStock', oldBars);

    const providerStartDates: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider, _signal, startDate) => {
        expect(provider).toBe('BaoStock');
        if (startDate) providerStartDates.push(startDate);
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
    const loadDailyHistory = vi.fn(async () => {
      throw new Error('Eastmoney cache is not present');
    });

    await scan(repository, loadDailyHistory, `${TRADING_DATE}T08:00:00.000Z`);

    expect(providerStartDates).toEqual(['2026-12-10']);
    const stored = [...values.values()].find((value: any) => value.provider === 'BaoStock') as any;
    expect(stored.lastSuccessfulProbeTradingDate).toBe(TRADING_DATE);
    expect(stored.lastBarDate).toBe(PREVIOUS_DATE);
    expect(stored.fetchedAt).toBe(`${PREVIOUS_DATE}T08:00:00.000Z`);
  });

  it('derives an overlap-safe request start date and rejects invalid dates', () => {
    expect(historyIncrementalStartDate('2026-12-11')).toBe('2026-12-10');
    expect(historyIncrementalStartDate('2026-12-14')).toBe('2026-12-13');
    expect(() => historyIncrementalStartDate('2026-02-30')).toThrow('缓存尾日无效');
  });

});
