/**
 * Deterministic, fixture-only benchmark for the manual ETF history cache refresh.
 * Not part of the normal test suite: run with ETF_PERF_BENCH=1.
 *
 * Every bar, quote, cache record and provider response here is synthetic fixture
 * data generated in-process. No network, no real market data, no IndexedDB.
 */
import { describe, expect, it, vi } from 'vitest';
import { performance } from 'node:perf_hooks';
import {
  createHistoryCacheRecord,
  makeHistoryCacheKey,
  validateHistoryCacheRecord,
  type HistoryCacheIdentity,
  type HistoryCacheRecord,
  type HistoryCacheValidation,
  type DailyBar,
} from './history';
import { updateHistoryCacheRecord } from './history-cache-update';
import { isHistoryCacheFreshForQuote, runManualEtfScan, type ManualEtfScanDependencies } from './manual-scan';
import {
  createHistoryCacheRepository,
  historyCacheIdentityKey,
  type HistoryCacheDriver,
  type HistoryCacheRepository,
} from './history-cache-storage';
import { parseEastmoneyScanQuoteBatch, type EastmoneyEtfDailyHistoryRequest, type EastmoneyEtfScanQuote } from './eastmoney-scan-source';
import type { ScanUniverseItem } from './official-scan-universe';
import { defaultFilterConfig } from './presets';
import { buildEtfScanRow } from './scan-engine';
import { aggregateMonthly, aggregateWeekly } from './aggregate';
import { buildPeriodSnapshot } from './snapshot';
import { calculateMacdFromConfirmedSeries, calculateMacdHistoryFromConfirmedSeries, selectConfirmedMacdBars } from '../macd';
import { evaluateEtfProductionStrategies } from './etf-production-strategies';
import { cpus } from 'node:os';
import { fetchNoAdjustTechnicalHistoryFromProvider, hasSufficientTechnicalHistory } from '../market-data';
import type { HistoryDepthRequirements } from '../market-data';

vi.mock('../market-data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../market-data')>();
  return { ...actual, fetchNoAdjustTechnicalHistoryFromProvider: vi.fn() };
});

// Synchronous CPU accounting for cache validation: single-threaded timing is
// accurate even while four scan workers interleave their awaited cache reads.
const validationCpu = vi.hoisted(() => ({ loadMs: 0, saveMs: 0, inSave: 0, loadCalls: 0, saveCalls: 0 }));
vi.mock('./history', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./history')>();
  return {
    ...actual,
    validateHistoryCacheRecord: (value: unknown, expected: unknown) => {
      const start = performance.now();
      try {
        return actual.validateHistoryCacheRecord(value as never, expected as never);
      } finally {
        const elapsed = performance.now() - start;
        if (validationCpu.inSave > 0) {
          validationCpu.saveMs += elapsed;
          validationCpu.saveCalls += 1;
        } else {
          validationCpu.loadMs += elapsed;
          validationCpu.loadCalls += 1;
        }
      }
    },
  };
});

const COUNT = Number(process.env.ETF_PERF_COUNT ?? 1727);
const BAR_COUNT = Number(process.env.ETF_PERF_BARS ?? 2200);
const TRADING_DATE = '2026-12-14';
const PREVIOUS_DATE = '2026-12-11';
const FRESH_FETCHED_AT = '2026-12-14T07:30:00.000Z';
const STALE_FETCHED_AT = '2026-12-11T08:00:00.000Z';
const NOW = '2026-12-14T08:00:00.000Z';
const EASTMONEY_PARSER = 'eastmoney-kline-v2';
const FALLBACK_PARSER: Record<'BaoStock' | '腾讯行情', string> = {
  BaoStock: 'baostock-rust-v2',
  腾讯行情: 'tencent-kline-v2',
};
const REQUIREMENTS: HistoryDepthRequirements = {
  minimumDailyBars: 160,
  minimumWeeklyBars: 160,
  minimumMonthlyBars: 100,
};

