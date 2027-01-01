import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createHistoryCacheRecord,
  historyCacheIdentityFromRecord,
  validateHistoryCacheHeader,
  validateHistoryCacheRecord,
  type HistoryCacheIdentity,
  type HistoryCacheRecord,
} from './history';
import { runManualEtfScan, type ManualEtfScanDependencies } from './manual-scan';
import { createHistoryCacheRepository, historyCacheIdentityKey, type HistoryCacheDriver } from './history-cache-storage';
import {
  createHistoryCachePreload,
  createPreloadableHistoryCacheRepository,
} from './manual-scan-cache-preload';
import type { EastmoneyEtfDailyHistoryRequest } from './eastmoney-scan-source';
import type { ScanUniverseItem } from './official-scan-universe';
import { emptyFilterConfig } from './presets';
import { fetchNoAdjustTechnicalHistoryFromProvider } from '../market-data';

vi.mock('../market-data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../market-data')>();
  return { ...actual, fetchNoAdjustTechnicalHistoryFromProvider: vi.fn() };
});

const historyCalls = vi.hoisted(() => ({ fullValidate: 0, headerValidate: 0 }));
vi.mock('./history', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./history')>();
  return {
    ...actual,
    validateHistoryCacheRecord: (...args: Parameters<typeof actual.validateHistoryCacheRecord>) => {
      historyCalls.fullValidate += 1;
      return actual.validateHistoryCacheRecord(...args);
    },
    validateHistoryCacheHeader: (...args: Parameters<typeof actual.validateHistoryCacheHeader>) => {
      historyCalls.headerValidate += 1;
      return actual.validateHistoryCacheHeader(...args);
    },
  };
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

function item(code = '510300', exchange: 'SH' | 'SZ' = 'SH'): ScanUniverseItem {
  return {
    code,
    name: `${code}ETF`,
    exchange,
    assetClass: 'stock',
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

function identityFor(
  target: ScanUniverseItem,
  provider: 'eastmoney' | 'BaoStock' | '腾讯行情' = 'eastmoney',
): HistoryCacheIdentity {
  const parserVersion = provider === 'eastmoney'
    ? 'eastmoney-kline-v2'
    : provider === 'BaoStock'
      ? 'baostock-rust-v2'
      : 'tencent-kline-v2';
  return {
    assetType: 'etf',
    code: target.code,
    exchange: target.exchange,
    provider,
    adjustment: 'none',
    timeframe: '1d',
    schemaVersion: 1,
    parserVersion,
  };
}

function recordFor(
  target: ScanUniverseItem,
  provider: 'eastmoney' | 'BaoStock' | '腾讯行情',
  bars: TestBar[],
  fetchedAt: string,
  options: { historyComplete?: boolean; nextPageEnd?: string } = {},
): HistoryCacheRecord {
  return createHistoryCacheRecord({
    identity: identityFor(target, provider),
    fetchedAt,
    bars,
    ...options,
  });
}

function driverFor(
  values: Map<string, unknown>,
  options: { scan?: boolean; scanError?: Error; getMany?: boolean } = {},
) {
  const driver: HistoryCacheDriver = {
    get: vi.fn(async (key: string) => values.get(key)),
    put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
    ...(options.scan === false
      ? {}
      : {
          scan: vi.fn(async (onEntry: (key: string, value: unknown) => void) => {
            if (options.scanError) throw options.scanError;
            for (const [key, value] of values.entries()) onEntry(key, value);
          }),
        }),
    ...(options.getMany === false
      ? {}
      : {
          getMany: vi.fn(async (keys: readonly string[]) => {
            const found = new Map<string, unknown>();
            for (const key of keys) if (values.has(key)) found.set(key, values.get(key));
            return found;
          }),
        }),
  };
  return driver;
}

function seedRecord(
  values: Map<string, unknown>,
  record: HistoryCacheRecord,
  storedKey = historyCacheIdentityKey(record),
): void {
  values.set(storedKey, record);
}

function dailyOnlyConfig(minBars: number) {
  const base = emptyFilterConfig();
  return {
    ...base,
    daily: { ...base.daily, enabled: true, minBars },
  };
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

function dependencies(
  repository: ReturnType<typeof createPreloadableHistoryCacheRepository>,
  items: ScanUniverseItem[],
  loadDailyHistory: ManualEtfScanDependencies['loadDailyHistory'],
): ManualEtfScanDependencies {
  return {
    loadUniverse: vi.fn(async () => ({ rows: items })),
    loadInput: vi.fn(async () => { throw new Error('cache path must not use cold loadInput'); }),
    loadQuote: vi.fn(async (target) => quote(target)),
    loadQuotes: vi.fn(async () => new Map(items.map((target) => [`${target.exchange}:${target.code}`, quote(target)]))),
    loadDailyHistory,
    getHistoryCacheRepository: () => repository,
    now: () => `${TRADING_DATE}T08:00:00.000Z`,
  };
}

describe('lazy history cache preload', () => {
  beforeEach(() => {
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset();
    historyCalls.fullValidate = 0;
    historyCalls.headerValidate = 0;
  });

  afterEach(async () => {
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset();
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

  it('builds a header manifest and validates full records on demand with keyed release', async () => {
    const target = item();
    const validBars = weekdaysEnding(TRADING_DATE, 40);
    const valid = recordFor(target, 'eastmoney', validBars, AFTER_CLOSE_FETCHED_AT);
    const incomplete = recordFor(target, '腾讯行情', weekdaysEnding(TRADING_DATE, 40), AFTER_CLOSE_FETCHED_AT, {
      historyComplete: false,
      nextPageEnd: '20200101',
    });
    const wrongKey = recordFor(item('510500', 'SZ'), 'eastmoney', validBars, AFTER_CLOSE_FETCHED_AT);
    const values = new Map<string, unknown>();
    seedRecord(values, valid);
    seedRecord(values, incomplete);
    seedRecord(values, wrongKey, 'bogus|stored|key');
    const driver = driverFor(values);

    const preload = await createHistoryCachePreload(driver);
    expect(preload).toBeDefined();
    if (!preload) return;
    const validKey = historyCacheIdentityKey(identityFor(target));
    expect(preload.manifest.get(validKey)).toEqual({ historyComplete: true });
    expect(preload.manifest.get(historyCacheIdentityKey(identityFor(target, '腾讯行情'))))
      .toEqual({ historyComplete: false });
    expect(preload.manifest.has('bogus|stored|key')).toBe(false);

    const validResult = preload.validate(identityFor(target));
    expect(validResult.valid).toBe(true);
    const incompleteResult = preload.validate(identityFor(target, '腾讯行情'));
    expect(incompleteResult.valid).toBe(true);
    if (incompleteResult.valid) expect(incompleteResult.record.historyComplete).toBe(false);
    // Header checks pass for a record whose bar values are corrupt; full
    // validation still rejects it and it is never used as a series.
    const corruptBars = validBars.map((bar, index) => index === 5 ? { ...bar, close: -1 } : bar);
    const corruptBar = { ...valid, bars: corruptBars };
    const corruptValues = new Map<string, unknown>();
    seedRecord(corruptValues, corruptBar);
    const preload2 = await createHistoryCachePreload(driverFor(corruptValues));
    expect(preload2?.manifest.get(validKey)).toEqual({ historyComplete: true });
    expect(preload2?.validate(identityFor(target)).valid).toBe(false);
    expect(preload2?.validate(identityFor(target, 'BaoStock'))).toEqual({
      valid: false, reason: 'cache_missing',
    });

    preload.releaseKeys([validKey]);
    expect(preload.validate(identityFor(target))).toEqual({ valid: false, reason: 'cache_missing' });
  });

  it('shares one header validator between preload validation and full record validation', () => {
    const target = item();
    const bars = weekdaysEnding(TRADING_DATE, 40);
    const base = recordFor(target, 'eastmoney', bars, AFTER_CLOSE_FETCHED_AT);
    const identity = identityFor(target);
    const incomplete = recordFor(target, 'eastmoney', bars, AFTER_CLOSE_FETCHED_AT, {
      historyComplete: false,
      nextPageEnd: '20200101',
    });

    for (const validRecord of [base, incomplete]) {
      const header = validateHistoryCacheHeader(validRecord, identity);
      const full = validateHistoryCacheRecord(validRecord, identity);
      expect(header.valid).toBe(true);
      expect(full.valid).toBe(true);
      if (header.valid && full.valid) {
        expect(header.header.historyComplete).toBe(full.record.historyComplete);
      }
    }

    const invalidCases: Array<[string, unknown, HistoryCacheIdentity, string]> = [
      ['identity mismatch', { ...base, code: '510500' }, identity, 'identity_mismatch:code'],
      ['invalid expected identity', base, { ...identity, code: 'bad' }, 'expected_identity_invalid'],
      ['fetchedAt missing', { ...base, fetchedAt: undefined }, identity, 'fetched_at_missing'],
      ['fetchedAt invalid', { ...base, fetchedAt: 'not-an-iso-time' }, identity, 'fetched_at_invalid'],
      ['barCount mismatch', { ...base, barCount: base.barCount + 1 }, identity, 'bar_count_mismatch'],
      ['date bounds mismatch', { ...base, lastBarDate: PREVIOUS_DATE }, identity, 'date_bounds_mismatch'],
      ['historyComplete invalid', { ...base, historyComplete: 'yes' }, identity, 'history_complete_invalid'],
      ['incomplete without cursor', { ...base, historyComplete: false }, identity, 'page_cursor_invalid'],
      ['incomplete with invalid cursor date', { ...base, historyComplete: false, nextPageEnd: '20261340' }, identity, 'page_cursor_invalid'],
      ['incomplete with too-new cursor', { ...base, historyComplete: false, nextPageEnd: '20261231' }, identity, 'page_cursor_invalid'],
      ['complete with page cursor', { ...base, nextPageEnd: '20200101' }, identity, 'completed_cache_has_page_cursor'],
      ['probe fields incomplete', { ...base, lastSuccessfulProbeAt: AFTER_CLOSE_FETCHED_AT }, identity, 'probe_fields_incomplete'],
      ['probe at invalid', {
        ...base, lastSuccessfulProbeAt: 'bad', lastSuccessfulProbeTradingDate: TRADING_DATE,
      }, identity, 'probe_at_invalid'],
      ['probe date invalid', {
        ...base, lastSuccessfulProbeAt: AFTER_CLOSE_FETCHED_AT, lastSuccessfulProbeTradingDate: PREVIOUS_DATE,
      }, identity, 'probe_date_invalid'],
      ['cacheKey mismatch', { ...base, cacheKey: 'bad-cache-key' }, identity, 'cache_key_mismatch'],
    ];
    for (const [name, value, expected, reason] of invalidCases) {
      const header = validateHistoryCacheHeader(value, expected);
      const full = validateHistoryCacheRecord(value, expected);
      expect(header, name).toMatchObject({ valid: false, reason });
      expect(full, name).toMatchObject({ valid: false, reason });
    }

    // Header validation intentionally does not walk inner bars; full validation
    // still rejects corrupt OHLCV/close values before any series is used.
    const corruptBars = bars.map((bar, index) => index === 5 ? { ...bar, close: -1 } : bar);
    const corruptRecord = { ...base, bars: corruptBars };
    expect(validateHistoryCacheHeader(corruptRecord, identity).valid).toBe(true);
    expect(validateHistoryCacheRecord(corruptRecord, identity)).toMatchObject({
      valid: false, reason: 'bar_invalid:5',
    });

    const badFirstDate = { ...base, bars: bars.map((bar, index) => index === 0 ? { ...bar, date: 'bad' } : bar) };
    expect(validateHistoryCacheHeader(badFirstDate, identity)).toMatchObject({
      valid: false, reason: 'bar_invalid:0',
    });
    expect(validateHistoryCacheRecord(badFirstDate, identity)).toMatchObject({
      valid: false, reason: 'bar_invalid:0',
    });
    expect(historyCacheIdentityFromRecord(corruptRecord)).toEqual(identity);
  });

  it('builds the manifest from headers without invoking full bar validation', async () => {
    const complete = item('510300');
    const incomplete = item('510500');
    const values = new Map<string, unknown>();
    seedRecord(values, recordFor(complete, 'eastmoney', weekdaysEnding(TRADING_DATE, 40), AFTER_CLOSE_FETCHED_AT));
    seedRecord(values, recordFor(incomplete, '腾讯行情', weekdaysEnding(TRADING_DATE, 40), AFTER_CLOSE_FETCHED_AT, {
      historyComplete: false,
      nextPageEnd: '20200101',
    }));
    historyCalls.fullValidate = 0;
    historyCalls.headerValidate = 0;

    const preload = await createHistoryCachePreload(driverFor(values));
    expect(preload).toBeDefined();
    if (!preload) return;
    expect(preload.manifest.size).toBe(2);
    expect(historyCalls.fullValidate).toBe(0);
    expect(historyCalls.headerValidate).toBe(2);

    expect(preload.validate(identityFor(complete))).toMatchObject({ valid: true });
    expect(historyCalls.fullValidate).toBe(1);
  });

  it('reuses a fresh complete primary cache without touching fallback provider caches', async () => {
    const target = item();
    const values = new Map<string, unknown>();
    seedRecord(values, recordFor(target, 'eastmoney', weekdaysEnding(TRADING_DATE, 70), AFTER_CLOSE_FETCHED_AT));
    seedRecord(values, recordFor(target, '腾讯行情', weekdaysEnding(TRADING_DATE, 70), AFTER_CLOSE_FETCHED_AT, {
      historyComplete: false,
      nextPageEnd: '20200101',
    }));
    const driver = driverFor(values);
    const repository = createPreloadableHistoryCacheRepository(driver);
    const loadDailyHistory = vi.fn(async () => { throw new Error('same-day cache must not request history'); });
    const progress = vi.fn();
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      progress,
      dependencies(repository, [target], loadDailyHistory),
      dailyOnlyConfig(30),
    );

    expect(driver.scan).toHaveBeenCalledTimes(1);
    expect(driver.get).not.toHaveBeenCalled();
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    expect(snapshot.rows[0].historySource).toBe('东方财富');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({
      completed: 1, failed: 0, cacheHits: 1, cacheMisses: 0, cacheErrors: 0,
    }));
  });

  it('lets a fresh complete fallback cache win when the fresh primary is below minBars', async () => {
    const target = item();
    const values = new Map<string, unknown>();
    seedRecord(values, recordFor(target, 'eastmoney', weekdaysEnding(TRADING_DATE, 20), AFTER_CLOSE_FETCHED_AT));
    seedRecord(values, recordFor(target, '腾讯行情', weekdaysEnding(TRADING_DATE, 70), AFTER_CLOSE_FETCHED_AT));
    const repository = createPreloadableHistoryCacheRepository(driverFor(values));
    const loadDailyHistory = vi.fn(async () => { throw new Error('fresh caches must not request history'); });

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, [target], loadDailyHistory),
      dailyOnlyConfig(30),
    );

    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    expect(snapshot.rows[0].historySource).toBe('腾讯行情');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].periods.daily.lastBarDate).toBe(TRADING_DATE);
  });

  it('keeps a fresh below-minBars primary after close without loading fallback providers', async () => {
    const target = item();
    const values = new Map<string, unknown>();
    seedRecord(values, recordFor(target, 'eastmoney', weekdaysEnding(TRADING_DATE, 20), AFTER_CLOSE_FETCHED_AT));
    seedRecord(values, recordFor(target, '腾讯行情', weekdaysEnding(TRADING_DATE, 70), AFTER_CLOSE_FETCHED_AT, {
      historyComplete: false,
      nextPageEnd: '20200101',
    }));
    const driver = driverFor(values);
    const repository = createPreloadableHistoryCacheRepository(driver);
    const loadDailyHistory = vi.fn(async () => { throw new Error('fresh primary cache must be reused'); });
    const progress = vi.fn();

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      progress,
      dependencies(repository, [target], loadDailyHistory),
      dailyOnlyConfig(30),
    );

    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    expect(snapshot.rows[0].historySource).toBe('东方财富');
    expect(snapshot.rows[0].periods.daily.status).toBe('insufficient_history');
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({
      completed: 1, failed: 0, cacheHits: 1, cacheMisses: 0, cacheErrors: 0,
    }));
  });

  it('preserves before-close fallback miss accounting when the fresh primary is below minBars', async () => {
    const target = item();
    const values = new Map<string, unknown>();
    seedRecord(values, recordFor(target, 'eastmoney', weekdaysEnding(TRADING_DATE, 20), AFTER_CLOSE_FETCHED_AT));
    seedRecord(values, recordFor(target, '腾讯行情', weekdaysEnding(TRADING_DATE, 70), AFTER_CLOSE_FETCHED_AT, {
      historyComplete: false,
      nextPageEnd: '20200101',
    }));
    const repository = createPreloadableHistoryCacheRepository(driverFor(values));
    const loadDailyHistory = vi.fn(async () => { throw new Error('fresh primary cache must be reused'); });
    const baseDeps = dependencies(repository, [target], loadDailyHistory);
    const progress = vi.fn();
    const preCloseQuote = {
      ...quote(target),
      quoteTime: `${TRADING_DATE} 11:30:00（北京时间）`,
    };
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      progress,
      {
        ...baseDeps,
        loadQuote: vi.fn(async () => preCloseQuote),
        loadQuotes: vi.fn(async () => new Map([[`${target.exchange}:${target.code}`, preCloseQuote]])),
      },
      dailyOnlyConfig(30),
    );

    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    expect(snapshot.rows[0].historySource).toBe('东方财富');
    expect(snapshot.rows[0].periods.daily.status).toBe('insufficient_history');
    // Only the missing BaoStock record counts as a miss; the incomplete Tencent
    // record is still a valid cache entry and must not be treated as missing.
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({
      completed: 1, failed: 0, cacheHits: 1, cacheMisses: 1, cacheErrors: 0,
    }));
  });

  it('matches legacy preload rows and counters for a mixed same-day and fallback-cache pool', async () => {
    const primaryOnly = item('510500', 'SH');
    const fallbackWins = item('510300', 'SH');
    const items = [fallbackWins, primaryOnly];
    const values = new Map<string, unknown>();
    seedRecord(values, recordFor(fallbackWins, 'eastmoney', weekdaysEnding(TRADING_DATE, 20), AFTER_CLOSE_FETCHED_AT));
    seedRecord(values, recordFor(fallbackWins, '腾讯行情', weekdaysEnding(TRADING_DATE, 70), AFTER_CLOSE_FETCHED_AT));
    seedRecord(values, recordFor(primaryOnly, 'eastmoney', weekdaysEnding(TRADING_DATE, 70), AFTER_CLOSE_FETCHED_AT));
    const legacyRepository = createHistoryCacheRepository(driverFor(values));
    const lazyRepository = createPreloadableHistoryCacheRepository(driverFor(values));
    const loadDailyHistory = vi.fn(async () => { throw new Error('fresh caches must not request history'); });

    const run = async (
      repository: ReturnType<typeof createHistoryCacheRepository> | ReturnType<typeof createPreloadableHistoryCacheRepository>,
    ) => {
      vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset();
      const progress = vi.fn();
      const snapshot = await runManualEtfScan(
        new AbortController().signal,
        progress,
        dependencies(repository as ReturnType<typeof createPreloadableHistoryCacheRepository>, items, loadDailyHistory),
        dailyOnlyConfig(30),
      );
      return { snapshot, progress: progress.mock.lastCall?.[0] };
    };

    const legacy = await run(legacyRepository);
    const lazy = await run(lazyRepository);
    const normalize = (snapshot: typeof legacy.snapshot) => ({
      ...snapshot,
      generatedAt: 'fixed',
      rows: snapshot.rows.map((row) => ({ ...row, fetchedAt: 'fixed' })),
    });
    expect(normalize(lazy.snapshot)).toEqual(normalize(legacy.snapshot));
    expect(lazy.progress).toEqual(legacy.progress);
    expect(loadDailyHistory).not.toHaveBeenCalled();
  });

  it('falls back to per-item repository reads when the bulk preload read fails', async () => {
    const target = item();
    const values = new Map<string, unknown>();
    seedRecord(values, recordFor(target, 'eastmoney', weekdaysEnding(TRADING_DATE, 70), AFTER_CLOSE_FETCHED_AT));
    const driver = driverFor(values, { scanError: new Error('scan unavailable'), getMany: false });
    const repository = createPreloadableHistoryCacheRepository(driver);
    const loadDailyHistory = vi.fn(async () => { throw new Error('cached record must be reused'); });

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, [target], loadDailyHistory),
      dailyOnlyConfig(30),
    );

    expect(driver.get).toHaveBeenCalledTimes(1);
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(snapshot.rows[0].historySource).toBe('东方财富');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
  });

  it('rejects a header-valid cache whose bars are corrupt before using it', async () => {
    const target = item();
    const bars = weekdaysEnding(TRADING_DATE, 70);
    const record = recordFor(target, 'eastmoney', bars, AFTER_CLOSE_FETCHED_AT);
    const corruptBars = bars.map((bar, index) => index === 5 ? { ...bar, close: -1 } : bar);
    const corruptRecord = { ...record, bars: corruptBars };
    const values = new Map<string, unknown>();
    seedRecord(values, corruptRecord);
    const repository = createPreloadableHistoryCacheRepository(driverFor(values));
    const freshBars = weekdaysEnding(TRADING_DATE, 80);
    const loadDailyHistory = vi.fn(async () => freshBars);
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async () => { throw new Error('fallback unavailable'); },
    );

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, [target], loadDailyHistory),
      dailyOnlyConfig(30),
    );

    expect(loadDailyHistory).toHaveBeenCalled();
    expect(snapshot.rows[0].historySource).toBe('东方财富');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].periods.daily.barCount).toBe(80);
    expect(snapshot.rows[0].periods.daily.close).toBeGreaterThan(0);
  });

  it('assigns cold cohorts and freezes first-round coverage with lazy cache reads', async () => {
    const items = ['510300', '510500', '510700'].map((code) => item(code, 'SH'));
    const values = new Map<string, unknown>();
    const repository = createPreloadableHistoryCacheRepository(driverFor(values));
    const deepBars = weekdaysEnding(TRADING_DATE, 130);
    const loadDailyHistory = vi.fn(async (
      target: ScanUniverseItem,
      _signal: AbortSignal,
      _request?: EastmoneyEtfDailyHistoryRequest,
    ) => {
      if (target.code === '510300') throw new Error('Eastmoney cold failure');
      return deepBars;
    });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => providerResult(provider, deepBars),
    );
    const progress = vi.fn();

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      progress,
      dependencies(repository, items, loadDailyHistory),
      dailyOnlyConfig(120),
    );

    expect(snapshot.rows).toHaveLength(items.length);
    for (const row of snapshot.rows) expect(row.periods.daily.status).toBe('ready');
    // 510300 failed its Eastmoney first round and succeeded through a phase-2
    // fallback retry; first-round coverage must remain frozen at the initial
    // assignment (one per provider), not count the retry.
    const last = progress.mock.lastCall?.[0];
    const diagnostics = last?.providerDiagnostics;
    expect(diagnostics).toBeDefined();
    if (!diagnostics) return;
    expect(diagnostics['东方财富'].firstRoundAssigned).toBe(1);
    expect(diagnostics.BaoStock.firstRoundAssigned).toBe(1);
    expect(diagnostics['腾讯行情'].firstRoundAssigned).toBe(1);
    expect(diagnostics['东方财富'].firstRoundSufficient).toBe(0);
    expect(diagnostics.BaoStock.firstRoundSufficient).toBe(1);
    expect(diagnostics['腾讯行情'].firstRoundSufficient).toBe(1);
  });

  it('keeps stale-primary multi-provider fallback working with lazy cache records', async () => {
    const target = item();
    const values = new Map<string, unknown>();
    seedRecord(values, recordFor(target, 'eastmoney', weekdaysEnding(PREVIOUS_DATE, 70), `${PREVIOUS_DATE}T08:00:00.000Z`));
    const repository = createPreloadableHistoryCacheRepository(driverFor(values));
    const deepBars = weekdaysEnding(TRADING_DATE, 70);
    const loadDailyHistory = vi.fn(async () => { throw new Error(EASTMONEY_TLS_ERROR); });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        if (provider === 'BaoStock') throw new Error(BAOSTOCK_BLACKLIST_ERROR);
        return providerResult(provider, deepBars);
      },
    );

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, [target], loadDailyHistory),
      dailyOnlyConfig(30),
    );

    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(snapshot.rows[0].historySource).toBe('腾讯行情');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].periods.daily.lastBarDate).toBe(TRADING_DATE);
  });
});
