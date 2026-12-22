import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createHistoryCacheRecord,
  historyIncrementalStartDate,
  validateHistoryCacheRecord,
  type HistoryCacheIdentity,
  type HistoryCacheRecord,
} from './history';
import { isHistoryCacheFreshForQuote, runManualEtfScan, type ManualEtfScanDependencies } from './manual-scan';
import { createHistoryCacheRepository, type HistoryCacheDriver } from './history-cache-storage';
import { updateHistoryCacheRecord } from './history-cache-update';
import type { EastmoneyEtfDailyHistoryRequest } from './eastmoney-scan-source';
import type { ScanUniverseItem } from './official-scan-universe';
import { emptyFilterConfig } from './presets';
import { fetchNoAdjustTechnicalHistoryFromProvider } from '../market-data';

vi.mock('../market-data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../market-data')>();
  return { ...actual, fetchNoAdjustTechnicalHistoryFromProvider: vi.fn() };
});

const THURSDAY = '2026-12-17';
const FRIDAY = '2026-12-18';
const MONDAY = '2026-12-21';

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
      bars.unshift(completeBar(cursor.toISOString().slice(0, 10), 3 + bars.length * 0.001));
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

function identityFor(target: ScanUniverseItem, provider: 'eastmoney' | 'BaoStock' | '腾讯行情'): HistoryCacheIdentity {
  const parserVersion = provider === 'eastmoney'
    ? 'eastmoney-kline-v2'
    : provider === 'BaoStock'
      ? 'baostock-rust-v1'
      : 'tencent-kline-v1';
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

function quote(target: ScanUniverseItem, tradingDate = FRIDAY, time = '16:14:49') {
  return {
    code: target.code,
    name: target.name,
    tradingDate,
    quoteTime: `${tradingDate} ${time}（北京时间）`,
    source: '东方财富' as const,
  };
}

function repositoryFixture() {
  const values = new Map<string, unknown>();
  const driver: HistoryCacheDriver = {
    get: vi.fn(async (key: string) => values.get(key)),
    put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
  };
  return { values, repository: createHistoryCacheRepository(driver) };
}

async function saveCache(
  repository: ReturnType<typeof createHistoryCacheRepository>,
  target: ScanUniverseItem,
  provider: 'eastmoney' | 'BaoStock' | '腾讯行情',
  bars: Array<{ date: string; close: number }>,
  fetchedAt: string,
): Promise<void> {
  await repository.save(createHistoryCacheRecord({
    identity: identityFor(target, provider),
    fetchedAt,
    bars,
  }));
}

function dependencies(
  target: ScanUniverseItem,
  repository: ReturnType<typeof createHistoryCacheRepository>,
  loadDailyHistory: ManualEtfScanDependencies['loadDailyHistory'],
  now: () => string,
  quoteValue = quote(target),
): ManualEtfScanDependencies {
  return {
    loadUniverse: vi.fn(async () => ({ rows: [target] })),
    loadInput: vi.fn(async () => { throw new Error('warm cache must not use the cold scan path'); }),
    loadQuote: vi.fn(async () => { throw new Error('batch quote should be used'); }),
    loadQuotes: vi.fn(async () => new Map([[`${target.exchange}:${target.code}`, quoteValue]])),
    loadDailyHistory,
    getHistoryCacheRepository: () => repository,
    now,
  };
}

function recordEnding(
  target: ScanUniverseItem,
  lastBarDate: string,
  fetchedAt: string,
  lastBarClose = 3.1,
): HistoryCacheRecord {
  const bars = weekdaysEnding(lastBarDate, 2);
  const previous = bars[0]!;
  return createHistoryCacheRecord({
    identity: identityFor(target, '腾讯行情'),
    fetchedAt,
    bars: [previous, { date: lastBarDate, close: lastBarClose }],
  });
}

describe('weekend and non-trading-day cache freshness', () => {
  beforeEach(() => {
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset();
  });

  it('refreshes a stale Thursday cache once on Sunday, then reuses it on Sunday repeat and Monday pre-open', async () => {
    const { values, repository } = repositoryFixture();
    const target = item();
    const oldBars = weekdaysEnding(THURSDAY, 70);
    const oldLast = oldBars[oldBars.length - 1]!;
    await saveCache(repository, target, 'eastmoney', oldBars, `${THURSDAY}T08:00:00.000Z`);
    const loadDailyHistory = vi.fn(async (
      _item: ScanUniverseItem,
      _signal: AbortSignal,
      request?: EastmoneyEtfDailyHistoryRequest,
    ) => {
      expect(request).toBe(historyIncrementalStartDate(THURSDAY));
      return [oldLast, completeBar(FRIDAY, oldLast.close + 0.1)];
    });
    let now = '2026-12-20T05:39:00.000Z'; // Sunday 13:39 Shanghai
    const deps = dependencies(target, repository, loadDailyHistory, () => now);
    const progress = vi.fn();

    const first = await runManualEtfScan(new AbortController().signal, progress, deps, emptyFilterConfig());
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(first.rows[0]!.periods.daily.status).toBe('ready');
    expect(first.rows[0]!.periods.daily.lastBarDate).toBe(FRIDAY);
    const storedAfterFirst = [...values.values()].find((value) =>
      (value as HistoryCacheRecord).provider === 'eastmoney',
    ) as HistoryCacheRecord;
    expect(storedAfterFirst.lastBarDate).toBe(FRIDAY);
    expect(storedAfterFirst.fetchedAt).toBe(now);

    now = '2026-12-20T06:00:00.000Z'; // Sunday 14:00 Shanghai, same quote snapshot
    const second = await runManualEtfScan(new AbortController().signal, progress, deps, emptyFilterConfig());
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(second.rows[0]!.periods.daily.status).toBe('ready');
    expect(second.rows[0]!.periods.daily.lastBarDate).toBe(FRIDAY);
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ cacheErrors: 0 }));
    expect(progress.mock.lastCall?.[0].cacheHits).toBeGreaterThanOrEqual(1);

    now = '2026-12-21T00:00:00.000Z'; // Monday 08:00 Shanghai, market still pre-open
    const third = await runManualEtfScan(new AbortController().signal, progress, deps, emptyFilterConfig());
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(third.rows[0]!.periods.daily.status).toBe('ready');
    expect(third.rows[0]!.periods.daily.lastBarDate).toBe(FRIDAY);
  });

  it('rejects a weekend-fetched quote cache once a later trading day has opened', () => {
    const target = item();
    const previousCloseQuote = { tradingDate: FRIDAY, quotedAt: `${FRIDAY} 16:14:49（北京时间）` };

    expect(isHistoryCacheFreshForQuote(
      recordEnding(target, FRIDAY, '2026-12-20T05:39:00.000Z'),
      previousCloseQuote,
    )).toBe(true);
    expect(isHistoryCacheFreshForQuote(
      recordEnding(target, FRIDAY, '2026-12-21T00:00:00.000Z'), // Monday 08:00 pre-open
      previousCloseQuote,
    )).toBe(true);
    expect(isHistoryCacheFreshForQuote(
      recordEnding(target, FRIDAY, '2026-12-21T02:00:00.000Z'), // Monday 10:00 after open
      previousCloseQuote,
    )).toBe(false);
  });

  it('reuses the confirmed Friday cache before Monday close, then requires an increment once Monday close arrives', async () => {
    const { repository } = repositoryFixture();
    const target = item();
    const bars = weekdaysEnding(FRIDAY, 70);
    const fridayBar = bars[bars.length - 1]!;
    await saveCache(repository, target, 'eastmoney', bars, '2026-12-20T05:39:00.000Z');

    const loadDailyHistory = vi.fn(async (
      _item: ScanUniverseItem,
      _signal: AbortSignal,
      request?: EastmoneyEtfDailyHistoryRequest,
    ) => {
      expect(request).toBe(historyIncrementalStartDate(FRIDAY));
      return [fridayBar, completeBar(MONDAY, fridayBar.close + 0.2)];
    });
    let now = '2026-12-21T02:00:00.000Z'; // Monday 10:00 Shanghai, new intraday quote
    const intradayQuote = quote(target, MONDAY, '10:00:00');
    const deps = dependencies(target, repository, loadDailyHistory, () => now, intradayQuote);

    const intraday = await runManualEtfScan(new AbortController().signal, () => undefined, deps, emptyFilterConfig());
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(intraday.asOf).toBe(MONDAY);
    expect(intraday.rows[0]!.periods.daily.status).toBe('ready');
    expect(intraday.rows[0]!.periods.daily.lastBarDate).toBe(FRIDAY);

    now = '2026-12-21T07:05:00.000Z'; // Monday 15:05 Shanghai, new confirmed close quote
    const closeQuote = quote(target, MONDAY, '15:05:00');
    deps.loadQuotes = vi.fn(async () => new Map([[`${target.exchange}:${target.code}`, closeQuote]]));
    const closed = await runManualEtfScan(new AbortController().signal, () => undefined, deps, emptyFilterConfig());
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(closed.rows[0]!.periods.daily.status).toBe('ready');
    expect(closed.rows[0]!.periods.daily.lastBarDate).toBe(MONDAY);
  });

  it('treats multi-day official holidays as non-trading days, not as missed sessions', async () => {
    const target = item();
    const holidayQuote = {
      tradingDate: '2026-09-30',
      quotedAt: '2026-09-30 15:00:00（北京时间）',
    };

    for (const fetchedAt of [
      '2026-10-05T06:00:00.000Z', // National Day holiday, 14:00 Shanghai
      '2026-10-07T15:00:00.000Z', // last holiday evening
      '2026-10-08T00:00:00.000Z', // first trading day pre-open
    ]) {
      expect(isHistoryCacheFreshForQuote(
        recordEnding(target, '2026-09-30', fetchedAt),
        holidayQuote,
      ), fetchedAt).toBe(true);
    }
    expect(isHistoryCacheFreshForQuote(
      recordEnding(target, '2026-09-30', '2026-10-08T02:00:00.000Z'), // 10:00 after open
      holidayQuote,
    )).toBe(false);
    expect(isHistoryCacheFreshForQuote(
      recordEnding(target, '2026-09-30', '2026-09-30T08:00:00.000Z'),
      { tradingDate: '2026-10-08', quotedAt: '2026-10-08 10:00:00（北京时间）' },
    )).toBe(true);
    expect(isHistoryCacheFreshForQuote(
      recordEnding(target, '2026-09-30', '2026-10-05T06:00:00.000Z'),
      { tradingDate: '2026-10-08', quotedAt: '2026-10-08 15:00:00（北京时间）' },
    )).toBe(false);

    const { repository } = repositoryFixture();
    const bars = weekdaysEnding('2026-09-30', 70);
    await saveCache(repository, target, 'eastmoney', bars, '2026-10-05T06:00:00.000Z');
    const loadDailyHistory = vi.fn(async () => {
      throw new Error('holiday snapshot cache must be reused without history requests');
    });
    const deps = dependencies(
      target,
      repository,
      loadDailyHistory,
      () => '2026-10-05T06:05:00.000Z',
      quote(target, '2026-09-30', '15:00:00'),
    );
    const snapshot = await runManualEtfScan(new AbortController().signal, () => undefined, deps, emptyFilterConfig());
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(snapshot.rows[0]!.periods.daily.status).toBe('ready');
    expect(snapshot.rows[0]!.periods.daily.lastBarDate).toBe('2026-09-30');
  });

  it('keeps incomplete, identity-mismatched, and overlap-conflicting caches rejected', () => {
    const target = item();
    const fetchedAt = '2026-12-20T05:39:00.000Z';
    const freshQuote = { tradingDate: FRIDAY, quotedAt: `${FRIDAY} 16:14:49（北京时间）` };

    const incomplete = createHistoryCacheRecord({
      identity: identityFor(target, '腾讯行情'),
      fetchedAt,
      bars: weekdaysEnding(FRIDAY, 70),
      historyComplete: false,
      nextPageEnd: '20200101',
    });
    expect(isHistoryCacheFreshForQuote(incomplete, freshQuote)).toBe(false);

    const tencentRecord = recordEnding(target, FRIDAY, fetchedAt);
    const mismatch = validateHistoryCacheRecord(tencentRecord, identityFor(target, 'eastmoney'));
    expect(mismatch.valid).toBe(false);
    if (!mismatch.valid) expect(mismatch.reason).toContain('identity_mismatch:provider');

    const overlap = updateHistoryCacheRecord({
      existing: createHistoryCacheRecord({
        identity: identityFor(target, 'eastmoney'),
        fetchedAt,
        bars: weekdaysEnding(FRIDAY, 70),
      }),
      identity: identityFor(target, 'eastmoney'),
      fetchedAt: '2026-12-21T08:00:00.000Z',
      incoming: [
        { date: FRIDAY, close: 9.9 },
        { date: MONDAY, close: 3.5 },
      ],
    });
    expect(overlap).toEqual({
      status: 'full_refresh_required',
      reason: 'overlap_changed:2026-12-18',
    });
  });

  it('reuses a non-trading-day successful probe on the next scan within the cooldown', async () => {
    const { values, repository } = repositoryFixture();
    const target = item();
    const oldBars = weekdaysEnding(THURSDAY, 70);
    const oldLast = oldBars[oldBars.length - 1]!;
    await saveCache(repository, target, 'eastmoney', oldBars, `${THURSDAY}T08:00:00.000Z`);
    const loadDailyHistory = vi.fn(async () => [oldLast]);
    let now = '2026-12-20T05:39:00.000Z';
    const deps = dependencies(target, repository, loadDailyHistory, () => now);

    await runManualEtfScan(new AbortController().signal, () => undefined, deps, emptyFilterConfig());
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    const stored = [...values.values()].find((value) =>
      (value as HistoryCacheRecord).provider === 'eastmoney',
    ) as HistoryCacheRecord;
    expect(stored.lastSuccessfulProbeAt).toBe(now);
    expect(stored.lastSuccessfulProbeTradingDate).toBe(FRIDAY);

    now = '2026-12-20T05:45:00.000Z';
    await runManualEtfScan(new AbortController().signal, () => undefined, deps, emptyFilterConfig());
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
  });

  it('requires a full history refresh when the provider revises the cached tail', async () => {
    const { values, repository } = repositoryFixture();
    const target = item();
    const oldBars = weekdaysEnding(FRIDAY, 70);
    const oldLast = oldBars[oldBars.length - 1]!;
    const revisedFriday = completeBar(FRIDAY, oldLast.close + 0.5);
    const monday = completeBar(MONDAY, oldLast.close + 0.55);
    const tuesday = completeBar('2026-12-22', oldLast.close + 0.6);
    await saveCache(repository, target, 'eastmoney', oldBars, '2026-12-18T08:00:00.000Z');

    const loadDailyHistory = vi.fn(async (
      _item: ScanUniverseItem,
      _signal: AbortSignal,
      request?: EastmoneyEtfDailyHistoryRequest,
    ) => {
      if (typeof request === 'string') {
        expect(request).toBe(historyIncrementalStartDate(FRIDAY));
        return [revisedFriday, monday, tuesday];
      }
      expect(request).toEqual(expect.objectContaining({ onCheckpoint: expect.any(Function) }));
      return [...oldBars.slice(0, -1), revisedFriday, monday, tuesday];
    });
    const deps = dependencies(
      target,
      repository,
      loadDailyHistory,
      () => '2026-12-22T02:05:00.000Z',
      quote(target, '2026-12-22', '10:05:00'),
    );
    const snapshot = await runManualEtfScan(new AbortController().signal, () => undefined, deps, emptyFilterConfig());

    expect(loadDailyHistory).toHaveBeenCalledTimes(2);
    expect(snapshot.rows[0]!.periods.daily.status).toBe('ready');
    expect(snapshot.rows[0]!.periods.daily.lastBarDate).toBe(MONDAY);
    expect(snapshot.rows[0]!.periods.daily.close).toBe(monday.close);
    const stored = [...values.values()].find((value) =>
      (value as HistoryCacheRecord).provider === 'eastmoney',
    ) as HistoryCacheRecord;
    expect(stored.bars.find((bar) => bar.date === FRIDAY)?.close).toBe(revisedFriday.close);
    expect(stored.lastSuccessfulProbeAt).toBeUndefined();
  });
});