function weekdaysEnding(endDate: string, count: number): string[] {
  const cursor = new Date(`${endDate}T00:00:00.000Z`);
  const dates: string[] = [];
  while (dates.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) dates.unshift(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return dates;
}

function makeBar(date: string, index: number, ohlcv: boolean): DailyBar {
  const close = 3 + (index % 500) * 0.001;
  if (!ohlcv) return { date, close };
  const open = close - 0.01;
  const high = close + 0.02;
  const low = close - 0.02;
  const volume = 1000 + index;
  return { date, close, open, high, low, volume, amount: close * volume * 100 };
}

const STALE_DATES = weekdaysEnding(PREVIOUS_DATE, BAR_COUNT);
const FRESH_DATES = weekdaysEnding(TRADING_DATE, BAR_COUNT);
const STALE_OHLCV_BARS: readonly DailyBar[] = STALE_DATES.map((date, i) => makeBar(date, i, true));
const FRESH_OHLCV_BARS: readonly DailyBar[] = FRESH_DATES.map((date, i) => makeBar(date, i, true));
const FRESH_CLOSE_ONLY_BARS: readonly DailyBar[] = FRESH_DATES.map((date, i) => makeBar(date, i, false));

// The stale incremental response must repeat the cached tail bar verbatim.
const STALE_TAIL = STALE_OHLCV_BARS[STALE_OHLCV_BARS.length - 1]!;
const NEXT_DAY_BAR = makeBar(TRADING_DATE, STALE_OHLCV_BARS.length, true);
const INCREMENTAL_BARS: readonly DailyBar[] = [STALE_TAIL, NEXT_DAY_BAR];

function makeUniverse(): ScanUniverseItem[] {
  const items: ScanUniverseItem[] = [];
  for (let i = 0; i < COUNT; i += 1) {
    const exchange: 'SH' | 'SZ' = i < Math.round(COUNT * 0.68) ? 'SH' : 'SZ';
    const code = exchange === 'SH' ? String(510000 + i) : String(159000 + (i - Math.round(COUNT * 0.68)));
    items.push({
      code,
      name: `${code}ETF`,
      exchange,
      assetClass: i % 9 === 0 ? 'bond' : 'stock',
      marketScope: 'unknown',
      listingDate: 'unknown',
      instrumentStatus: 'unknown',
    });
  }
  return items;
}

const UNIVERSE = makeUniverse();

function identityFor(item: ScanUniverseItem, provider = 'eastmoney'): HistoryCacheIdentity {
  const parserVersion = provider === 'eastmoney'
    ? EASTMONEY_PARSER
    : FALLBACK_PARSER[provider as 'BaoStock' | '腾讯行情'];
  return {
    assetType: 'etf',
    code: item.code,
    exchange: item.exchange,
    provider,
    adjustment: 'none',
    timeframe: '1d',
    schemaVersion: 1,
    parserVersion,
  };
}

function quotePayload(): unknown {
  const quoteSeconds = Math.floor(Date.parse(`${TRADING_DATE}T07:00:00.000Z`) / 1000);
  return {
    data: {
      diff: UNIVERSE.map((item) => ({
        f12: item.code,
        f13: item.exchange === 'SH' ? 1 : 0,
        f14: item.name,
        f124: quoteSeconds,
      })),
    },
  };
}

const QUOTE_PAYLOAD = quotePayload();
const QUOTE_CHUNKS = Array.from(
  { length: Math.ceil(UNIVERSE.length / 50) },
  (_, index) => UNIVERSE.slice(index * 50, (index + 1) * 50),
);

type Scenario = 'same_day_complete' | 'multi_provider_warm' | 'missing_latest_day' | 'partial_cache' | 'mixed_fallback_cache' | 'cold_start' | 'provider_failure_fallback';
type CachePlan = 'fresh' | 'stale' | 'incomplete' | 'none';
type CacheProvider = 'eastmoney' | 'BaoStock' | '腾讯行情';

function planFor(scenario: Scenario, index: number): CachePlan {
  switch (scenario) {
    case 'same_day_complete':
      return 'fresh';
    case 'multi_provider_warm':
      return 'fresh';
    case 'missing_latest_day':
      return 'stale';
    case 'partial_cache': {
      if (index < Math.round(COUNT * 0.5)) return 'fresh';
      if (index < Math.round(COUNT * 0.8)) return 'stale';
      return 'none';
    }
    case 'mixed_fallback_cache':
      return index < Math.round(COUNT * 0.5) ? 'fresh' : 'stale';
    case 'cold_start':
      return 'none';
    case 'provider_failure_fallback':
      return 'stale';
  }
}

function seedRecord(
  item: ScanUniverseItem,
  plan: CachePlan,
  provider: CacheProvider = 'eastmoney',
): HistoryCacheRecord | undefined {
  if (plan === 'none') return undefined;
  const identity = identityFor(item, provider);
  // Synthetic records share one immutable fixture bars array to keep memory bounded;
  // validation still copies every bar exactly as it does for distinct production rows.
  const bars = provider === '腾讯行情'
    ? FRESH_CLOSE_ONLY_BARS
    : plan === 'fresh' ? FRESH_OHLCV_BARS : STALE_OHLCV_BARS;
  const lastBarDate = bars[bars.length - 1]!.date;
  return {
    ...identity,
    cacheKey: makeHistoryCacheKey({
      assetType: 'etf',
      code: item.code,
      exchange: item.exchange,
      historySource: identity.provider,
      adjustment: identity.adjustment,
      timeframe: identity.timeframe,
      schemaVersion: identity.schemaVersion,
      parserVersion: identity.parserVersion,
      lastBarDate,
    }),
    fetchedAt: plan === 'fresh' ? FRESH_FETCHED_AT : STALE_FETCHED_AT,
    barCount: bars.length,
    firstBarDate: bars[0]!.date,
    lastBarDate,
    bars: bars as DailyBar[],
    historyComplete: true,
  };
}

interface MetricSink {
  loadUniverseMs: number;
  manifestMs: number;
  loadQuotesMs: number;
  historyAwaitMs: number;
  saveMs: number;
  providerAwaitMs: number;
  itemCacheMs: number;
  loadMs: number;
  saveCalls: number;
  loadCalls: number;
  loadManifestCalls: number;
  loadManyCalls: number;
  loadManyIdentities: number;
  loadManyMaxBatch: number;
  eastmoneyIncrementalCalls: number;
  eastmoneyFullCalls: number;
  eastmoneyHistoryHttpRequests: number;
  eastmoneyQuoteHttpBatches: number;
  providerCalls: Record<string, number>;
  providerHttpRequests: Record<string, number>;
  cacheRecords: number;
  cacheBars: number;
  cacheRecordsByProvider: Record<string, number>;
  driverGets: number;
  driverGetMs: number;
  driverScan: number;
  driverScanMs: number;
  driverGetMany: number;
  driverGetManyMs: number;
  driverPuts: number;
  progressEvents: number;
  cacheHits: number;
  cacheMisses: number;
  cacheErrors: number;
  failed: number;
  rows: number;
  readyRows: number;
}

function createSink(): MetricSink {
  return {
    loadUniverseMs: 0, manifestMs: 0, loadQuotesMs: 0, historyAwaitMs: 0, saveMs: 0,
    providerAwaitMs: 0, itemCacheMs: 0, loadMs: 0, saveCalls: 0, loadCalls: 0,
    loadManifestCalls: 0, loadManyCalls: 0, loadManyIdentities: 0, loadManyMaxBatch: 0,
    eastmoneyIncrementalCalls: 0, eastmoneyFullCalls: 0, eastmoneyHistoryHttpRequests: 0,
    eastmoneyQuoteHttpBatches: 0, providerCalls: {}, providerHttpRequests: {},
    cacheRecords: 0, cacheBars: 0, cacheRecordsByProvider: {},
    driverGets: 0, driverGetMs: 0, driverScan: 0, driverScanMs: 0, driverGetMany: 0, driverGetManyMs: 0,
    driverPuts: 0, progressEvents: 0, cacheHits: 0, cacheMisses: 0, cacheErrors: 0, failed: 0, rows: 0, readyRows: 0,
  };
}

interface ScenarioResult {
  scenario: Scenario;
  totalMs: number;
  stages: {
    universeMs: number;
    manifestMs: number;
    quotesMs: number;
    historyAwaitMs: number;
    providerAwaitMs: number;
    cacheSaveMs: number;
    cacheReadMs: number;
    validationMs: number;
    validationCalls: number;
    saveValidationMs: number;
    saveValidationCalls: number;
    itemCacheWallMs: number;
    unattributedMs: number;
  };
  requests: {
    eastmoneyQuoteBatches: number;
    eastmoneyHistoryIncremental: number;
    eastmoneyHistoryFullCalls: number;
    eastmoneyHistoryHttpRequests: number;
    providerCalls: Record<string, number>;
    providerHttpRequests: Record<string, number>;
    totalHistoryHttpRequests: number;
  };
  io: {
    driverGets: number;
    driverScan: number;
    driverGetMany: number;
    driverPuts: number;
    loadManyCalls: number;
    loadManyIdentities: number;
    loadManyMaxBatch: number;
    cacheRecordsSeeded: number;
    cacheBarsSeeded: number;
    cacheRecordsByProvider: Record<string, number>;
  };
  memory: {
    peakRssBytes: number;
    peakHeapUsedBytes: number;
    heapAfterScanBytes: number;
    retainedCacheObjects: number;
    gcRan: boolean;
  };
  progress: { cacheHits: number; cacheMisses: number; cacheErrors: number; failed: number; rows: number; readyRows: number };
}

async function runScenario(scenario: Scenario): Promise<ScenarioResult> {
  const sink = createSink();
  const values = new Map<string, unknown>();
  const trackedValidations: WeakRef<object>[] = [];
  const trackValidation = (validation: HistoryCacheValidation) => {
    trackedValidations.push(new WeakRef(validation as object));
    if (validation.valid) trackedValidations.push(new WeakRef(validation.record as object));
  };
  for (const [index, item] of UNIVERSE.entries()) {
    const plan = planFor(scenario, index);
    const providers: readonly CacheProvider[] = scenario === 'multi_provider_warm'
      || scenario === 'mixed_fallback_cache'
      ? ['eastmoney', 'BaoStock', '腾讯行情']
      : ['eastmoney'];
    for (const provider of providers) {
      const record = seedRecord(item, plan, provider);
      if (!record) continue;
      values.set(historyCacheIdentityKey(identityFor(item, provider)), record);
      sink.cacheRecords += 1;
      sink.cacheBars += record.barCount;
      sink.cacheRecordsByProvider[provider] = (sink.cacheRecordsByProvider[provider] ?? 0) + 1;
    }
  }

  const driver: HistoryCacheDriver = {
    async get(key) {
      sink.driverGets += 1;
      const start = performance.now();
      try {
        return values.get(key);
      } finally {
        sink.driverGetMs += performance.now() - start;
      }
    },
    async put(key, value) {
      sink.driverPuts += 1;
      values.set(key, value);
    },
    async scan(onEntry) {
      sink.driverScan += 1;
      const start = performance.now();
      try {
        for (const [key, value] of values.entries()) onEntry(key, value);
      } finally {
        sink.driverScanMs += performance.now() - start;
      }
    },
    async getMany(keys) {
      sink.driverGetMany += 1;
      const start = performance.now();
      try {
        const found = new Map<string, unknown>();
        for (const key of keys) if (values.has(key)) found.set(key, values.get(key));
        return found;
      } finally {
        sink.driverGetManyMs += performance.now() - start;
      }
    },
  };
  const repository = createHistoryCacheRepository(driver);
  const timedRepository: HistoryCacheRepository = {
    async load(identity: HistoryCacheIdentity) {
      sink.loadCalls += 1;
      const start = performance.now();
      try {
        const validation = await repository.load(identity);
        trackValidation(validation);
        return validation;
      } finally {
        sink.loadMs += performance.now() - start;
      }
    },
    async save(record: HistoryCacheRecord) {
      sink.saveCalls += 1;
      const start = performance.now();
      // repository.save validates synchronously before its first await; attribute that
      // synchronous validation to the save bucket instead of load validation.
      validationCpu.inSave += 1;
      let pending: Promise<void>;
      try {
        pending = repository.save(record);
      } finally {
        validationCpu.inSave -= 1;
      }
      try {
        await pending!;
      } finally {
        sink.saveMs += performance.now() - start;
      }
    },
    async loadManifest() {
      sink.loadManifestCalls += 1;
      const start = performance.now();
      try {
        return await repository.loadManifest!();
      } finally {
        sink.manifestMs += performance.now() - start;
      }
    },
    async loadMany(identities: readonly HistoryCacheIdentity[]) {
      sink.loadManyCalls += 1;
      sink.loadManyIdentities += identities.length;
      if (identities.length > sink.loadManyMaxBatch) sink.loadManyMaxBatch = identities.length;
      const start = performance.now();
      try {
        const loaded = await repository.loadMany!(identities);
        if (loaded) for (const validation of loaded.values()) trackValidation(validation);
        return loaded;
      } finally {
        sink.itemCacheMs += performance.now() - start;
      }
    },
  };

  const eastmoneyFailure = scenario === 'provider_failure_fallback';
  const loadDailyHistory = vi.fn(async (
    _item: ScanUniverseItem,
    _signal: AbortSignal,
    request?: EastmoneyEtfDailyHistoryRequest,
  ): Promise<DailyBar[]> => {
    const start = performance.now();
    let checkpointMs = 0;
    try {
      if (typeof request === 'string') {
        sink.eastmoneyIncrementalCalls += 1;
        sink.eastmoneyHistoryHttpRequests += 1;
        if (eastmoneyFailure) {
          throw new Error('请求失败：EASTMONEY_TLS_BACKEND_UNAVAILABLE: 东方财富 TLS 后端不可用');
        }
        return INCREMENTAL_BARS.map((bar) => ({ ...bar }));
      }
      sink.eastmoneyFullCalls += 1;
      if (eastmoneyFailure) {
        throw new Error('请求失败：EASTMONEY_TLS_BACKEND_UNAVAILABLE: 东方财富 TLS 后端不可用');
      }
      const options = request;
      const resume = options?.resume;
      const rawOnCheckpoint = options?.onCheckpoint;
      const onCheckpoint = rawOnCheckpoint
        ? async (checkpoint: Parameters<NonNullable<typeof rawOnCheckpoint>>[0]) => {
            const checkpointStart = performance.now();
            try {
              await rawOnCheckpoint(checkpoint);
            } finally {
              checkpointMs += performance.now() - checkpointStart;
            }
          }
        : undefined;
      // Simulate the real 1000-bar Eastmoney pagination and checkpoint callbacks.
      const all = FRESH_OHLCV_BARS;
      const existing = new Map((resume?.bars ?? []).map((bar) => [bar.date, { ...bar }]));
      let pageEnd = resume?.nextPageEnd ?? '20500101';
      const remaining = all.filter((bar) => bar.date.replace(/-/g, '') < pageEnd);
      const previousCalendarDay = (date: string): string => {
        const value = new Date(`${date}T00:00:00.000Z`);
        value.setUTCDate(value.getUTCDate() - 1);
        return value.toISOString().slice(0, 10).replace(/-/g, '');
      };
      for (let offset = remaining.length; offset >= 0; ) {
        if (offset === 0) {
          // One final empty page confirms completion, matching fetchEastmoneyEtfDailyHistory.
          sink.eastmoneyHistoryHttpRequests += 1;
          await onCheckpoint?.({
            bars: [...existing.values()].sort((a, b) => a.date.localeCompare(b.date)),
            historyComplete: true,
          });
          break;
        }
        const pageSize = Math.min(1000, offset);
        const pageSlice = remaining.slice(offset - pageSize, offset);
        sink.eastmoneyHistoryHttpRequests += 1;
        for (const bar of pageSlice) existing.set(bar.date, { ...bar });
        offset -= pageSize;
        const sorted = [...existing.values()].sort((a, b) => a.date.localeCompare(b.date));
        const nextPageEnd = previousCalendarDay(pageSlice[0]!.date);
        await onCheckpoint?.({ bars: sorted, historyComplete: false, nextPageEnd });
      }
      return [...existing.values()].sort((a, b) => a.date.localeCompare(b.date));
    } finally {
      sink.historyAwaitMs += Math.max(0, performance.now() - start - checkpointMs);
    }
  });

  vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(async (_request, _quote, provider) => {
    const start = performance.now();
    try {
      sink.providerCalls[provider] = (sink.providerCalls[provider] ?? 0) + 1;
      sink.providerHttpRequests[provider] = (sink.providerHttpRequests[provider] ?? 0) + 1;
      if (eastmoneyFailure && provider === '腾讯行情') {
        throw new Error('腾讯行情 HTTP 503');
      }
      const bars = FRESH_CLOSE_ONLY_BARS;
      return {
        validity: 'VALID',
        series: {
          interval: 'daily',
          asOfDate: TRADING_DATE,
          bars: bars.map((bar) => ({ date: bar.date, close: bar.close })),
          excludedInProgressBar: false,
          source: provider,
        },
      } as never;
    } finally {
      sink.providerAwaitMs += performance.now() - start;
    }
  });

  const dependencies: ManualEtfScanDependencies = {
    loadUniverse: async () => {
      const start = performance.now();
      try {
        return { rows: UNIVERSE };
      } finally {
        sink.loadUniverseMs += performance.now() - start;
      }
    },
    loadInput: async () => { throw new Error('benchmark must not use the legacy loadInput path'); },
    loadQuotes: async () => {
      const start = performance.now();
      try {
        const quotes = new Map<string, EastmoneyEtfScanQuote>();
        for (const chunk of QUOTE_CHUNKS) {
          sink.eastmoneyQuoteHttpBatches += 1;
          for (const [key, quote] of parseEastmoneyScanQuoteBatch(QUOTE_PAYLOAD, chunk)) quotes.set(key, quote);
        }
        return quotes;
      } finally {
        sink.loadQuotesMs += performance.now() - start;
      }
    },
    loadQuote: async () => { throw new Error('batch quotes should be used'); },
    loadDailyHistory,
    getHistoryCacheRepository: () => timedRepository,
    now: () => NOW,
  };

  const progress = vi.fn((event: { cacheHits: number; cacheMisses: number; cacheErrors: number; failed: number }) => {
    sink.progressEvents += 1;
    sink.cacheHits = event.cacheHits;
    sink.cacheMisses = event.cacheMisses;
    sink.cacheErrors = event.cacheErrors;
    sink.failed = event.failed;
  });
  let peakRssBytes = 0;
  let peakHeapUsedBytes = 0;
  const sampleMemory = () => {
    const usage = process.memoryUsage();
    if (usage.rss > peakRssBytes) peakRssBytes = usage.rss;
    if (usage.heapUsed > peakHeapUsedBytes) peakHeapUsedBytes = usage.heapUsed;
  };
  sampleMemory();
  const sampler = setInterval(sampleMemory, 25);
  validationCpu.loadMs = 0;
  validationCpu.saveMs = 0;
  validationCpu.loadCalls = 0;
  validationCpu.saveCalls = 0;
  const totalStart = performance.now();
  let snapshot: Awaited<ReturnType<typeof runManualEtfScan>>;
  try {
    snapshot = await runManualEtfScan(
      new AbortController().signal,
      progress,
      dependencies,
      defaultFilterConfig(),
    );
  } finally {
    clearInterval(sampler);
    sampleMemory();
  }
  const totalMs = performance.now() - totalStart;
  // Let fire-and-forget checkpoint/save continuations settle before reading sink totals.
  await new Promise((resolve) => setTimeout(resolve, 0));
  sampleMemory();

  sink.rows = snapshot.rows.length;
  sink.failed = snapshot.rows.filter((row) => row.issues.length > 0).length;
  sink.readyRows = snapshot.rows.filter((row) => row.periods.daily.status === 'ready').length;

  // Drop the simulated store and force GC (when --expose-gc is set) to count the
  // validated cache objects the repository still holds after the scan returns.
  values.clear();
  const gc = (globalThis as { gc?: () => void }).gc;
  const gcRan = typeof gc === 'function';
  if (gc) {
    gc();
    gc();
  }
  const retainedCacheObjects = trackedValidations.filter((ref) => ref.deref() !== undefined).length;
  const heapAfterScanBytes = process.memoryUsage().heapUsed;

  const providerHttpRequests: Record<string, number> = {};
  for (const [provider, calls] of Object.entries(sink.providerCalls)) {
    providerHttpRequests[provider] = calls;
  }
  const totalHistoryHttpRequests = sink.eastmoneyHistoryHttpRequests
    + Object.values(sink.providerHttpRequests).reduce((sum, value) => sum + value, 0);

  const validationMs = validationCpu.loadMs;
  const saveValidationMs = validationCpu.saveMs;
  const cacheReadMs = sink.driverGetManyMs + sink.driverGetMs;
  const stagesKnown = sink.loadUniverseMs + sink.manifestMs + sink.loadQuotesMs
    + sink.historyAwaitMs + sink.providerAwaitMs + sink.saveMs + cacheReadMs + validationMs;
  return {
    scenario,
    totalMs,
    stages: {
      universeMs: sink.loadUniverseMs,
      manifestMs: sink.manifestMs,
      quotesMs: sink.loadQuotesMs,
      historyAwaitMs: sink.historyAwaitMs,
      providerAwaitMs: sink.providerAwaitMs,
      cacheSaveMs: sink.saveMs,
      cacheReadMs,
      validationMs,
      validationCalls: validationCpu.loadCalls,
      saveValidationMs,
      saveValidationCalls: validationCpu.saveCalls,
      itemCacheWallMs: sink.itemCacheMs,
      unattributedMs: totalMs - stagesKnown,
    },
    requests: {
      eastmoneyQuoteBatches: sink.eastmoneyQuoteHttpBatches,
      eastmoneyHistoryIncremental: sink.eastmoneyIncrementalCalls,
      eastmoneyHistoryFullCalls: sink.eastmoneyFullCalls,
      eastmoneyHistoryHttpRequests: sink.eastmoneyHistoryHttpRequests,
      providerCalls: sink.providerCalls,
      providerHttpRequests: sink.providerHttpRequests,
      totalHistoryHttpRequests,
    },
    io: {
      driverGets: sink.driverGets,
      driverScan: sink.driverScan,
      driverGetMany: sink.driverGetMany,
      driverPuts: sink.driverPuts,
      loadManyCalls: sink.loadManyCalls,
      loadManyIdentities: sink.loadManyIdentities,
      loadManyMaxBatch: sink.loadManyMaxBatch,
      cacheRecordsSeeded: sink.cacheRecords,
      cacheBarsSeeded: sink.cacheBars,
      cacheRecordsByProvider: sink.cacheRecordsByProvider,
    },
    memory: {
      peakRssBytes,
      peakHeapUsedBytes,
      heapAfterScanBytes,
      retainedCacheObjects,
      gcRan,
    },
    progress: {
      cacheHits: sink.cacheHits,
      cacheMisses: sink.cacheMisses,
      cacheErrors: sink.cacheErrors,
      failed: sink.failed,
      rows: sink.rows,
      readyRows: sink.readyRows,
    },
  };
}

function measure(name: string, iterations: number, fn: () => void): { name: string; iterations: number; totalMs: number; perOpMs: number } {
  fn();
  const start = performance.now();
  for (let i = 0; i < iterations; i += 1) fn();
  const totalMs = performance.now() - start;
  return { name, iterations, totalMs: Number(totalMs.toFixed(3)), perOpMs: Number((totalMs / iterations).toFixed(4)) };
}

describe.skipIf(!process.env.ETF_PERF_BENCH)('ETF history cache refresh benchmark (synthetic fixtures)', () => {
  it('measures five cache states and component costs', async () => {
    const env = {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpu: cpus()[0]?.model ?? 'unknown',
      etfs: COUNT,
      barsPerEtf: BAR_COUNT,
      tradingDate: TRADING_DATE,
      requirements: REQUIREMENTS,
      fixtures: 'synthetic in-process; no network, no real market data',
    };
    console.log('PERF_ENV ' + JSON.stringify(env));

    const allScenarios: Scenario[] = [
      'same_day_complete',
      'multi_provider_warm',
      'missing_latest_day',
      'partial_cache',
      'mixed_fallback_cache',
      'cold_start',
      'provider_failure_fallback',
    ];
    const requested = process.env.ETF_PERF_SCENARIOS?.split(',').filter(Boolean);
    const scenarios = requested?.length
      ? allScenarios.filter((scenario) => requested.includes(scenario))
      : allScenarios;
    const results: ScenarioResult[] = [];
    for (const scenario of scenarios) {
      const result = await runScenario(scenario);
      results.push(result);
      console.log('PERF_SCENARIO ' + JSON.stringify(result));
    }

    if (!process.env.ETF_PERF_SKIP_MICRO) {
    const freshRecord = createHistoryCacheRecord({
      identity: identityFor(UNIVERSE[0]!),
      fetchedAt: FRESH_FETCHED_AT,
      bars: FRESH_OHLCV_BARS,
    });
    const staleRecord = createHistoryCacheRecord({
      identity: identityFor(UNIVERSE[0]!),
      fetchedAt: STALE_FETCHED_AT,
      bars: STALE_OHLCV_BARS,
    });
    const quote = {
      code: UNIVERSE[0]!.code,
      name: UNIVERSE[0]!.name,
      tradingDate: TRADING_DATE,
      quotedAt: `${TRADING_DATE} 15:00:00`,
      source: '东方财富' as const,
    };
    const micro = [
      measure('validateHistoryCacheRecord(2200 OHLCV bars)', 200, () => {
        const result = validateHistoryCacheRecord(staleRecord, identityFor(UNIVERSE[0]!));
        if (!result.valid) throw new Error(result.reason);
      }),
      measure('createHistoryCacheRecord(2200 OHLCV bars)', 200, () => {
        createHistoryCacheRecord({ identity: identityFor(UNIVERSE[0]!), fetchedAt: STALE_FETCHED_AT, bars: STALE_OHLCV_BARS });
      }),
      measure('updateHistoryCacheRecord(existing 2200 + 2 incremental)', 200, () => {
        const update = updateHistoryCacheRecord({
          existing: staleRecord,
          identity: identityFor(UNIVERSE[0]!),
          fetchedAt: NOW,
          incoming: INCREMENTAL_BARS,
        });
        if (update.status !== 'updated') throw new Error(update.reason);
      }),
      measure('hasSufficientTechnicalHistory(2200 bars)', 2000, () => {
        if (!hasSufficientTechnicalHistory(FRESH_OHLCV_BARS, quote, REQUIREMENTS)) throw new Error('unexpected insufficient');
      }),
      measure('isHistoryCacheFreshForQuote(record)', 2000, () => {
        if (!isHistoryCacheFreshForQuote(freshRecord, quote)) throw new Error('unexpected stale');
        if (isHistoryCacheFreshForQuote(staleRecord, quote)) throw new Error('unexpected fresh');
      }),
      measure('parseEastmoneyScanQuoteBatch(50 rows)', 500, () => {
        parseEastmoneyScanQuoteBatch(QUOTE_PAYLOAD, QUOTE_CHUNKS[0]!);
      }),
      measure('buildEtfScanRow(2200 OHLCV bars)', 100, () => {
        buildEtfScanRow({
          code: UNIVERSE[0]!.code,
          name: UNIVERSE[0]!.name,
          exchange: UNIVERSE[0]!.exchange,
          assetClass: UNIVERSE[0]!.assetClass,
          marketScope: UNIVERSE[0]!.marketScope,
          instrumentStatus: UNIVERSE[0]!.instrumentStatus,
          daily: FRESH_OHLCV_BARS,
          historySource: '东方财富',
          quoteSource: '东方财富',
          quoteTime: `${TRADING_DATE} 15:00:00（北京时间）`,
          tradingDate: TRADING_DATE,
        }, TRADING_DATE);
      }),
      measure('aggregateWeekly(2200 bars)', 100, () => { aggregateWeekly(FRESH_OHLCV_BARS); }),
      measure('aggregateMonthly(2200 bars)', 100, () => { aggregateMonthly(FRESH_OHLCV_BARS); }),
      measure('evaluateEtfProductionStrategies(2200 daily)', 200, () => {
        evaluateEtfProductionStrategies({
          daily: FRESH_OHLCV_BARS,
          instrumentStatus: UNIVERSE[0]!.instrumentStatus,
          asOfDate: TRADING_DATE,
          stale: false,
        });
      }),
      measure('buildPeriodSnapshot(daily, 2200)', 200, () => {
        buildPeriodSnapshot('daily', FRESH_OHLCV_BARS, { tradingDate: TRADING_DATE, quotedAt: `${TRADING_DATE} 15:00:00` });
      }),
      measure('selectConfirmedMacdBars(daily, 2200)', 500, () => {
        selectConfirmedMacdBars(FRESH_OHLCV_BARS, 'daily', { tradingDate: TRADING_DATE, quotedAt: `${TRADING_DATE} 15:00:00` });
      }),
      measure('calculateMacdFromConfirmedSeries(2200)', 500, () => {
        calculateMacdFromConfirmedSeries({
          interval: 'daily', asOfDate: TRADING_DATE, bars: FRESH_OHLCV_BARS, excludedInProgressBar: false,
        });
      }),
      measure('calculateMacdHistoryFromConfirmedSeries(2200)', 500, () => {
        calculateMacdHistoryFromConfirmedSeries({
          interval: 'daily', asOfDate: TRADING_DATE, bars: FRESH_OHLCV_BARS, excludedInProgressBar: false,
        });
      }),
    ];
    for (const entry of micro) console.log('PERF_MICRO ' + JSON.stringify(entry));
    }

    expect(results.length).toBeGreaterThan(0);
    for (const result of results) {
      expect(result.progress.rows).toBe(COUNT);
      expect(result.progress.failed).toBe(0);
      expect(result.progress.readyRows).toBe(COUNT);
    }
    if (results.some((result) => result.scenario === 'same_day_complete' || result.scenario === 'multi_provider_warm')) {
      for (const result of results.filter((entry) =>
        entry.scenario === 'same_day_complete' || entry.scenario === 'multi_provider_warm')) {
        expect(result.requests.totalHistoryHttpRequests).toBe(0);
      }
    }
  }, 600_000);
});
