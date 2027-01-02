import { fetchOfficialEtfScanUniverse, type ScanUniverseItem } from './official-scan-universe';
import {
  eastmoneyEtfScanQuoteKey,
  fetchEastmoneyEtfDailyHistory,
  fetchEastmoneyEtfScanQuote,
  fetchEastmoneyEtfScanQuotes,
  type EastmoneyEtfScanQuote,
  type EastmoneyEtfDailyHistoryCheckpoint,
  type EastmoneyEtfDailyHistoryRequest,
} from './eastmoney-scan-source';
import { mapLimit, type BatchResult } from './batch';
import { buildEtfRpsScanHistory, buildEtfScanRow, buildEtfScanSnapshotFromRows, type ScanInputRow } from './scan-engine';
import {
  createHistoryCacheRecord,
  hasCompleteOhlcv,
  type DailyBar,
  type HistoryCacheIdentity,
  type HistoryCacheRecord,
  type HistoryCacheValidation,
  withSuccessfulHistoryProbe,
  historyIncrementalStartDate,
} from './history';
import { updateHistoryCacheRecord } from './history-cache-update';
import {
  ETF_RPS_POOL_CONFIG,
  applyEtfRpsScanResults,
  hasCompleteEtfProductionStrategyWindow,
  hasRequiredEtfProductionStrategyHistory,
  type EtfRpsScanHistory,
} from './etf-production-strategies';
import {
  createIndexedDbHistoryCacheDriver,
  historyCacheIdentityKey,
  type HistoryCacheManifest,
  type HistoryCacheRepository,
} from './history-cache-storage';
import {
  createPreloadableHistoryCacheRepository,
  type PreloadableHistoryCacheRepository,
} from './manual-scan-cache-preload';
import { RPS_STRATEGY_ID } from './types';
import type { EtfScanRow, EtfScanSnapshot, FilterConfig, PeriodKey } from './types';
import {
  COLD_HISTORY_PROVIDERS,
  assignColdHistoryCohorts,
  rankFallbackProviders,
  type ColdHistoryItem,
  type ColdHistoryProvider,
  type ProviderCoverage,
} from './provider-cohorts';
import {
  fetchLatestFallbackQuote,
  fetchTencentQuoteBatch,
  marketQuoteRequestKey,
  fetchNoAdjustTechnicalHistoryFromProvider,
  hasSufficientTechnicalHistory,
  noAdjustHistoryProviderOrder,
  type HistoryDepthRequirements,
  type HistoryQuoteContext,
  type NoAdjustHistoryProvider,
} from '../market-data';
import { formatIsoDateDay, parseIsoDateDay } from '../iso-date';
import { calendarForExchange, isTradingDay } from './trading-calendar';

const CACHE_IDENTITY_SCHEMA_VERSION = 1;
// v2 retains Eastmoney OHLCV and isolates close-only v1 caches from the OHLCV path.
const EASTMONEY_CACHE_PARSER_VERSION = 'eastmoney-kline-v2';
const EASTMONEY_CACHE_PROVIDER = 'eastmoney';
const MAX_CACHED_DAILY_BARS = 2500;
/**
 * Debounce repeated post-close probes for the same ETF/provider/session.
 * The 15-minute window covers the measured 669.861-second full-pool pass,
 * while allowing a later manual refresh to discover delayed source publication.
 */
const WARM_HISTORY_INCREMENTAL_CHECK_COOLDOWN_MS = 15 * 60 * 1000;

export interface ManualEtfProviderDiagnostic {
  firstRoundAssigned: number;
  firstRoundValid: number;
  firstRoundSufficient: number;
  attempts: number;
  nonEmptyResponses: number;
  emptyResponses: number;
  timeoutErrors: number;
  transportErrors: number;
  invalidResponses: number;
  otherErrors: number;
  overlapRejected: number;
  probePersisted: number;
  checkpointWriteFailures: number;
  cooldownHits: number;
}
export type ManualEtfProviderDiagnostics = Record<ColdHistoryProvider, ManualEtfProviderDiagnostic>;
export interface ManualEtfScanProgress {
  completed: number;
  total: number;
  failed: number;
  cacheHits: number;
  cacheMisses: number;
  cacheErrors: number;
  providerDiagnostics?: ManualEtfProviderDiagnostics;
}
type ManualEtfScanCounters = {
  cacheHits: number;
  cacheMisses: number;
  cacheErrors: number;
  providerDiagnostics?: ManualEtfProviderDiagnostics;
};

/** Opt-in, reproducible stage timings for a manual scan. Collected only when `onPerformance` is supplied. */
export interface ManualEtfScanPerformance {
  totalMs: number;
  universeMs: number;
  manifestMs: number;
  planMs: number;
  primaryPrefetchMs: number;
  /** Time spent in the lazy on-demand fallback cache batch reads (warm paths). */
  fallbackPrefetchMs: number;
  itemsMs: number;
  phase2Ms: number;
  finalizeMs: number;
  progress: {
    /** Every progress() call requested by the scan state machine. */
    requested: number;
    /** Progress callbacks delivered to onProgress after coalescing. */
    emitted: number;
    /** Requests intentionally skipped between throttled callbacks. */
    coalesced: number;
    /** Time spent inside onProgress callbacks. */
    onProgressMs: number;
  };
  cache: {
    loadManifestCalls: number;
    loadManifestMs: number;
    loadManyCalls: number;
    loadManyMs: number;
    loadCalls: number;
    loadMs: number;
    saveCalls: number;
    saveMs: number;
  };
}

type ScanPerformanceState = {
  universeMs: number; manifestMs: number; planMs: number;
  primaryPrefetchMs: number; fallbackPrefetchMs: number; itemsMs: number; phase2Ms: number; finalizeMs: number;
  progressRequested: number; progressEmitted: number; progressOnProgressMs: number;
  loadManifestCalls: number; loadManifestMs: number;
  loadManyCalls: number; loadManyMs: number;
  loadCalls: number; loadMs: number;
  saveCalls: number; saveMs: number;
};

function createScanPerformanceState(): ScanPerformanceState {
  return {
    universeMs: 0, manifestMs: 0, planMs: 0,
    primaryPrefetchMs: 0, fallbackPrefetchMs: 0, itemsMs: 0, phase2Ms: 0, finalizeMs: 0,
    progressRequested: 0, progressEmitted: 0, progressOnProgressMs: 0,
    loadManifestCalls: 0, loadManifestMs: 0,
    loadManyCalls: 0, loadManyMs: 0,
    loadCalls: 0, loadMs: 0,
    saveCalls: 0, saveMs: 0,
  };
}

function finishScanPerformance(state: ScanPerformanceState, startedAt: number): ManualEtfScanPerformance {
  return {
    totalMs: monotonicNow() - startedAt,
    universeMs: state.universeMs,
    manifestMs: state.manifestMs,
    planMs: state.planMs,
    primaryPrefetchMs: state.primaryPrefetchMs,
    fallbackPrefetchMs: state.fallbackPrefetchMs,
    itemsMs: state.itemsMs,
    phase2Ms: state.phase2Ms,
    finalizeMs: state.finalizeMs,
    progress: {
      requested: state.progressRequested,
      emitted: state.progressEmitted,
      coalesced: state.progressRequested - state.progressEmitted,
      onProgressMs: state.progressOnProgressMs,
    },
    cache: {
      loadManifestCalls: state.loadManifestCalls,
      loadManifestMs: state.loadManifestMs,
      loadManyCalls: state.loadManyCalls,
      loadManyMs: state.loadManyMs,
      loadCalls: state.loadCalls,
      loadMs: state.loadMs,
      saveCalls: state.saveCalls,
      saveMs: state.saveMs,
    },
  };
}

function monotonicNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * Progress callbacks drive a React state update in the scan page. After a full-pool
 * scan the previous 1,740-row result table (~77k DOM nodes) stays mounted while the
 * next scan runs, so every progress callback repaints that whole document. A Chrome
 * trace of the Batch29 warm scan showed 470 progress-driven frames at ~50 ms paint
 * each (~26 s of main-thread time), which delayed IndexedDB transaction completions
 * and made the warm scan slower than the first scan. Coalescing keeps the first
 * completion and the final total exact while bounding the callback rate.
 */
const PROGRESS_MIN_INTERVAL_MS = 250;

type ManualEtfQuoteBatchObserver = (
  quotes: ReadonlyMap<string, EastmoneyEtfScanQuote>,
  complete?: boolean,
) => void;

export interface ManualEtfScanDependencies {
  loadUniverse: (signal: AbortSignal) => Promise<{ rows: ScanUniverseItem[] }>;
  loadInput: (item: ScanUniverseItem, signal: AbortSignal, requirements?: HistoryDepthRequirements, providerHealth?: ProviderHealthState) => Promise<ScanInputRow>;
  loadQuote?: (item: ScanUniverseItem, signal: AbortSignal) => Promise<EastmoneyEtfScanQuote>;
  loadQuotes?: (items: readonly ScanUniverseItem[], signal: AbortSignal, onBatch?: ManualEtfQuoteBatchObserver) => Promise<ReadonlyMap<string, EastmoneyEtfScanQuote>>;
  loadDailyHistory?: (item: ScanUniverseItem, signal: AbortSignal, request?: EastmoneyEtfDailyHistoryRequest) => Promise<DailyBar[]>;
  getHistoryCacheRepository?: () => HistoryCacheRepository;
  now?: () => string;
  /** Optional opt-in timing sink; when omitted no performance statistics are collected. */
  onPerformance?: (performance: ManualEtfScanPerformance) => void;
}

type CachePlanEntry = { historyComplete: boolean };

function planColdHistoryCohortsWith(
  items: readonly ScanUniverseItem[],
  lookup: (key: string) => CachePlanEntry | undefined,
): ReadonlyMap<string, ColdHistoryProvider> {
  const coldItems: ColdHistoryItem[] = [];
  for (const item of items) {
    const eastmoneyKey = historyCacheIdentityKey(cacheIdentity(item));
    const eastmoney = lookup(eastmoneyKey);
    const eastmoneyComplete = eastmoney?.historyComplete === true;
    const fallbackComplete = !eastmoneyComplete && FALLBACK_HISTORY_PROVIDERS.some((provider) => {
      const key = historyCacheIdentityKey(
        cacheIdentity(item, provider, FALLBACK_PARSER_VERSION[provider]),
      );
      return lookup(key)?.historyComplete === true;
    });
    if (eastmoneyComplete || fallbackComplete) continue;
    coldItems.push({
      key: `${item.exchange}:${item.code}`,
      exchange: item.exchange,
      assetClass: item.assetClass,
      ...(eastmoney?.historyComplete === false ? { preferredProvider: '东方财富' as const } : {}),
    });
  }
  if (coldItems.length === 0) return new Map();
  return assignColdHistoryCohorts(coldItems, COLD_HISTORY_PROVIDERS);
}

/**
 * Classify cold rows once from the streamed cache manifest, before workers start.
 * The manifest carries only header metadata; per-ETF cache reads are fully validated.
 */
function planColdHistoryCohorts(
  items: readonly ScanUniverseItem[],
  manifest: HistoryCacheManifest | undefined,
): ReadonlyMap<string, ColdHistoryProvider> | undefined {
  if (!manifest) return undefined;
  return planColdHistoryCohortsWith(items, (key) => manifest.get(key));
}

const DEFAULT_CONCURRENCY = 4;
const PHASE2_FALLBACK_CONCURRENCY = 8;
/**
 * Primary histories are read in bounded chunks so one readonly IndexedDB
 * transaction covers several ETFs while only the current chunk's validated
 * records stay in memory. Cold fallback cohorts keep their assigned-only read.
 */
const PRIMARY_CACHE_READ_CHUNK_SIZE = 32;
let indexedDbHistoryCacheRepository: HistoryCacheRepository | undefined;

export function getDefaultHistoryCacheRepository(): HistoryCacheRepository {
  indexedDbHistoryCacheRepository ??= createPreloadableHistoryCacheRepository(createIndexedDbHistoryCacheDriver());
  return indexedDbHistoryCacheRepository;
}

const defaultDependencies: ManualEtfScanDependencies = {
  loadUniverse: (signal) => fetchOfficialEtfScanUniverse(signal),
  loadInput: (item, signal, requirements, providerHealth) => fetchPrimaryOrFallbackScanInput(item, signal, requirements, providerHealth),
  loadQuote: (item, signal) => fetchEastmoneyEtfScanQuote(item.code, item.exchange, signal),
  loadQuotes: async (items, signal, onBatch) => {
    let quotes = new Map<string, EastmoneyEtfScanQuote>();
    try {
      quotes = await fetchEastmoneyEtfScanQuotes(items, signal, (batch) => onBatch?.(batch));
    } catch {
      if (signal.aborted) throw new Error('ETF 扫描已取消');
      // A failed Eastmoney batch is not a data verdict; Tencent can still supply trusted quotes.
    }

    const missing = items.filter((item) => !quotes.has(eastmoneyEtfScanQuoteKey(item)));
    if (missing.length > 0) {
      const tencentQuotes = await fetchTencentQuoteBatch(missing.map(marketRequest), signal);
      for (const item of missing) {
        const quote = tencentQuotes.get(marketQuoteRequestKey(marketRequest(item)));
        if (!quote?.tradingDate || !quote.quotedAt) continue;
        quotes.set(eastmoneyEtfScanQuoteKey(item), {
          code: quote.code,
          ...(quote.name ? { name: quote.name } : {}),
          tradingDate: quote.tradingDate,
          quoteTime: quote.quotedAt,
          source: '腾讯行情',
        });
      }
    }
    onBatch?.(quotes, true);
    return quotes;
  },
  loadDailyHistory: (item, signal, request) => fetchEastmoneyEtfDailyHistory(item.code, item.exchange, signal, request),
  getHistoryCacheRepository: getDefaultHistoryCacheRepository,
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type ProviderRequestOutcome =
  | { status: 'success'; bars: DailyBar[] }
  | { status: 'failure'; error: unknown };
type ProviderRequestScope = Map<string, ProviderRequestOutcome>;

function createProviderRequestScope(): ProviderRequestScope {
  return new Map();
}

function cloneDailyBars(bars: readonly DailyBar[]): DailyBar[] {
  return bars.map((bar) => ({ ...bar }));
}

function providerRequestAborted(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError') {
    return true;
  }
  return /abort|cancel|取消/i.test(errorMessage(error));
}

function eastmoneyIncrementalRequestKey(startDate: string): string {
  return `eastmoney:incremental:${startDate}`;
}

function eastmoneyFullRequestKey(resume?: { nextPageEnd: string }): string {
  return `eastmoney:full:${resume ? `resume:${resume.nextPageEnd}` : 'fresh'}`;
}

function fallbackRequestKey(provider: NoAdjustHistoryProvider, startDate: string): string {
  return `fallback:${provider}:${startDate}`;
}

/**
 * Reuse one settled Provider request for this ETF's scan lifecycle. Incremental
 * and full requests use distinct keys; abort/cancel outcomes are never cached.
 */
async function runScopedProviderRequest(
  scope: ProviderRequestScope | undefined,
  key: string,
  signal: AbortSignal,
  load: () => Promise<DailyBar[]>,
): Promise<DailyBar[]> {
  if (signal.aborted) throw new Error('ETF 扫描已取消');
  const cached = scope?.get(key);
  if (cached) {
    if (cached.status === 'success') return cloneDailyBars(cached.bars);
    throw cached.error;
  }
  try {
    const bars = await load();
    if (signal.aborted) throw new Error('ETF 扫描已取消');
    scope?.set(key, { status: 'success', bars: cloneDailyBars(bars) });
    return bars;
  } catch (error) {
    if (scope && !providerRequestAborted(error, signal)) {
      scope.set(key, { status: 'failure', error });
    }
    throw error;
  }
}

function createProviderDiagnostics(): ManualEtfProviderDiagnostics {
  const zero = (): ManualEtfProviderDiagnostic => ({
    firstRoundAssigned: 0, firstRoundValid: 0, firstRoundSufficient: 0,
    attempts: 0, nonEmptyResponses: 0, emptyResponses: 0, timeoutErrors: 0,
    transportErrors: 0, invalidResponses: 0, otherErrors: 0, overlapRejected: 0,
    probePersisted: 0, checkpointWriteFailures: 0, cooldownHits: 0,
  });
  return Object.fromEntries(COLD_HISTORY_PROVIDERS.map((provider) => [provider, zero()])) as ManualEtfProviderDiagnostics;
}

function cloneProviderDiagnostics(value: ManualEtfProviderDiagnostics): ManualEtfProviderDiagnostics {
  return Object.fromEntries(COLD_HISTORY_PROVIDERS.map((provider) => [provider, { ...value[provider] }])) as ManualEtfProviderDiagnostics;
}

function recordProviderRequestFailure(diagnostic: ManualEtfProviderDiagnostic, error: unknown): void {
  const message = errorMessage(error).toLowerCase();
  if (/timeout|timed out|deadline|超时/.test(message)) diagnostic.timeoutErrors += 1;
  else if (/abort|cancel|取消/.test(message)) {
    // User cancellation is not a Provider failure.
  } else if (/fetch|network|connection|socket|tls|peer closed|econn|dns|reset|refused|unreachable/.test(message)) {
    diagnostic.transportErrors += 1;
  } else if (/invalid|parse|json|schema|格式|无效|解析/.test(message)) {
    diagnostic.invalidResponses += 1;
  } else diagnostic.otherErrors += 1;
}

async function observeProviderHistory(
  provider: ColdHistoryProvider,
  diagnostics: ManualEtfProviderDiagnostics | undefined,
  load: () => Promise<DailyBar[]>,
  signal?: AbortSignal,
): Promise<DailyBar[]> {
  const diagnostic = diagnostics?.[provider];
  if (diagnostic) diagnostic.attempts += 1;
  try {
    const bars = await load();
    if (diagnostic) {
      if (bars.length === 0) diagnostic.emptyResponses += 1;
      else diagnostic.nonEmptyResponses += 1;
    }
    return bars;
  } catch (error) {
    if (diagnostic && !providerRequestAborted(error, signal)) recordProviderRequestFailure(diagnostic, error);
    throw error;
  }
}

function updateHistoryCacheRecordWithDiagnostics(
  input: Parameters<typeof updateHistoryCacheRecord>[0],
  provider: ColdHistoryProvider,
  diagnostics?: ManualEtfProviderDiagnostics,
): ReturnType<typeof updateHistoryCacheRecord> {
  const update = updateHistoryCacheRecord(input);
  if (update.status === 'full_refresh_required' && /overlap/i.test(update.reason) && diagnostics) {
    diagnostics[provider].overlapRejected += 1;
  }
  return update;
}

function hasRecentSuccessfulProbeWithDiagnostics(
  record: HistoryCacheRecord,
  quote: ScanQuote,
  now: string,
  provider: ColdHistoryProvider,
  diagnostics?: ManualEtfProviderDiagnostics,
): boolean {
  const hit = hasRecentSuccessfulProbe(record, quote, now);
  if (hit && diagnostics) diagnostics[provider].cooldownHits += 1;
  return hit;
}

function providerForCacheRecord(provider: string): ColdHistoryProvider | undefined {
  if (provider === 'eastmoney') return '东方财富';
  if (provider === 'BaoStock' || provider === '腾讯行情') return provider;
  return undefined;
}

function createObservedHistoryCacheRepository(
  repository: HistoryCacheRepository,
  diagnostics: ManualEtfProviderDiagnostics,
  performance?: ScanPerformanceState,
): HistoryCacheRepository {
  const observed: HistoryCacheRepository = {
    load(identity) {
      if (!performance) return repository.load(identity);
      performance.loadCalls += 1;
      const startedAt = monotonicNow();
      return repository.load(identity).finally(() => { performance.loadMs += monotonicNow() - startedAt; });
    },
    async save(record) {
      const provider = providerForCacheRecord(record.provider);
      if (performance) performance.saveCalls += 1;
      const startedAt = performance ? monotonicNow() : 0;
      try {
        await repository.save(record);
        if (record.lastSuccessfulProbeAt && provider) diagnostics[provider].probePersisted += 1;
      } catch (error) {
        if (provider) diagnostics[provider].checkpointWriteFailures += 1;
        throw error;
      } finally {
        if (performance) performance.saveMs += monotonicNow() - startedAt;
      }
    },
  };
  if (repository.loadManifest) observed.loadManifest = () => {
    if (!performance) return repository.loadManifest!();
    performance.loadManifestCalls += 1;
    const startedAt = monotonicNow();
    return repository.loadManifest!().finally(() => {
      performance.loadManifestMs += monotonicNow() - startedAt;
    });
  };
  if (repository.loadMany) observed.loadMany = (identities) => {
    if (!performance) return repository.loadMany!(identities);
    performance.loadManyCalls += 1;
    const startedAt = monotonicNow();
    return repository.loadMany!(identities).finally(() => {
      performance.loadManyMs += monotonicNow() - startedAt;
    });
  };
  const preloadable = repository as PreloadableHistoryCacheRepository;
  if (preloadable.openHistoryCachePreload) {
    (observed as PreloadableHistoryCacheRepository).openHistoryCachePreload =
      () => preloadable.openHistoryCachePreload!();
  }
  return observed;
}

/** Per-ETF lazy cache reader; only the identities the current path needs are loaded. */
interface ItemCacheReader {
  /** Warm path: a fallback read batches both fallback provider identities in one transaction. */
  get(identity: HistoryCacheIdentity): Promise<HistoryCacheValidation>;
  /** Cold cohort path: read only the single provider identity assigned to this round. */
  getAssigned(identity: HistoryCacheIdentity): Promise<HistoryCacheValidation>;
}

/**
 * Chunk-scoped lazy batch read of fallback provider caches for warm items.
 * The loader receives only the identities the requesting item actually needs.
 */
type FallbackCachePrefetchLoader = (
  identities: readonly HistoryCacheIdentity[],
) => Promise<ReadonlyMap<string, HistoryCacheValidation> | undefined>;

/**
 * Per-ETF cache reader. Reading the primary identity never touches fallback
 * provider histories; when a warm path needs fallback providers, it first
 * consults the chunk-level on-demand fallback batch for exactly this item's
 * identities and otherwise reads both fallback identities together in one
 * driver transaction, while a cold cohort reads only its assigned provider.
 * Nothing outlives the item pass.
 */
function createItemCacheReader(
  repository: HistoryCacheRepository,
  item: ScanUniverseItem,
  prefetchedFallbacks?: FallbackCachePrefetchLoader,
): ItemCacheReader {
  const fallbackIdentities = [
    cacheIdentity(item, 'BaoStock', FALLBACK_PARSER_VERSION['BaoStock']),
    cacheIdentity(item, '腾讯行情', FALLBACK_PARSER_VERSION['腾讯行情']),
  ];
  const fallbackKeys = new Set(fallbackIdentities.map(historyCacheIdentityKey));
  const loaded = new Map<string, HistoryCacheValidation>();
  const readIdentities = async (
    identities: readonly HistoryCacheIdentity[],
    allowPrefetchedFallback: boolean,
  ): Promise<void> => {
    if (identities.length === 0) return;
    if (allowPrefetchedFallback && prefetchedFallbacks) {
      const keys = identities.map(historyCacheIdentityKey);
      if (keys.every((key) => fallbackKeys.has(key))) {
        const prefetched = await prefetchedFallbacks(identities);
        if (prefetched && keys.every((key) => prefetched.has(key))) {
          for (const key of keys) loaded.set(key, prefetched.get(key)!);
          return;
        }
      }
    }
    if (repository.loadMany) {
      try {
        const batch = await repository.loadMany(identities);
        if (batch) {
          for (const identity of identities) {
            const key = historyCacheIdentityKey(identity);
            loaded.set(key, batch.get(key) ?? { valid: false, reason: 'cache_missing' });
          }
          return;
        }
      } catch {
        // Fall back to single-record reads; callers apply their usual read-error handling.
      }
    }
    for (const identity of identities) {
      loaded.set(historyCacheIdentityKey(identity), await repository.load(identity));
    }
  };
  const load = async (
    identity: HistoryCacheIdentity,
    candidates: readonly HistoryCacheIdentity[],
    allowPrefetchedFallback: boolean,
  ): Promise<HistoryCacheValidation> => {
    const key = historyCacheIdentityKey(identity);
    const cached = loaded.get(key);
    if (cached) return cached;
    const pending = candidates.filter((candidate) => !loaded.has(historyCacheIdentityKey(candidate)));
    await readIdentities(pending, allowPrefetchedFallback);
    return loaded.get(key) ?? { valid: false, reason: 'cache_missing' };
  };
  return {
    get(identity) {
      const key = historyCacheIdentityKey(identity);
      const isFallback = fallbackKeys.has(key);
      return load(identity, isFallback ? fallbackIdentities : [identity], isFallback);
    },
    getAssigned(identity) {
      return load(identity, [identity], false);
    },
  };
}

export function cacheIdentity(item: ScanUniverseItem, provider = EASTMONEY_CACHE_PROVIDER, parserVersion = EASTMONEY_CACHE_PARSER_VERSION): HistoryCacheIdentity {
  return {
    assetType: 'etf',
    code: item.code,
    exchange: item.exchange,
    provider,
    adjustment: 'none',
    timeframe: '1d',
    schemaVersion: CACHE_IDENTITY_SCHEMA_VERSION,
    parserVersion,
  };
}

type CacheValidationPrefetch = ReadonlyMap<string, HistoryCacheValidation>;

/** Cold fallback cohorts deliberately read only their assigned provider cache. */
function primaryCacheIdentityForItem(
  item: ScanUniverseItem,
  coldProvider?: ColdHistoryProvider,
): HistoryCacheIdentity | undefined {
  if (coldProvider && coldProvider !== '东方财富') return undefined;
  return cacheIdentity(item);
}

/**
 * Read a bounded set of identities in one repository.loadMany transaction
 * (one IndexedDB readonly transaction) and record misses as cache_missing so
 * workers never fall back to a second single-key read. On an unavailable batch
 * read, return undefined and let callers keep their existing single-item path
 * and cacheErrors accounting.
 */
async function prefetchCacheValidations(
  repository: HistoryCacheRepository | undefined,
  identities: readonly HistoryCacheIdentity[],
): Promise<CacheValidationPrefetch | undefined> {
  if (!repository?.loadMany || identities.length === 0) return undefined;
  try {
    const batch = await repository.loadMany(identities);
    if (!batch) return undefined;
    const validations = new Map<string, HistoryCacheValidation>();
    for (const identity of identities) {
      const key = historyCacheIdentityKey(identity);
      validations.set(key, batch.get(key) ?? { valid: false, reason: 'cache_missing' });
    }
    return validations;
  } catch {
    return undefined;
  }
}

/**
 * Chunk-scoped on-demand fallback cache batcher. Only identities actually
 * requested by warm items are read and fully validated: concurrent requests
 * inside the chunk are merged into one bounded loadMany transaction and each
 * identity is read at most once per chunk. A failed batch resolves as
 * undefined so every item keeps its existing per-record read path and
 * cacheErrors accounting.
 */
function createFallbackCachePrefetch(
  repository: HistoryCacheRepository | undefined,
  performanceState?: ScanPerformanceState,
): FallbackCachePrefetchLoader {
  const resolved = new Map<string, HistoryCacheValidation>();
  const failed = new Set<string>();
  const requestedKeys = new Set<string>();
  let pending: HistoryCacheIdentity[] = [];
  let waiters: Array<{
    keys: readonly string[];
    resolve: (value: ReadonlyMap<string, HistoryCacheValidation> | undefined) => void;
  }> = [];
  let flushScheduled = false;
  let flushing = false;

  const settleWaiters = () => {
    const remaining: typeof waiters = [];
    for (const waiter of waiters) {
      if (waiter.keys.some((key) => failed.has(key))) {
        waiter.resolve(undefined);
      } else if (waiter.keys.every((key) => resolved.has(key))) {
        const validations = new Map<string, HistoryCacheValidation>();
        for (const key of waiter.keys) validations.set(key, resolved.get(key)!);
        waiter.resolve(validations);
      } else {
        remaining.push(waiter);
      }
    }
    waiters = remaining;
  };

  const flush = async () => {
    flushScheduled = false;
    flushing = true;
    const batch = pending;
    pending = [];
    const startedAt = performanceState ? monotonicNow() : 0;
    try {
      const validations = await prefetchCacheValidations(repository, batch);
      if (validations) {
        for (const identity of batch) {
          const key = historyCacheIdentityKey(identity);
          resolved.set(key, validations.get(key) ?? { valid: false, reason: 'cache_missing' });
        }
      } else {
        for (const identity of batch) failed.add(historyCacheIdentityKey(identity));
      }
    } finally {
      if (performanceState) performanceState.fallbackPrefetchMs += monotonicNow() - startedAt;
      flushing = false;
    }
    settleWaiters();
    if (pending.length > 0) scheduleFlush();
  };

  const scheduleFlush = () => {
    if (flushing || flushScheduled) return;
    flushScheduled = true;
    void Promise.resolve().then(flush);
  };

  return (identities) => {
    const keys = identities.map(historyCacheIdentityKey);
    let queued = false;
    for (const identity of identities) {
      const key = historyCacheIdentityKey(identity);
      if (resolved.has(key) || failed.has(key) || requestedKeys.has(key)) continue;
      requestedKeys.add(key);
      pending.push(identity);
      queued = true;
    }
    if (queued) scheduleFlush();
    return new Promise((resolve) => {
      waiters.push({ keys, resolve });
      settleWaiters();
    });
  };
}

interface ScanQuote extends HistoryQuoteContext {
  name?: string;
  quotedAt?: string;
}

export const FALLBACK_HISTORY_PROVIDERS: readonly NoAdjustHistoryProvider[] = ['BaoStock', '腾讯行情'];
export const FALLBACK_PARSER_VERSION: Record<NoAdjustHistoryProvider, string> = {
  // v2 retains native BaoStock OHLCV; v1 caches contain close-only bars.
  BaoStock: 'baostock-rust-v2',
  // v2 parses Tencent unadjusted OHLCV from newfqkline/get bfq; v1 caches contain close-only bars.
  腾讯行情: 'tencent-kline-v2',
};

/**
 * True when the cache manifest may hold a complete fallback-provider cache for
 * this item, or when no manifest exists to prove otherwise. When false, a fresh
 * post-close primary cache is the only complete warm candidate: the refresh
 * path would return that same cache without any provider request, so the
 * sufficiency scan is redundant.
 */
function hasCompleteFallbackHistoryCache(
  item: ScanUniverseItem,
  manifest: HistoryCacheManifest | undefined,
): boolean {
  if (!manifest) return true;
  return FALLBACK_HISTORY_PROVIDERS.some((provider) =>
    manifest.get(historyCacheIdentityKey(
      cacheIdentity(item, provider, FALLBACK_PARSER_VERSION[provider]),
    ))?.historyComplete === true);
}

/**
 * Scan-level account health, shared by every history path of one runManualEtfScan
 * call: cold cohorts, warm-cache increments and the fallback race. A provider
 * lands here only when it returns an explicit account-level rejection, never for
 * timeouts, transport errors or per-security invalid series.
 */
type ProviderHealthState = Map<ColdHistoryProvider, string>;

const PROVIDER_ACCOUNT_OUTAGE_PREFIXES: Partial<Record<ColdHistoryProvider, string>> = {
  '东方财富': 'EASTMONEY_TLS_BACKEND_UNAVAILABLE',
  BaoStock: 'BAOSTOCK_BLACKLISTED',
};

// Account-wide failures are remembered only in this application process; a restart
// clears them. Eastmoney's history transport requires an OpenSSL-compatible curl.exe
// and the native executable lookup caches its failure for the process lifetime, so a
// timed retry of EASTMONEY_TLS_BACKEND_UNAVAILABLE cannot succeed. BaoStock's explicit
// account blacklist (BAOSTOCK_BLACKLISTED / 10001011) is an administrator-level
// rejection. Both stay tripped for the rest of this process and only an application
// restart probes again. Ordinary HTTP failures, curl transport resets, timeouts,
// per-security invalid data and cancellations never match these markers. No provider
// state is written into IndexedDB or user settings.
const PROVIDER_ACCOUNT_OUTAGE_COOLDOWN_MS: Partial<Record<ColdHistoryProvider, number>> = {
  '东方财富': Number.POSITIVE_INFINITY,
  BaoStock: Number.POSITIVE_INFINITY,
};
const processProviderOutages = new Map<ColdHistoryProvider, { reason: string; retryAt: number }>();

/** Current process-local outage for one provider, dropping an expired finite cooldown. */
function activeProcessOutage(provider: ColdHistoryProvider, now = Date.now()): string | undefined {
  const outage = processProviderOutages.get(provider);
  if (!outage) return undefined;
  if (outage.retryAt <= now) {
    processProviderOutages.delete(provider);
    return undefined;
  }
  return outage.reason;
}

function createProviderHealthState(): ProviderHealthState {
  const now = Date.now();
  const state: ProviderHealthState = new Map();
  for (const [provider, outage] of processProviderOutages) {
    if (outage.retryAt <= now) {
      processProviderOutages.delete(provider);
    } else {
      state.set(provider, outage.reason);
    }
  }
  return state;
}

function providerAccountOutageReason(
  provider: ColdHistoryProvider,
  error: unknown,
): string | undefined {
  const prefix = PROVIDER_ACCOUNT_OUTAGE_PREFIXES[provider];
  if (!prefix) return undefined;
  const message = errorMessage(error);
  // Transport helpers wrap provider errors with a leading context (for example
  // "请求失败：EASTMONEY_TLS_BACKEND_UNAVAILABLE: ..."). Match the explicit
  // machine marker wherever it appears, never a generic message fragment.
  return message.includes(prefix) ? message : undefined;
}

/**
 * Apply a scan-local capability circuit to one history Provider. Only explicit
 * provider-wide capability/account errors trip it; timeouts, HTTP failures and
 * per-security data errors retain their existing per-item behavior.
 */
async function runProviderWithHealth<T>(
  provider: ColdHistoryProvider,
  providerHealth: ProviderHealthState | undefined,
  load: () => Promise<T>,
): Promise<T> {
  const outage = providerHealth?.get(provider) ?? activeProcessOutage(provider);
  if (outage) throw new Error(provider + '已熔断：' + outage);
  try {
    return await load();
  } catch (error) {
    const reason = providerAccountOutageReason(provider, error);
    if (reason) {
      providerHealth?.set(provider, reason);
      const cooldown = PROVIDER_ACCOUNT_OUTAGE_COOLDOWN_MS[provider];
      if (cooldown) {
        processProviderOutages.set(provider, { reason, retryAt: Date.now() + cooldown });
      }
    }
    throw error;
  }
}

function marketRequest(item: ScanUniverseItem) {
  return { code: item.code, market: item.exchange === 'SH' ? '沪市' as const : '深市' as const };
}

function eastmoneyQuoteContext(quote: EastmoneyEtfScanQuote): ScanQuote {
  return {
    code: quote.code,
    name: quote.name,
    tradingDate: quote.tradingDate,
    quotedAt: quote.quoteTime,
    source: quote.source ?? '东方财富',
  };
}

function marketQuoteContext(quote: Awaited<ReturnType<typeof fetchLatestFallbackQuote>>): ScanQuote {
  return {
    code: quote.code,
    name: quote.name,
    tradingDate: quote.tradingDate,
    quotedAt: quote.quotedAt,
    source: quote.source,
  };
}

async function loadFallbackScanQuote(
  item: ScanUniverseItem,
  signal: AbortSignal,
  primaryError: unknown,
): Promise<ScanQuote> {
  let quote: Awaited<ReturnType<typeof fetchLatestFallbackQuote>>;
  try {
    quote = await fetchLatestFallbackQuote(marketRequest(item), signal);
  } catch (fallbackError) {
    if (signal.aborted) throw new Error('ETF 扫描已取消');
    throw new Error(
      '东方财富报价失败：' + errorMessage(primaryError)
      + '；备用报价源失败：' + errorMessage(fallbackError),
    );
  }
  if (!quote.tradingDate || !quote.quotedAt) {
    throw new Error(
      '东方财富报价失败：' + errorMessage(primaryError)
      + '；备用报价源未提供可信交易日期与时间，拒绝发布 MACD 快照',
    );
  }
  return marketQuoteContext(quote);
}

async function loadTrustedScanQuote(item: ScanUniverseItem, signal: AbortSignal): Promise<ScanQuote> {
  try {
    return eastmoneyQuoteContext(await fetchEastmoneyEtfScanQuote(item.code, item.exchange, signal));
  } catch (primaryError) {
    if (signal.aborted) throw new Error('ETF 扫描已取消');
    return loadFallbackScanQuote(item, signal, primaryError);
  }
}

type QuoteResolutionOutcome =
  | { status: 'success'; quote: ScanQuote }
  | { status: 'failure'; error: unknown };

/** One scan's per-ETF quote resolutions; never persisted or shared across scans. */
export type QuoteResolutionScope = Map<string, QuoteResolutionOutcome>;

/**
 * Resolve one ETF's quote outside the batch prefetch. The per-symbol fallback
 * chain runs at most once per scan: a settled success or definitive failure is
 * reused by later scan phases, while a cancelled attempt is never cached.
 */
export async function resolveItemScanQuote(
  item: ScanUniverseItem,
  signal: AbortSignal,
  dependencies: Pick<ManualEtfScanDependencies, 'loadQuote'>,
  quoteScope: QuoteResolutionScope | undefined,
): Promise<ScanQuote> {
  if (signal.aborted) throw new Error('ETF 扫描已取消');
  const key = eastmoneyEtfScanQuoteKey(item);
  const settled = quoteScope?.get(key);
  if (settled) {
    if (settled.status === 'success') return settled.quote;
    throw settled.error;
  }
  try {
    let quote: ScanQuote;
    try {
      quote = eastmoneyQuoteContext(await dependencies.loadQuote!(item, signal));
    } catch (primaryError) {
      if (signal.aborted) throw new Error('ETF 扫描已取消');
      quote = await loadFallbackScanQuote(item, signal, primaryError);
    }
    if (signal.aborted) throw new Error('ETF 扫描已取消');
    if (quoteScope) quoteScope.set(key, { status: 'success', quote });
    return quote;
  } catch (error) {
    if (quoteScope && !providerRequestAborted(error, signal)) {
      quoteScope.set(key, { status: 'failure', error });
    }
    throw error;
  }
}
function buildScanInput(
  item: ScanUniverseItem,
  quote: ScanQuote,
  daily: readonly DailyBar[],
  historySource: string,
): ScanInputRow {
  return {
    code: item.code,
    name: quote.name ?? item.name,
    exchange: item.exchange,
    assetClass: item.assetClass,
    marketScope: item.marketScope,
    instrumentStatus: item.instrumentStatus,
    listingDate: item.listingDate === 'unknown' ? undefined : item.listingDate,
    ...(item.benchmark ? { benchmark: item.benchmark } : {}),
    ...(item.classificationSource && typeof item.classificationSource !== 'string' ? { classificationSource: item.classificationSource } : {}),
    ...(item.sourceEvidence ? { sourceEvidence: item.sourceEvidence } : {}),
    daily,
    historySource,
    quoteSource: quote.source,
    ...(quote.quotedAt ? { quoteTime: quote.quotedAt } : {}),
    ...(quote.tradingDate ? { tradingDate: quote.tradingDate } : {}),
  };
}

function enrichScanInput(item: ScanUniverseItem, input: ScanInputRow): ScanInputRow {
  return {
    ...input,
    assetClass: item.assetClass,
    marketScope: item.marketScope,
    instrumentStatus: item.instrumentStatus,
    ...(item.listingDate === 'unknown' ? {} : { listingDate: item.listingDate }),
    ...(item.benchmark ? { benchmark: item.benchmark } : {}),
    ...(item.classificationSource && typeof item.classificationSource !== 'string' ? { classificationSource: item.classificationSource } : {}),
    ...(item.sourceEvidence ? { sourceEvidence: item.sourceEvidence } : {}),
  };
}

function rowHasSufficientPeriods(row: EtfScanRow, requirements?: HistoryDepthRequirements): boolean {
  if (row.periods.daily.status === 'unavailable' || row.periods.daily.status === 'data_error') return false;
  const enabled = (period: PeriodKey, minimum?: number) => minimum === undefined
    || (row.periods[period].status === 'ready' && row.periods[period].barCount >= minimum);
  return enabled('daily', requirements?.minimumDailyBars)
    && enabled('weekly', requirements?.minimumWeeklyBars)
    && enabled('monthly', requirements?.minimumMonthlyBars);
}

function rowHasRequiredStrategyHistory(row: EtfScanRow): boolean {
  const results = row.strategyResults ?? [];
  return !results.some((result) =>
    result.status === 'UNKNOWN'
    && (result.reason === 'MISSING_OHLCV'
      || result.reason?.startsWith('MISSING_FIELD:')
      || result.reason?.startsWith('INSUFFICIENT_HISTORY:')),
  );
}

function rowIsSufficient(row: EtfScanRow, requirements?: HistoryDepthRequirements): boolean {
  return rowHasSufficientPeriods(row, requirements) && rowHasRequiredStrategyHistory(row);
}

function rowIsBetter(next: EtfScanRow, current: EtfScanRow | undefined, requirements?: HistoryDepthRequirements): boolean {
  if (!current) return true;
  if (next.periods.daily.status === 'unavailable' || next.periods.daily.status === 'data_error') return false;

  const nextPeriodsSufficient = rowHasSufficientPeriods(next, requirements);
  const currentPeriodsSufficient = rowHasSufficientPeriods(current, requirements);
  if (nextPeriodsSufficient !== currentPeriodsSufficient) return nextPeriodsSufficient;

  const nextStrategyReady = rowHasRequiredStrategyHistory(next);
  const currentStrategyReady = rowHasRequiredStrategyHistory(current);
  if (nextStrategyReady !== currentStrategyReady) return nextStrategyReady;

  return next.periods.daily.barCount > current.periods.daily.barCount;
}

function hasSufficientEtfScanHistory(
  bars: readonly DailyBar[],
  quote: ScanQuote,
  requirements?: HistoryDepthRequirements,
): boolean {
  return hasSufficientTechnicalHistory(bars, quote, requirements)
    && hasRequiredEtfProductionStrategyHistory(bars, quote);
}

/** True when every bar carries complete same-source OHLCV, even below the strategy window. */
function hasCompleteOhlcvSeries(bars: readonly DailyBar[]): boolean {
  return bars.length > 0 && bars.every(hasCompleteOhlcv);
}

/** Prefer a source that meets active MACD depth, then one that can execute all wired strategies, then the deepest series. */
function compareEtfHistoryCandidates(
  left: readonly DailyBar[],
  right: readonly DailyBar[],
  quote: ScanQuote,
  requirements?: HistoryDepthRequirements,
): number {
  const leftPeriodsReady = hasSufficientTechnicalHistory(left, quote, requirements);
  const rightPeriodsReady = hasSufficientTechnicalHistory(right, quote, requirements);
  if (leftPeriodsReady !== rightPeriodsReady) return leftPeriodsReady ? -1 : 1;

  const leftStrategiesReady = hasRequiredEtfProductionStrategyHistory(left, quote);
  const rightStrategiesReady = hasRequiredEtfProductionStrategyHistory(right, quote);
  if (leftStrategiesReady !== rightStrategiesReady) return leftStrategiesReady ? -1 : 1;

  return right.length - left.length;
}

interface HistorySourceAttempt {
  source: string;
  row?: ScanInputRow;
  error?: unknown;
}

/**
 * Race the existing primary Eastmoney history path against all admitted no-adjust
 * fallback providers. A source wins only after it supplies one complete series
 * sufficient for every enabled period in the current filter.
 */
async function loadFastestSufficientHistory(
  quote: ScanQuote,
  requirements: HistoryDepthRequirements | undefined,
  parentSignal: AbortSignal,
  loadEastmoney: (signal: AbortSignal) => Promise<ScanInputRow>,
  loadAlternatives: (signal: AbortSignal) => Promise<ScanInputRow>,
  providerHealth?: ProviderHealthState,
): Promise<ScanInputRow> {
  if (parentSignal.aborted) throw new Error('ETF 扫描已取消');
  const controller = new AbortController();
  let resolveParentAbort!: () => void;
  const parentAborted = new Promise<void>((resolve) => { resolveParentAbort = resolve; });
  const abortFromParent = () => {
    controller.abort();
    resolveParentAbort();
  };
  parentSignal.addEventListener('abort', abortFromParent, { once: true });

  let winnerResolved = false;
  let resolveWinner!: (row: ScanInputRow) => void;
  const winner = new Promise<ScanInputRow>((resolve) => { resolveWinner = resolve; });
  const run = async (
    source: string,
    load: (signal: AbortSignal) => Promise<ScanInputRow>,
  ): Promise<HistorySourceAttempt> => {
    try {
      const row = source === '东方财富'
        ? await runProviderWithHealth('东方财富', providerHealth, () => load(controller.signal))
        : await load(controller.signal);
      if (hasSufficientEtfScanHistory(row.daily, quote, requirements) && !winnerResolved) {
        winnerResolved = true;
        resolveWinner(row);
      }
      return { source, row };
    } catch (error) {
      return { source, error };
    }
  };

  try {
    const attempts = Promise.all([
      run('东方财富', loadEastmoney),
      run('腾讯 / BaoStock', loadAlternatives),
    ]);
    const outcome = await Promise.race([
      winner.then((row) => ({ kind: 'sufficient' as const, row })),
      attempts.then((results) => ({ kind: 'exhausted' as const, results })),
      parentAborted.then(() => ({ kind: 'aborted' as const })),
    ]);

    if (outcome.kind === 'aborted' || parentSignal.aborted) {
      controller.abort();
      throw new Error('ETF 扫描已取消');
    }
    if (outcome.kind === 'sufficient') {
      controller.abort();
      return outcome.row;
    }

    const candidates = outcome.results.filter(
      (result): result is HistorySourceAttempt & { row: ScanInputRow } => result.row !== undefined,
    );
    if (candidates.length) {
      candidates.sort((left, right) => compareEtfHistoryCandidates(left.row.daily, right.row.daily, quote, requirements));
      return candidates[0].row;
    }

    const failures = outcome.results
      .filter((result) => result.error !== undefined)
      .map((result) => result.source + '失败：' + errorMessage(result.error));
    throw new Error('所有不复权历史源均不可用：' + failures.join('；'));
  } finally {
    parentSignal.removeEventListener('abort', abortFromParent);
  }
}

async function fetchProviderDaily(
  item: ScanUniverseItem,
  quote: ScanQuote,
  provider: NoAdjustHistoryProvider,
  signal: AbortSignal,
  startDate = '2000-01-01',
  diagnostics?: ManualEtfProviderDiagnostics,
  providerHealth?: ProviderHealthState,
  attemptScope?: ProviderRequestScope,
): Promise<DailyBar[]> {
  if (signal.aborted) throw new Error('ETF 扫描已取消');
  const requestKey = fallbackRequestKey(provider, startDate);
  const cached = attemptScope?.get(requestKey);
  if (cached) {
    if (cached.status === 'success') return cloneDailyBars(cached.bars);
    throw cached.error;
  }
  // Account-level outage (e.g. BaoStock blacklist) blocks the whole scan. Queued
  // securities must not log in again. Requests already in flight are allowed to
  // end naturally so their results stay consistent with their own provider.
  const outage = providerHealth?.get(provider) ?? activeProcessOutage(provider);
  if (outage) {
    // Count a local circuit skip as an error classification, not a network attempt.
    if (diagnostics) diagnostics[provider].otherErrors += 1;
    throw new Error(provider + '已熔断：' + outage);
  }

  return runScopedProviderRequest(attemptScope, requestKey, signal, async () => {
    let confirmedSeriesEmpty = false;
    const bars = await runProviderWithHealth(provider, providerHealth, () =>
      observeProviderHistory(provider, diagnostics, async () => {
        const result = await fetchNoAdjustTechnicalHistoryFromProvider(
          marketRequest(item), quote, provider, signal, startDate,
        );
        if (result.validity === 'INSUFFICIENT') {
          // A newly listed ETF can have only today's still-open bar, so the provider
          // response is valid but has no confirmed daily bar yet. Keep the quote and
          // report an honest insufficient row instead of failing the whole security.
          confirmedSeriesEmpty = true;
          return [];
        }
        if (result.validity !== 'VALID') throw new Error(provider + '历史无效：' + result.reason);
        // Preserve only fields returned by this provider, and only for dates that
        // survived confirmation. No cross-source splicing.
        const sourceBars = result.sourceBars ?? result.series.bars;
        const byDate = new Map(sourceBars.map((bar) => [bar.date, bar] as const));
        return result.series.bars.map((confirmed) => {
          const source = byDate.get(confirmed.date);
          if (!source) throw new Error(provider + '确认序列缺少同源原始记录：' + confirmed.date);
          const candidate: DailyBar = {
            date: confirmed.date,
            close: confirmed.close,
            ...(source.open !== undefined ? { open: source.open } : {}),
            ...(source.high !== undefined ? { high: source.high } : {}),
            ...(source.low !== undefined ? { low: source.low } : {}),
            ...(source.volume !== undefined ? { volume: source.volume } : {}),
            ...(source.amount !== undefined ? { amount: source.amount } : {}),
          };
          // Publish OHLCV only as a complete, valid same-source bar; partial or
          // malformed fields fall back to close-only so MACD is preserved and
          // strategies never treat missing fields as complete OHLCV.
          return hasCompleteOhlcv(candidate) ? candidate : { date: confirmed.date, close: confirmed.close };
        });
      }, signal));
    if (bars.length === 0 && !confirmedSeriesEmpty) throw new Error(provider + '未返回已确认日线');
    return bars;
  });
}

async function loadFallbackHistory(
  item: ScanUniverseItem,
  quote: ScanQuote,
  requirements: HistoryDepthRequirements | undefined,
  signal: AbortSignal,
  repository?: HistoryCacheRepository,
  counters?: ManualEtfScanCounters,
  primaryCandidate?: { source: string; bars: readonly DailyBar[] },
  now: () => string = () => new Date().toISOString(),
  preloadedFallbackCaches?: ReadonlyMap<NoAdjustHistoryProvider, HistoryCacheValidation>,
  providerHealth?: ProviderHealthState,
  attemptScope?: ProviderRequestScope,
): Promise<ScanInputRow> {
  const candidates: Array<{ source: string; bars: DailyBar[] }> = [];
  const failures: string[] = [];
  if (primaryCandidate?.bars.length) {
    candidates.push({ source: primaryCandidate.source, bars: [...primaryCandidate.bars] });
  }

  const providers = noAdjustHistoryProviderOrder(requirements);
  const controllers = new Map<NoAdjustHistoryProvider, AbortController>();
  let resolveFirstSufficient!: (candidate: { source: string; bars: DailyBar[] }) => void;
  let firstSufficientResolved = false;
  const firstSufficient = new Promise<{ source: string; bars: DailyBar[] }>((resolve) => {
    resolveFirstSufficient = resolve;
  });

  // Every eligible no-adjust provider starts in the same scan wave. The first complete
  // series that satisfies the active periods wins and cancels the sibling request.
  const attempts = providers.map(async (provider) => {
    const controller = new AbortController();
    controllers.set(provider, controller);
    const abortFromParent = () => controller.abort();
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', abortFromParent, { once: true });

    try {
      if (controller.signal.aborted) throw new Error('ETF 扫描已取消');
      const identity = cacheIdentity(item, provider, FALLBACK_PARSER_VERSION[provider]);
      let cached: HistoryCacheValidation = { valid: false, reason: 'cache_unavailable' };
      if (preloadedFallbackCaches?.has(provider)) {
        cached = preloadedFallbackCaches.get(provider)!;
      } else if (repository) {
        try {
          cached = await repository.load(identity);
        } catch (error) {
          if (counters) counters.cacheErrors += 1;
          failures.push(provider + '缓存读取失败：' + errorMessage(error));
        }
      }
      if (controller.signal.aborted) throw new Error('ETF 扫描已取消');

      if (cached.valid && cached.record.historyComplete
        && hasRecentSuccessfulProbeWithDiagnostics(cached.record, quote, now(), provider, counters?.providerDiagnostics)) {
        if (counters) counters.cacheHits += 1;
        const reused = { source: provider, bars: [...cached.record.bars] };
        candidates.push(reused);
        if (hasSufficientEtfScanHistory(reused.bars, quote, requirements) && !firstSufficientResolved) {
          firstSufficientResolved = true;
          resolveFirstSufficient(reused);
        }
        return reused;
      }

      let daily: DailyBar[];
      let saveRecord: HistoryCacheRecord | undefined;
      if (cached.valid && cached.record.historyComplete) {
        if (counters) counters.cacheHits += 1;
        const incoming = await fetchProviderDaily(
          item, quote, provider, controller.signal, historyIncrementalStartDate(cached.record.lastBarDate),
         counters?.providerDiagnostics, providerHealth, attemptScope);
        if (controller.signal.aborted) throw new Error('ETF 扫描已取消');
        const update = updateHistoryCacheRecordWithDiagnostics({
          existing: cached.record,
          identity,
          fetchedAt: now(),
          incoming,
        }, provider, counters?.providerDiagnostics);
        if (update.status === 'updated') {
          saveRecord = recordSuccessfulProbe(update.record, quote, now(), cached.record);
          daily = saveRecord.bars.slice(-MAX_CACHED_DAILY_BARS);
        } else {
          daily = (await fetchProviderDaily(item, quote, provider, controller.signal, '2000-01-01', counters?.providerDiagnostics, providerHealth, attemptScope)).slice(-MAX_CACHED_DAILY_BARS);
          saveRecord = daily.length > 0
            ? createHistoryCacheRecord({
                identity,
                fetchedAt: now(),
                bars: daily,
              })
            : undefined;
        }
      } else {
        if (counters) {
          if (!cached.valid && cached.reason === 'cache_read_error') counters.cacheErrors += 1;
          else counters.cacheMisses += 1;
        }
        daily = (await fetchProviderDaily(item, quote, provider, controller.signal, '2000-01-01', counters?.providerDiagnostics, providerHealth, attemptScope))
          .slice(-MAX_CACHED_DAILY_BARS);
        saveRecord = daily.length > 0
          ? createHistoryCacheRecord({
              identity,
              fetchedAt: now(),
              bars: daily,
            })
          : undefined;
      }

      if (controller.signal.aborted) throw new Error('ETF 扫描已取消');
      if (repository && saveRecord) {
        try {
          await repository.save(saveRecord);
        } catch (error) {
          if (counters) counters.cacheErrors += 1;
          failures.push(provider + '缓存写入失败：' + errorMessage(error));
        }
      }

      const candidate = { source: provider, bars: daily };
      candidates.push(candidate);
      if (hasSufficientEtfScanHistory(daily, quote, requirements) && !firstSufficientResolved) {
        firstSufficientResolved = true;
        resolveFirstSufficient(candidate);
      }
      return candidate;
    } catch (error) {
      if (!signal.aborted && !controller.signal.aborted) {
        failures.push(provider + '失败：' + errorMessage(error));
      }
      return undefined;
    } finally {
      signal.removeEventListener('abort', abortFromParent);
    }
  });

  const completedAttempts = Promise.all(attempts);
  const outcome = await Promise.race([
    firstSufficient.then((candidate) => ({ kind: 'sufficient' as const, candidate })),
    completedAttempts.then(() => ({ kind: 'exhausted' as const })),
  ]);

  if (signal.aborted) {
    controllers.forEach((controller) => controller.abort());
    throw new Error('ETF 扫描已取消');
  }

  if (outcome.kind === 'sufficient') {
    for (const [provider, controller] of controllers) {
      if (provider !== outcome.candidate.source) controller.abort();
    }
    return buildScanInput(item, quote, outcome.candidate.bars, outcome.candidate.source);
  }

  if (candidates.length) {
    // If every source is shallow, retain the widest complete single-provider series.
    // The existing evaluator marks periods below the active minBars as unjudgeable.
    candidates.sort((left, right) => compareEtfHistoryCandidates(left.bars, right.bars, quote, requirements));
    const best = candidates[0];
    return buildScanInput(item, quote, best.bars, best.source);
  }
  throw new Error('不复权历史源均不可用：' + failures.join('；'));
}
/**
 * One cold ETF, one fallback provider, one complete series. No second provider
 * starts until the first round has been measured and the row is retried by the
 * scan-level planner.
 */
async function loadColdProviderHistory(
  item: ScanUniverseItem,
  quote: ScanQuote,
  provider: NoAdjustHistoryProvider,
  signal: AbortSignal,
  repository: HistoryCacheRepository,
  counters: ManualEtfScanCounters,
  now: () => string,
  itemCaches: ItemCacheReader,
  providerHealth?: ProviderHealthState,
  attemptScope?: ProviderRequestScope,
): Promise<ScanInputRow> {
  const identity = cacheIdentity(item, provider, FALLBACK_PARSER_VERSION[provider]);
  let cached: HistoryCacheValidation = { valid: false, reason: 'cache_missing' };
  try {
    cached = await itemCaches.getAssigned(identity);
  } catch {
    counters.cacheErrors += 1;
  }
  if (cached.valid && cached.record.historyComplete
    && hasRecentSuccessfulProbeWithDiagnostics(cached.record, quote, now(), provider, counters.providerDiagnostics)) {
    counters.cacheHits += 1;
    return buildScanInput(item, quote, cached.record.bars, provider);
  }

  let daily: DailyBar[];
  if (cached.valid && cached.record.historyComplete) {
    counters.cacheHits += 1;
    const incoming = await fetchProviderDaily(item, quote, provider, signal, historyIncrementalStartDate(cached.record.lastBarDate), counters.providerDiagnostics, providerHealth, attemptScope);
    if (signal.aborted) throw new Error('ETF 扫描已取消');
    const update = updateHistoryCacheRecordWithDiagnostics({
      existing: cached.record,
      identity,
      fetchedAt: now(),
      incoming,
    }, provider, counters.providerDiagnostics);
    if (update.status === 'updated') {
      const probed = recordSuccessfulProbe(update.record, quote, now(), cached.record);
      daily = probed.bars.slice(-MAX_CACHED_DAILY_BARS);
      try { await repository.save(probed); } catch { counters.cacheErrors += 1; }
      return buildScanInput(item, quote, daily, provider);
    }
    daily = (await fetchProviderDaily(item, quote, provider, signal, '2000-01-01', counters.providerDiagnostics, providerHealth, attemptScope))
      .slice(-MAX_CACHED_DAILY_BARS);
  } else {
    counters.cacheMisses += 1;
    daily = (await fetchProviderDaily(item, quote, provider, signal, '2000-01-01', counters.providerDiagnostics, providerHealth, attemptScope))
      .slice(-MAX_CACHED_DAILY_BARS);
  }
  if (signal.aborted) throw new Error('ETF 扫描已取消');
  if (daily.length > 0) {
    try {
      await repository.save(createHistoryCacheRecord({
        identity,
        fetchedAt: now(),
        bars: daily,
      }));
    } catch {
      counters.cacheErrors += 1;
    }
  }
  return buildScanInput(item, quote, daily, provider);
}

async function fetchPrimaryOrFallbackScanInput(
  item: ScanUniverseItem,
  signal: AbortSignal,
  requirements?: HistoryDepthRequirements,
  providerHealth?: ProviderHealthState,
): Promise<ScanInputRow> {
  const quote = await loadTrustedScanQuote(item, signal);
  return loadFastestSufficientHistory(
    quote,
    requirements,
    signal,
    async (historySignal) => {
      const daily = await fetchEastmoneyEtfDailyHistory(item.code, item.exchange, historySignal);
      return buildScanInput(item, quote, daily, '东方财富');
    },
    (historySignal) => loadFallbackHistory(
      item, quote, requirements, historySignal, undefined, undefined, undefined, undefined, undefined, providerHealth,
    ),
    providerHealth,
  );
}

const SHANGHAI_DATE_TIME_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function shanghaiDateTime(value: string): { date: string; time: string } | undefined {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return undefined;
  const parts = SHANGHAI_DATE_TIME_FORMATTER.formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${get('hour')}:${get('minute')}:${get('second')}`,
  };
}

type CalendarDayState = 'trading' | 'non-trading' | 'unknown';

function calendarDayState(date: string, exchange: HistoryCacheRecord['exchange']): CalendarDayState {
  const status = isTradingDay(date, calendarForExchange(exchange));
  if (status === true) return 'trading';
  if (status === false) return 'non-trading';
  return 'unknown';
}

/** True only when every calendar day strictly between start and end is a verified non-trading day. */
function onlyNonTradingDaysBetween(
  startDate: string,
  endDate: string,
  exchange: HistoryCacheRecord['exchange'],
): boolean {
  const start = parseIsoDateDay(startDate);
  const end = parseIsoDateDay(endDate);
  if (start === undefined || end === undefined || end < start) return false;
  const calendar = calendarForExchange(exchange);
  for (let day = start + 1; day < end; day += 1) {
    if (isTradingDay(formatIsoDateDay(day), calendar) !== false) return false;
  }
  return true;
}

/**
 * A timestamp at or after the quote session's close proves the quoted snapshot
 * covers that session. Later non-trading dates (weekend or official holiday) are
 * valid at any time; a later trading date is valid only in the verified pre-open
 * window, because after 09:30 that snapshot could hide a new trading session.
 */
function isTimestampAfterQuoteClose(
  timestamp: { date: string; time: string },
  quoteTradingDate: string,
  exchange: HistoryCacheRecord['exchange'],
): boolean {
  const quoteDay = parseIsoDateDay(quoteTradingDate);
  const timestampDay = parseIsoDateDay(timestamp.date);
  if (quoteDay === undefined || timestampDay === undefined || timestampDay < quoteDay) return false;
  if (timestampDay === quoteDay) return timestamp.time >= '15:00:00';
  if (!onlyNonTradingDaysBetween(quoteTradingDate, timestamp.date, exchange)) return false;
  const state = calendarDayState(timestamp.date, exchange);
  if (state === 'non-trading') return true;
  return state === 'trading' && timestamp.time < '09:30:00';
}

/**
 * A completed history cache is reusable while it covers the quote's confirmed
 * session. Before close, the previous confirmed session remains valid only when
 * no trading day was missed; after close, the quoted session bar must be present
 * and fetched at/after close. Non-trading days from the exchange calendar never
 * invalidate a cache fetched after the session close on their own.
 */
export function isHistoryCacheFreshForQuote(record: HistoryCacheRecord, quote: Pick<ScanQuote, 'tradingDate' | 'quotedAt'>): boolean {
  const tradingDate = quote.tradingDate;
  if (!tradingDate) return false;
  const quoted = quote.quotedAt?.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})/);
  if (!quoted || quoted[1] !== tradingDate || record.historyComplete === false) return false;

  const fetched = shanghaiDateTime(record.fetchedAt);
  if (!fetched || record.lastBarDate > tradingDate) return false;

  if (fetched.date > tradingDate) {
    return record.lastBarDate === tradingDate
      && isTimestampAfterQuoteClose(fetched, tradingDate, record.exchange);
  }

  // Before close, the confirmed cache from the preceding session is still valid:
  // buildPeriodSnapshot excludes today's unfinished daily bar. Calendar holidays
  // (including multi-day closures) must not be mistaken for missed trading days.
  if (quoted[2] < '15:00:00') {
    if (record.lastBarDate === tradingDate) return true;
    return calendarDayState(tradingDate, record.exchange) === 'trading'
      && onlyNonTradingDaysBetween(record.lastBarDate, tradingDate, record.exchange);
  }

  // After close, only a same-day cache fetched after 15:00 and containing the
  // confirmed session bar can be reused; next-day variants are handled above.
  return fetched.date === tradingDate
    && fetched.time >= '15:00:00'
    && record.lastBarDate === tradingDate;
}

function isAfterCloseQuote(quote: ScanQuote): boolean {
  const match = quote.quotedAt?.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})/);
  return Boolean(match && match[1] === quote.tradingDate && match[2] >= '15:00:00');
}

function includesQuoteTradingDate(bars: readonly DailyBar[], quote: ScanQuote): boolean {
  return Boolean(quote.tradingDate && bars.some((bar) => bar.date === quote.tradingDate));
}

/**
 * After close, refresh warm complete caches in place through at most one bounded
 * primary increment and one approved fallback provider. A complete primary cache
 * or recent complete probe keeps this bounded warm path; when no strategy-ready
 * cache exists and neither is available, return undefined so loadWithHistoryCache
 * runs the full outer flow, including Eastmoney checkpoint/resume and the
 * BaoStock/Tencent fallback race.
 */
type WarmHistoryCandidate = {
  source: string;
  identity: HistoryCacheIdentity;
  record: HistoryCacheRecord;
  provider?: NoAdjustHistoryProvider;
};

/**
 * A successful probe is independent from the bar-data timestamp. It means the
 * same provider returned a non-empty, overlap-validated series for this ETF on
 * this trading date, even when no newer bar was published yet.
 */
function hasRecentSuccessfulProbe(
  record: HistoryCacheRecord,
  quote: ScanQuote,
  now: string,
): boolean {
  if (!quote.tradingDate || record.historyComplete === false || record.lastBarDate >= quote.tradingDate) {
    return false;
  }
  // Legacy records written by the previous build have no probe fields. Their
  // same-day post-close fetchedAt remains a valid migration fallback.
  const probeAt = record.lastSuccessfulProbeAt ?? record.fetchedAt;
  const probeTradingDate = record.lastSuccessfulProbeTradingDate ?? quote.tradingDate;
  if (probeTradingDate !== quote.tradingDate) return false;
  const probed = shanghaiDateTime(probeAt);
  if (!probed || !isTimestampAfterQuoteClose(probed, quote.tradingDate, record.exchange)) return false;
  const probedAt = Date.parse(probeAt);
  const currentAt = Date.parse(now);
  const age = currentAt - probedAt;
  return Number.isFinite(probedAt)
    && Number.isFinite(currentAt)
    && age >= 0
    && age < WARM_HISTORY_INCREMENTAL_CHECK_COOLDOWN_MS;
}

function recordSuccessfulProbe(
  record: HistoryCacheRecord,
  quote: ScanQuote,
  now: string,
  previous?: HistoryCacheRecord,
): HistoryCacheRecord {
  if (!quote.tradingDate || record.historyComplete === false || record.lastBarDate >= quote.tradingDate) {
    return record;
  }

  const sameBars = previous !== undefined
    && record.bars.length === previous.bars.length
    && record.bars.every((bar, index) =>
      bar.date === previous.bars[index].date && bar.close === previous.bars[index].close,
    );
  const previousProbeIsCompatible = previous?.lastSuccessfulProbeAt !== undefined
    && previous.lastSuccessfulProbeTradingDate !== undefined
    && previous.lastSuccessfulProbeTradingDate >= record.lastBarDate;

  // A no-new-bar overlap check updates only the probe checkpoint. The history
  // fetchedAt remains the time the bar data itself was last acquired and written.
  // Retain an existing newer probe so an older concurrent completion cannot regress it.
  const checkpointBase: HistoryCacheRecord = {
    ...record,
    ...(sameBars && previous ? { fetchedAt: previous.fetchedAt } : {}),
    ...(previousProbeIsCompatible && previous
      ? {
          lastSuccessfulProbeAt: previous.lastSuccessfulProbeAt,
          lastSuccessfulProbeTradingDate: previous.lastSuccessfulProbeTradingDate,
        }
      : {}),
  };
  return withSuccessfulHistoryProbe(checkpointBase, now, quote.tradingDate);
}

function rankWarmHistoryCandidates(
  candidates: readonly WarmHistoryCandidate[],
  sufficientCandidates: readonly WarmHistoryCandidate[],
  quote: ScanQuote,
  requirements?: HistoryDepthRequirements,
): WarmHistoryCandidate | undefined {
  const ranked = [...(sufficientCandidates.length ? sufficientCandidates : candidates)];
  ranked.sort((left, right) =>
    compareEtfHistoryCandidates(left.record.bars, right.record.bars, quote, requirements)
    || right.record.lastBarDate.localeCompare(left.record.lastBarDate),
  );
  return ranked[0];
}

/**
 * After close, every warm complete cache must be refreshed through one source,
 * even when its history is below the active minBars. Select the first complete
 * same-source cache that satisfies the active periods; when none does, select
 * the deepest complete cache so the row can still be reported honestly as
 * insufficient. Only that candidate is updated, with at most one controlled
 * alternative after a failed increment. No multi-provider race and no full
 * history refetch is allowed, and a stale series never fabricates the quote date.
 */
async function refreshWarmCacheAfterClose(input: {
  item: ScanUniverseItem;
  quote: ScanQuote;
  signal: AbortSignal;
  dependencies: ManualEtfScanDependencies;
  repository: HistoryCacheRepository;
  counters: ManualEtfScanCounters;
  requirements?: HistoryDepthRequirements;
  cached?: HistoryCacheValidation & { valid: true };
  itemCaches: ItemCacheReader;
  identity: HistoryCacheIdentity;
  now: () => string;
  providerHealth?: ProviderHealthState;
  attemptScope: ProviderRequestScope;
}): Promise<ScanInputRow | undefined> {
  const { item, quote, signal, dependencies, repository, counters, requirements, cached, itemCaches, identity, now, providerHealth, attemptScope } = input;
  const limit = (bars: readonly DailyBar[]) => bars.slice(-MAX_CACHED_DAILY_BARS);

  const candidates: WarmHistoryCandidate[] = [];
  if (cached) {
    candidates.push({
      source: '东方财富',
      identity,
      record: cached.record,
    });
  }
  const fallbackCaches = new Map<NoAdjustHistoryProvider, HistoryCacheValidation>();
  for (const provider of noAdjustHistoryProviderOrder(requirements)) {
    const providerIdentity = cacheIdentity(item, provider, FALLBACK_PARSER_VERSION[provider]);
    try {
      const providerCache = await itemCaches.get(providerIdentity);
      fallbackCaches.set(provider, providerCache);
      if (providerCache.valid && providerCache.record.historyComplete) {
        candidates.push({
          source: provider,
          identity: providerIdentity,
          record: providerCache.record,
          provider,
        });
      }
    } catch {
      counters.cacheErrors += 1;
    }
  }

  const updateCandidate = async (candidate: WarmHistoryCandidate): Promise<DailyBar[] | undefined> => {
    if (hasRecentSuccessfulProbeWithDiagnostics(candidate.record, quote, now(), candidate.provider ?? '东方财富', counters.providerDiagnostics)) {
      counters.cacheHits += 1;
      return limit(candidate.record.bars);
    }
    try {
      const startDate = historyIncrementalStartDate(candidate.record.lastBarDate);
      const incoming = candidate.provider
        ? await fetchProviderDaily(item, quote, candidate.provider, signal, startDate, counters.providerDiagnostics, providerHealth, attemptScope)
        : await runScopedProviderRequest(
            attemptScope, eastmoneyIncrementalRequestKey(startDate), signal,
            () => runProviderWithHealth('东方财富', providerHealth, () =>
              observeProviderHistory('东方财富', counters.providerDiagnostics, () =>
                dependencies.loadDailyHistory!(item, signal, startDate), signal)));
      if (signal.aborted) throw new Error('ETF 扫描已取消');
      const update = updateHistoryCacheRecordWithDiagnostics({
        existing: candidate.record,
        identity: candidate.identity,
        fetchedAt: now(),
        incoming,
      }, candidate.provider ?? '东方财富', counters.providerDiagnostics);
      if (update.status !== 'updated') {
        counters.cacheMisses += 1;
        return undefined;
      }
      const probed = recordSuccessfulProbe(update.record, quote, now(), candidate.record);
      const daily = limit(probed.bars);
      try { await repository.save(probed); } catch { counters.cacheErrors += 1; }
      counters.cacheHits += 1;
      return daily;
    } catch (error) {
      if (signal.aborted) throw new Error('ETF 扫描已取消');
      counters.cacheMisses += 1;
      return undefined;
    }
  };

  const sufficientCandidates = candidates.filter((candidate) =>
    hasSufficientEtfScanHistory(candidate.record.bars, quote, requirements),
  );
  const freshSufficient = sufficientCandidates.find((candidate) =>
    isHistoryCacheFreshForQuote(candidate.record, quote),
  );
  if (freshSufficient) {
    counters.cacheHits += 1;
    return buildScanInput(item, quote, freshSufficient.record.bars, freshSufficient.source);
  }

  // If every sufficiently deep candidate belongs to a provider that this scan
  // has already tripped (Eastmoney TLS / BaoStock blacklist), its incremental
  // update cannot succeed. Prefer an already-fresh candidate from a healthy
  // provider instead of issuing a doomed request and a no-op cache write.
  const healthySufficient = sufficientCandidates.filter((candidate) =>
    !providerHealth?.has(candidate.provider ?? '东方财富'));
  if (healthySufficient.length === 0) {
    const freshAny = candidates.find((candidate) =>
      isHistoryCacheFreshForQuote(candidate.record, quote)
        && hasRequiredEtfProductionStrategyHistory(candidate.record.bars, quote),
    );
    if (freshAny) {
      counters.cacheHits += 1;
      return buildScanInput(item, quote, freshAny.record.bars, freshAny.source);
    }
  }
  if (sufficientCandidates.length === 0) {
    const freshAny = candidates.find((candidate) =>
      isHistoryCacheFreshForQuote(candidate.record, quote)
        && hasRequiredEtfProductionStrategyHistory(candidate.record.bars, quote),
    );
    if (freshAny) {
      counters.cacheHits += 1;
      return buildScanInput(item, quote, freshAny.record.bars, freshAny.source);
    }
  }

  if (candidates.length === 0) return undefined;

  const hasStrategyReadyCache = candidates.some((candidate) =>
    hasRequiredEtfProductionStrategyHistory(candidate.record.bars, quote),
  );
  const hasCompletePrimaryCache = cached?.record.historyComplete === true;
  const hasRecentCompleteProbeCandidate = candidates.some((candidate) =>
    hasRecentSuccessfulProbe(candidate.record, quote, now())
      && hasCompleteEtfProductionStrategyWindow(candidate.record.bars),
  );
  if (!hasStrategyReadyCache && !hasCompletePrimaryCache && !hasRecentCompleteProbeCandidate) {
    // No warm source can execute the wired strategies and there is no complete
    // primary cache or recent complete probe to refresh in place. Let
    // loadWithHistoryCache continue to its single full race, which includes the
    // Eastmoney checkpoint/resume path as well as BaoStock and Tencent.
    return undefined;
  }

  const selected = rankWarmHistoryCandidates(candidates, sufficientCandidates, quote, requirements)!;
  let bestBars = limit(selected.record.bars);
  let bestSource = selected.source;

  const selectedDaily = await updateCandidate(selected);
  if (selectedDaily) {
    if (includesQuoteTradingDate(selectedDaily, quote)) {
      return buildScanInput(item, quote, selectedDaily, selected.source);
    }
    bestBars = selectedDaily;
    bestSource = selected.source;
  }

  const alternative = candidates.find((candidate) => candidate !== selected
    && hasSufficientEtfScanHistory(candidate.record.bars, quote, requirements))
    ?? candidates.find((candidate) => candidate !== selected
      && hasRequiredEtfProductionStrategyHistory(candidate.record.bars, quote))
    ?? (hasStrategyReadyCache ? undefined : candidates.find((candidate) => candidate !== selected));
  if (alternative) {
    const alternativeDaily = await updateCandidate(alternative);
    if (alternativeDaily) {
      if (includesQuoteTradingDate(alternativeDaily, quote)) {
        return buildScanInput(item, quote, alternativeDaily, alternative.source);
      }
      if ((alternativeDaily.at(-1)?.date ?? '') >= (bestBars.at(-1)?.date ?? '')) {
        bestBars = alternativeDaily;
        bestSource = alternative.source;
      }
    }
  }

  // A warm Eastmoney cache may be the only completed source for this ETF. Once
  // the scan proves the Eastmoney history transport is unavailable, do not return
  // that stale cache as the only candidate: run the existing whole-provider
  // fallback against Tencent / BaoStock, preserving their single-source caches.
  if (providerHealth?.has('东方财富')) {
    try {
      return await loadFallbackHistory(
        item, quote, requirements, signal, repository, counters, undefined, now, fallbackCaches, providerHealth, attemptScope,
      );
    } catch (error) {
      if (signal.aborted) throw new Error('ETF 扫描已取消');
      // Preserve the original stale row if every admitted fallback is unavailable.
    }
  }

  return buildScanInput(item, quote, bestBars, bestSource);
}

function loadInputWithProviderHealth(
  dependencies: ManualEtfScanDependencies,
  item: ScanUniverseItem,
  signal: AbortSignal,
  requirements: HistoryDepthRequirements | undefined,
  providerHealth: ProviderHealthState | undefined,
): Promise<ScanInputRow> {
  // Keep the historical three-argument call unless an outage was actually
  // observed; this preserves the dependency contract for custom callers.
  return providerHealth && providerHealth.size > 0
    ? dependencies.loadInput(item, signal, requirements, providerHealth)
    : dependencies.loadInput(item, signal, requirements);
}

async function loadWithHistoryCache(
  item: ScanUniverseItem,
  signal: AbortSignal,
  dependencies: ManualEtfScanDependencies,
  repository: HistoryCacheRepository,
  counters: ManualEtfScanCounters,
  requirements?: HistoryDepthRequirements,
  prefetchedQuote?: EastmoneyEtfScanQuote,
  coldProvider?: ColdHistoryProvider,
  providerHealth?: ProviderHealthState,
  quoteScope?: QuoteResolutionScope,
  attemptScope?: ProviderRequestScope,
  prefetchedPrimary?: HistoryCacheValidation,
  cacheManifest?: HistoryCacheManifest,
  prefetchedFallbacks?: FallbackCachePrefetchLoader,
): Promise<ScanInputRow> {
  attemptScope ??= createProviderRequestScope();
  const itemCaches = createItemCacheReader(repository, item, prefetchedFallbacks);
  const identity = cacheIdentity(item);
  let cached: HistoryCacheValidation;
  if (coldProvider && coldProvider !== '东方财富') {
    // A cold fallback cohort needs only its assigned provider's cache record.
    cached = { valid: false, reason: 'cache_missing' };
  } else if (prefetchedPrimary) {
    cached = prefetchedPrimary;
  } else {
    try {
      cached = await itemCaches.get(identity);
    } catch {
      counters.cacheErrors += 1;
      if (signal.aborted) throw new Error('ETF 扫描已取消');
      // A single-record cache read failure degrades to a cache miss so the scan
      // keeps using the shared quote scope, scoped provider requests and the
      // normal fallback chain instead of bypassing them through loadInput.
      cached = { valid: false, reason: 'cache_read_error' };
    }
  }
  if (signal.aborted) throw new Error('ETF 扫描已取消');

  let quote: ScanQuote;
  if (prefetchedQuote) {
    quote = eastmoneyQuoteContext(prefetchedQuote);
  } else {
    quote = await resolveItemScanQuote(item, signal, dependencies, quoteScope);
  }

  const now = dependencies.now ?? (() => new Date().toISOString());
  const loadEastmoney = async (historySignal: AbortSignal): Promise<ScanInputRow> => {
    if (cached.valid && cached.record.historyComplete
      && hasRecentSuccessfulProbeWithDiagnostics(cached.record, quote, now(), '东方财富', counters.providerDiagnostics)) {
      counters.cacheHits += 1;
      return buildScanInput(item, quote, cached.record.bars, '东方财富');
    }
    const persistCheckpoint = async (checkpoint: EastmoneyEtfDailyHistoryCheckpoint) => {
      if (!checkpoint.bars.length) return;
      try {
        await repository.save(createHistoryCacheRecord({
          identity,
          fetchedAt: now(),
          bars: checkpoint.bars.slice(-MAX_CACHED_DAILY_BARS),
          historyComplete: checkpoint.historyComplete,
          ...(checkpoint.nextPageEnd ? { nextPageEnd: checkpoint.nextPageEnd } : {}),
        }));
      } catch {
        counters.cacheErrors += 1;
      }
    };
    const loadFullHistory = (resume?: { bars: readonly DailyBar[]; nextPageEnd: string }) =>
      runScopedProviderRequest(
        attemptScope, eastmoneyFullRequestKey(resume), historySignal,
        () => runProviderWithHealth('东方财富', providerHealth, () =>
          observeProviderHistory('东方财富', counters.providerDiagnostics, () =>
            dependencies.loadDailyHistory!(item, historySignal, {
              ...(resume ? { resume } : {}),
              onCheckpoint: persistCheckpoint,
            }), historySignal)));

    let daily: DailyBar[];
    let record: HistoryCacheRecord;

    if (cached.valid && !cached.record.historyComplete) {
      counters.cacheHits += 1;
      daily = await loadFullHistory({ bars: cached.record.bars, nextPageEnd: cached.record.nextPageEnd! });
      record = createHistoryCacheRecord({
        identity,
        fetchedAt: now(),
        bars: daily.slice(-MAX_CACHED_DAILY_BARS),
      });
    } else if (cached.valid) {
      const incrementalStart = historyIncrementalStartDate(cached.record.lastBarDate);
      const incoming = await runScopedProviderRequest(
        attemptScope, eastmoneyIncrementalRequestKey(incrementalStart), historySignal,
        () => runProviderWithHealth('东方财富', providerHealth, () =>
          observeProviderHistory('东方财富', counters.providerDiagnostics, () =>
            dependencies.loadDailyHistory!(item, historySignal, incrementalStart), historySignal)));
      if (historySignal.aborted) throw new Error('ETF 扫描已取消');
      const update = updateHistoryCacheRecordWithDiagnostics({
        existing: cached.record,
        identity,
        fetchedAt: now(),
        incoming,
      }, '东方财富', counters.providerDiagnostics);
      if (update.status === 'updated') {
        record = recordSuccessfulProbe(update.record, quote, now(), cached.record);
        daily = record.bars.slice(-MAX_CACHED_DAILY_BARS);
        counters.cacheHits += 1;
      } else {
        counters.cacheMisses += 1;
        daily = await loadFullHistory();
        record = createHistoryCacheRecord({
          identity,
          fetchedAt: now(),
          bars: daily.slice(-MAX_CACHED_DAILY_BARS),
        });
      }
    } else {
      counters.cacheMisses += 1;
      daily = await loadFullHistory();
      record = createHistoryCacheRecord({
        identity,
        fetchedAt: now(),
        bars: daily.slice(-MAX_CACHED_DAILY_BARS),
      });
    }

    if (historySignal.aborted) throw new Error('ETF 扫描已取消');
    try { await repository.save(record); } catch { counters.cacheErrors += 1; }
    return buildScanInput(item, quote, daily, '东方财富');
  };

  // A cold item was assigned exactly one first-round provider by the scan-level
  // planner. Never start a sibling provider for the same ETF here.
  if (coldProvider) {
    if (coldProvider === '东方财富') return await loadEastmoney(signal);
    return loadColdProviderHistory(item, quote, coldProvider, signal, repository, counters, now, itemCaches, providerHealth, attemptScope);
  }

  // Warm caches should not trigger the old three-provider race on every refresh.
  // After close, every complete warm cache in any provider is eligible: the primary
  // cache may be missing or incomplete while a fallback provider already holds the
  // confirmed same-day series. Only when no provider has a complete cache do we keep
  // the cold/incomplete checkpoint/resume and race path.
  if (isAfterCloseQuote(quote)) {
    if (cached.valid && cached.record.historyComplete
      && isHistoryCacheFreshForQuote(cached.record, quote)
      && (!hasCompleteFallbackHistoryCache(item, cacheManifest)
        || hasSufficientEtfScanHistory(cached.record.bars, quote, requirements))) {
      counters.cacheHits += 1;
      return buildScanInput(item, quote, cached.record.bars, '东方财富');
    }
    const refreshed = await refreshWarmCacheAfterClose({
      item,
      quote,
      signal,
      dependencies,
      repository,
      counters,
      requirements,
      ...(cached.valid && cached.record.historyComplete ? { cached } : {}),
      itemCaches,
      identity,
      now,
      providerHealth,
      attemptScope,
    });
    if (refreshed) return refreshed;
  } else if (cached.valid && cached.record.historyComplete) {
    if (hasSufficientEtfScanHistory(cached.record.bars, quote, requirements)) {
      if (isHistoryCacheFreshForQuote(cached.record, quote)) {
        counters.cacheHits += 1;
        return buildScanInput(item, quote, cached.record.bars, '东方财富');
      }
      try {
        return await loadEastmoney(signal);
      } catch (error) {
        if (signal.aborted) throw new Error('ETF 扫描已取消');
        // If the primary cache cannot be incrementally validated, continue with the
        // existing single-provider fallback identities rather than mixing any bars.
      }
    }
  }

  const preloadedFallbackCaches = new Map<NoAdjustHistoryProvider, HistoryCacheValidation>();
  let precedingCacheMisses = 0;
  let precedingCacheErrors = 0;
  type CompleteHistoryCacheCandidate = {
    source: string;
    identity: HistoryCacheIdentity;
    record: HistoryCacheRecord;
    provider?: NoAdjustHistoryProvider;
  };
  const completeCandidates: CompleteHistoryCacheCandidate[] = [];
  let allProviderCachesComplete = false;
  let allProviderCachesFresh = false;
  if (cached.valid) {
    allProviderCachesComplete = cached.record.historyComplete;
    allProviderCachesFresh = cached.record.historyComplete
      && isHistoryCacheFreshForQuote(cached.record, quote);
    if (cached.record.historyComplete) {
      completeCandidates.push({ source: '东方财富', identity, record: cached.record });
    }
  }

  const fallbackProviders = noAdjustHistoryProviderOrder(requirements);
  const fallbackCaches = new Map<NoAdjustHistoryProvider, HistoryCacheValidation>();
  for (const provider of fallbackProviders) {
    const providerIdentity = cacheIdentity(item, provider, FALLBACK_PARSER_VERSION[provider]);
    let providerCache: HistoryCacheValidation;
    try {
      providerCache = await itemCaches.get(providerIdentity);
    } catch {
      if (signal.aborted) throw new Error('ETF 扫描已取消');
      precedingCacheErrors += 1;
      allProviderCachesComplete = false;
      allProviderCachesFresh = false;
      preloadedFallbackCaches.set(provider, { valid: false, reason: 'cache_read_error' });
      continue;
    }

    fallbackCaches.set(provider, providerCache);
    preloadedFallbackCaches.set(provider, providerCache);
    if (!providerCache.valid) {
      precedingCacheMisses += 1;
      allProviderCachesComplete = false;
      allProviderCachesFresh = false;
      continue;
    }

    if (providerCache.record.historyComplete) {
      completeCandidates.push({
        source: provider,
        identity: providerIdentity,
        record: providerCache.record,
        provider,
      });
    } else {
      allProviderCachesComplete = false;
    }

    const providerCacheFresh = providerCache.record.historyComplete
      && isHistoryCacheFreshForQuote(providerCache.record, quote);
    if (!providerCacheFresh) allProviderCachesFresh = false;
  }

  // A recent successful probe is reused before any provider request, including
  // complete but below-minBars caches and fallback cohorts.
  const recentProbed = completeCandidates.filter((candidate) =>
    hasSufficientEtfScanHistory(candidate.record.bars, quote, requirements)
      && hasRecentSuccessfulProbeWithDiagnostics(candidate.record, quote, now(), candidate.provider ?? '东方财富', counters.providerDiagnostics),
  );
  if (recentProbed.length > 0) {
    recentProbed.sort((left, right) =>
      compareEtfHistoryCandidates(left.record.bars, right.record.bars, quote, requirements),
    );
    const best = recentProbed[0];
    counters.cacheMisses += precedingCacheMisses;
    counters.cacheErrors += precedingCacheErrors;
    counters.cacheHits += 1;
    return buildScanInput(item, quote, best.record.bars, best.source);
  }

  for (const provider of fallbackProviders) {
    const providerCache = fallbackCaches.get(provider);
    if (!providerCache?.valid || !providerCache.record.historyComplete
      || !hasSufficientEtfScanHistory(providerCache.record.bars, quote, requirements)) continue;
    const providerIdentity = cacheIdentity(item, provider, FALLBACK_PARSER_VERSION[provider]);

    if (isHistoryCacheFreshForQuote(providerCache.record, quote)) {
      counters.cacheMisses += precedingCacheMisses;
      counters.cacheErrors += precedingCacheErrors;
      counters.cacheHits += 1;
      return buildScanInput(item, quote, providerCache.record.bars, provider);
    }

    try {
      const incoming = await fetchProviderDaily(
        item, quote, provider, signal, historyIncrementalStartDate(providerCache.record.lastBarDate),
       counters.providerDiagnostics, providerHealth, attemptScope);
      if (signal.aborted) throw new Error('ETF 扫描已取消');
      const updated = updateHistoryCacheRecordWithDiagnostics({
        existing: providerCache.record,
        identity: providerIdentity,
        fetchedAt: now(),
        incoming,
      }, provider, counters.providerDiagnostics);
      const probed = updated.status === 'updated'
        ? recordSuccessfulProbe(updated.record, quote, now(), providerCache.record)
        : createHistoryCacheRecord({
            identity: providerIdentity,
            fetchedAt: now(),
            bars: (await fetchProviderDaily(item, quote, provider, signal, '2000-01-01', counters.providerDiagnostics, providerHealth, attemptScope)).slice(-MAX_CACHED_DAILY_BARS),
          });
      const daily = probed.bars.slice(-MAX_CACHED_DAILY_BARS);
      if (signal.aborted) throw new Error('ETF 扫描已取消');
      try {
        await repository.save(probed);
      } catch {
        counters.cacheErrors += 1;
      }
      counters.cacheMisses += precedingCacheMisses;
      counters.cacheErrors += precedingCacheErrors;
      counters.cacheHits += 1;
      return buildScanInput(item, quote, daily, provider);
    } catch (error) {
      if (signal.aborted) throw new Error('ETF 扫描已取消');
      // A failed incremental proof must not publish stale cache data.
    }
  }

  // Before close, a complete cache fetched for the current session is already the
  // best confirmed series even when it is shallower than the enabled minBars.
  // Reuse the deepest such single-source cache instead of requesting providers
  // that cannot offer fresher confirmed data. Cross-provider splicing stays banned.
  const freshComplete = completeCandidates.filter((candidate) =>
    isHistoryCacheFreshForQuote(candidate.record, quote)
      && (hasSufficientEtfScanHistory(candidate.record.bars, quote, requirements)
        || hasCompleteOhlcvSeries(candidate.record.bars)),
  );
  if (freshComplete.length > 0) {
    freshComplete.sort((left, right) =>
      compareEtfHistoryCandidates(left.record.bars, right.record.bars, quote, requirements),
    );
    const best = freshComplete[0];
    counters.cacheMisses += precedingCacheMisses;
    counters.cacheErrors += precedingCacheErrors;
    counters.cacheHits += 1;
    return buildScanInput(item, quote, best.record.bars, best.source);
  }

  // Same-day complete caches keep the existing no-network fast path, including
  // cases where every source is shallower than the enabled minBars requirement.
  if (allProviderCachesFresh && completeCandidates.length > 0) {
    const ranked = [...completeCandidates].sort((left, right) =>
      compareEtfHistoryCandidates(left.record.bars, right.record.bars, quote, requirements),
    );
    const best = ranked[0];
    if (best) {
      counters.cacheMisses += precedingCacheMisses;
      counters.cacheErrors += precedingCacheErrors;
      counters.cacheHits += 1;
      return buildScanInput(item, quote, best.record.bars, best.source);
    }
  }

  // Across trading dates, do not redownload three shallow histories when all
  // three provider caches are complete and one cache dominates every other
  // cache in both bar count and lastBarDate. A missing, incomplete, unreadable,
  // newer, or deeper competing cache disables this shortcut and keeps the
  // original multi-provider race below.
  const everyCandidateInsufficient = completeCandidates.every((candidate) =>
    !hasSufficientTechnicalHistory(candidate.record.bars, quote, requirements),
  );
  const candidateCountComplete = completeCandidates.length === fallbackProviders.length + 1;
  if (!allProviderCachesFresh
    && allProviderCachesComplete
    && candidateCountComplete
    && everyCandidateInsufficient) {
    const ranked = [...completeCandidates].sort(
      (left, right) => compareEtfHistoryCandidates(left.record.bars, right.record.bars, quote, requirements),
    );
    const best = ranked[0];
    const bestDates = new Set(best.record.bars.map((bar) => bar.date));
    const dominates = completeCandidates.every((candidate) =>
      best.record.bars.length >= candidate.record.bars.length
      && best.record.lastBarDate >= candidate.record.lastBarDate
      && candidate.record.bars.every((bar) => bestDates.has(bar.date)),
    );

    if (dominates) {
      if (isHistoryCacheFreshForQuote(best.record, quote)
        || hasRecentSuccessfulProbeWithDiagnostics(best.record, quote, now(), best.provider ?? '东方财富', counters.providerDiagnostics)) {
        counters.cacheMisses += precedingCacheMisses;
        counters.cacheErrors += precedingCacheErrors;
        counters.cacheHits += 1;
        return buildScanInput(item, quote, best.record.bars, best.source);
      }

      try {
        if (!best.provider) {
          // Preserve Eastmoney checkpoint and overlap validation implementation.
          return await loadEastmoney(signal);
        }

        const incoming = await fetchProviderDaily(
          item, quote, best.provider, signal, historyIncrementalStartDate(best.record.lastBarDate),
         counters.providerDiagnostics, providerHealth, attemptScope);
        if (signal.aborted) throw new Error('ETF 扫描已取消');
        const update = updateHistoryCacheRecordWithDiagnostics({
          existing: best.record,
          identity: best.identity,
          fetchedAt: now(),
          incoming,
        }, best.provider ?? '东方财富', counters.providerDiagnostics);
        const probed = update.status === 'updated'
          ? recordSuccessfulProbe(update.record, quote, now(), best.record)
          : createHistoryCacheRecord({
              identity: best.identity,
              fetchedAt: now(),
              bars: (await fetchProviderDaily(item, quote, best.provider, signal, '2000-01-01', counters.providerDiagnostics, providerHealth, attemptScope))
                .slice(-MAX_CACHED_DAILY_BARS),
            });
        const daily = probed.bars.slice(-MAX_CACHED_DAILY_BARS);
        if (signal.aborted) throw new Error('ETF 扫描已取消');
        try {
          await repository.save(probed);
        } catch {
          // The fetched series is still overlap-validated and usable for this scan.
          counters.cacheErrors += 1;
        }
        counters.cacheMisses += precedingCacheMisses;
        counters.cacheErrors += precedingCacheErrors;
        counters.cacheHits += 1;
        return buildScanInput(item, quote, daily, best.provider);
      } catch (error) {
        if (signal.aborted) throw new Error('ETF 扫描已取消');
        // Keep the original full-source race whenever incremental validation fails.
      }
    }
  }

  return loadFastestSufficientHistory(
    quote,
    requirements,
    signal,
    loadEastmoney,
    (historySignal) => loadFallbackHistory(
      item, quote, requirements, historySignal, repository, counters, undefined, now, preloadedFallbackCaches,
      providerHealth, attemptScope,
    ),
    providerHealth,
  );
}

/** Enabled MACD periods and selected scan-level RPS constrain current history depth. */
function requirementsFromFilterConfig(config?: FilterConfig): HistoryDepthRequirements | undefined {
  if (!config) return undefined;
  const rpsSelected = config.strategies?.includes(RPS_STRATEGY_ID) === true;
  const dailyMinimums = [
    ...(config.daily.enabled ? [config.daily.minBars] : []),
    ...(rpsSelected ? [ETF_RPS_POOL_CONFIG.minimumCloseBars] : []),
  ];
  const minimumDailyBars = dailyMinimums.length > 0 ? Math.max(...dailyMinimums) : undefined;
  return {
    ...(minimumDailyBars !== undefined ? { minimumDailyBars } : {}),
    ...(config.weekly.enabled ? { minimumWeeklyBars: config.weekly.minBars } : {}),
    ...(config.monthly.enabled ? { minimumMonthlyBars: config.monthly.minBars } : {}),
  };
}

/** User-triggered ETF scan. History is cached separately from ledger data; no timer or ledger writes. */
export async function runManualEtfScan(
  signal: AbortSignal,
  onProgress: (progress: ManualEtfScanProgress) => void,
  dependencies: ManualEtfScanDependencies = defaultDependencies,
  filterConfig?: FilterConfig,
): Promise<EtfScanSnapshot> {
  if (signal.aborted) throw new Error('ETF 扫描已取消');
  const requirements = requirementsFromFilterConfig(filterConfig);
  const performanceState = dependencies.onPerformance ? createScanPerformanceState() : undefined;
  const performanceStartedAt = performanceState ? monotonicNow() : 0;

  let completed = 0;
  let failed = 0;
  let cacheHits = 0;
  let cacheMisses = 0;
  let cacheErrors = 0;
  const providerDiagnostics = createProviderDiagnostics();
  // One account-level outage map per scan run, shared by cold cohorts, warm-cache
  // increments and the fallback race. It is never persisted and never leaves the call.
  const providerHealth = createProviderHealthState();
  let repository: HistoryCacheRepository | undefined;
  if (dependencies.getHistoryCacheRepository) {
    try {
      repository = createObservedHistoryCacheRepository(
        dependencies.getHistoryCacheRepository(),
        providerDiagnostics,
        performanceState,
      );
    } catch {
      cacheErrors += 1;
    }
  }
  // Start the one-shot cache manifest stream while the official pool and quotes load.
  const manifestStartedAt = performanceState ? monotonicNow() : 0;
  const cacheManifestPromise = repository?.loadManifest?.().catch(() => undefined);

  const universeStartedAt = performanceState ? monotonicNow() : 0;
  const universe = await dependencies.loadUniverse(signal);
  if (performanceState) performanceState.universeMs = monotonicNow() - universeStartedAt;
  const total = universe.rows.length;
  if (total === 0) throw new Error('沪深交易所官方 ETF 池为空，拒绝生成空扫描结果');
  const rpsSelected = filterConfig?.strategies?.includes(RPS_STRATEGY_ID) === true;
  const rpsHistories: Array<EtfRpsScanHistory | undefined> = rpsSelected ? new Array(total) : [];
  let lastProgressEmitAt = Number.NEGATIVE_INFINITY;
  const progress = (options?: { force?: boolean }) => {
    if (performanceState) performanceState.progressRequested += 1;
    const nowMs = monotonicNow();
    const isFinal = completed >= total;
    if (!options?.force && !isFinal && completed !== 1
      && nowMs - lastProgressEmitAt < PROGRESS_MIN_INTERVAL_MS) {
      return;
    }
    lastProgressEmitAt = nowMs;
    if (performanceState) performanceState.progressEmitted += 1;
    const callbackStartedAt = performanceState ? monotonicNow() : 0;
    try {
      onProgress({
        completed, total, failed, cacheHits, cacheMisses, cacheErrors,
        providerDiagnostics: cloneProviderDiagnostics(providerDiagnostics),
      });
    } finally {
      if (performanceState) performanceState.progressOnProgressMs += monotonicNow() - callbackStartedAt;
    }
  };
  progress({ force: true });

  // Quote batches publish trusted rows as soon as each 50-symbol response is
  // validated. Workers can overlap quote acquisition with cache refresh and row
  // calculation instead of waiting for all 1,723 quotes to finish first.
  const prefetchedQuotes = new Map<string, EastmoneyEtfScanQuote>();
  // Per-ETF quote resolutions outside the batch prefetch, shared by Phase 1 and Phase 2.
  const quoteScope: QuoteResolutionScope = new Map();
  const quoteResolvers = new Map<string, (quote: EastmoneyEtfScanQuote | undefined) => void>();
  const quoteReady = new Map<string, Promise<EastmoneyEtfScanQuote | undefined>>();
  let quoteLoadPromise: Promise<void> | undefined;
  if (dependencies.loadQuotes) {
    for (const item of universe.rows) {
      const key = eastmoneyEtfScanQuoteKey(item);
      if (quoteReady.has(key)) continue;
      quoteReady.set(key, new Promise((resolve) => quoteResolvers.set(key, resolve)));
    }
    const publishQuotes: ManualEtfQuoteBatchObserver = (batch, complete = false) => {
      for (const [key, quote] of batch) {
        prefetchedQuotes.set(key, quote);
        quoteResolvers.get(key)?.(quote);
        quoteResolvers.delete(key);
      }
      if (complete) {
        for (const [key, resolve] of quoteResolvers) {
          resolve(prefetchedQuotes.get(key));
          quoteResolvers.delete(key);
        }
      }
    };
    quoteLoadPromise = dependencies.loadQuotes(universe.rows, signal, publishQuotes)
      .then((quotes) => { publishQuotes(quotes, true); })
      .catch(() => {
        // Preserve the previous per-security quote fallback when batch prefetch fails.
        publishQuotes(new Map(), true);
      });
  }

  const cacheManifest = await cacheManifestPromise;
  if (performanceState && cacheManifestPromise) performanceState.manifestMs = monotonicNow() - manifestStartedAt;
  if (signal.aborted) throw new Error('ETF 扫描已取消');
  const planStartedAt = performanceState ? monotonicNow() : 0;
  const coldCohorts = planColdHistoryCohorts(universe.rows, cacheManifest);
  if (performanceState) performanceState.planMs = monotonicNow() - planStartedAt;
  const allRowsCold = universe.rows.length > 0
    && coldCohorts !== undefined
    && coldCohorts.size === universe.rows.length;

  // Compact each ETF to its three-period result inside the bounded worker.
  // Never retain every symbol's full daily array until the slowest symbol finishes.
  // Primary cache reads are batched per bounded chunk; only the current chunk's
  // validated records stay in memory and are released before the next chunk.
  // A fully cold scan has no cached records to batch, so keep one continuous
  // 4-worker queue instead of letting a slow provider stall the next 32-row chunk.
  const results: Array<BatchResult<EtfScanRow>> = [];
  const itemsStartedAt = performanceState ? monotonicNow() : 0;
  for (
    let chunkStart = 0;
    chunkStart < universe.rows.length;
    chunkStart += allRowsCold ? universe.rows.length : PRIMARY_CACHE_READ_CHUNK_SIZE
  ) {
    if (signal.aborted) break;
    const chunkRows = allRowsCold
      ? universe.rows
      : universe.rows.slice(chunkStart, chunkStart + PRIMARY_CACHE_READ_CHUNK_SIZE);
    const primaryIdentities = allRowsCold ? [] : chunkRows.flatMap((item) => {
      const identity = primaryCacheIdentityForItem(
        item,
        coldCohorts?.get(`${item.exchange}:${item.code}`),
      );
      return identity ? [identity] : [];
    });
    // Warm items may consult both fallback provider caches. Only the identities a
    // chunk's items actually request are batch-read and fully validated on demand
    // (deduplicated per chunk); the fresh-primary fast path still never touches
    // fallback records. Cold cohorts keep their assigned-provider-only reads and
    // never request this batch.
    const loadFallbackPrefetch = allRowsCold
      ? undefined
      : createFallbackCachePrefetch(repository, performanceState);
    const prefetchStartedAt = performanceState ? monotonicNow() : 0;
    let primaryPrefetch = allRowsCold
      ? undefined
      : await prefetchCacheValidations(repository, primaryIdentities);
    if (performanceState) performanceState.primaryPrefetchMs += monotonicNow() - prefetchStartedAt;
    if (signal.aborted) break;
    const chunkResults = await mapLimit(
      chunkRows,
      DEFAULT_CONCURRENCY,
      async (item, index, workerSignal) => {
        const itemSignal = workerSignal ?? signal;
        try {
          const quoteKey = eastmoneyEtfScanQuoteKey(item);
          const prefetchedQuote = dependencies.loadQuotes
            ? await quoteReady.get(quoteKey)
            : prefetchedQuotes.get(quoteKey);
          const prefetchedPrimary = primaryPrefetch?.get(
            historyCacheIdentityKey(cacheIdentity(item)),
          );
          const input = repository && (dependencies.loadQuote || prefetchedQuote) && dependencies.loadDailyHistory
            ? await loadWithHistoryCache(item, itemSignal, dependencies, repository, {
                get cacheHits() { return cacheHits; },
                set cacheHits(value: number) { cacheHits = value; },
                get cacheMisses() { return cacheMisses; },
                set cacheMisses(value: number) { cacheMisses = value; },
                get cacheErrors() { return cacheErrors; },
                set cacheErrors(value: number) { cacheErrors = value; },
                providerDiagnostics,
              }, requirements, prefetchedQuote,
                coldCohorts?.get(`${item.exchange}:${item.code}`), providerHealth, quoteScope,
                undefined, prefetchedPrimary, cacheManifest, loadFallbackPrefetch)
            : prefetchedQuote
              ? await (async () => {
                  const quote = eastmoneyQuoteContext(prefetchedQuote);
                  const row = await loadFastestSufficientHistory(
                    quote,
                    requirements,
                    itemSignal,
                    async (historySignal) => {
                      const daily = await fetchEastmoneyEtfDailyHistory(item.code, item.exchange, historySignal);
                      return buildScanInput(item, quote, daily, '东方财富');
                    },
                    (historySignal) => loadFallbackHistory(item, quote, requirements, historySignal, undefined, undefined, undefined, undefined, undefined, providerHealth),
                    providerHealth,
                  );
                  return row;
                })()
              : await loadInputWithProviderHealth(dependencies, item, itemSignal, requirements, providerHealth);

          const enrichedInput = enrichScanInput(item, input);

          // The quote's own date is sufficient for a provisional compact row.
          // A later finalization pass invalidates rows whose date differs from global asOf.
          const row = buildEtfScanRow(enrichedInput, enrichedInput.tradingDate);
          if (rpsSelected) {
            rpsHistories[chunkStart + index] = buildEtfRpsScanHistory(enrichedInput, row);
          }
          return row;
        } catch (error) {
          if (!itemSignal.aborted) failed += 1;
          throw error;
        } finally {
          completed += 1;
          progress();
        }
      },
      signal,
    );
    primaryPrefetch = undefined;
    results.push(...chunkResults);
    if (signal.aborted) break;
  }
  if (performanceState) performanceState.itemsMs = monotonicNow() - itemsStartedAt;

  if (quoteLoadPromise) await quoteLoadPromise;
  if (signal.aborted) throw new Error('ETF 扫描已取消');

  // Phase 2: only cold rows that failed or stayed below minBars are retried, one
  // provider at a time, ordered by measured first-round coverage. A successful or
  // sufficient first round is never requested again.
  const phase2StartedAt = performanceState ? monotonicNow() : 0;
  if (coldCohorts && coldCohorts.size > 0 && repository) {
    const coverage = new Map<ColdHistoryProvider, ProviderCoverage>(
      COLD_HISTORY_PROVIDERS.map((provider) => [provider, {
        provider, assigned: 0, valid: 0, sufficient: 0,
      }]),
    );
    const recordCoverage = (provider: ColdHistoryProvider, row: EtfScanRow | undefined) => {
      const entry = coverage.get(provider);
      if (!entry) return;
      entry.assigned += 1;
      if (row && row.periods.daily.status !== 'unavailable') entry.valid += 1;
      if (row && rowIsSufficient(row, requirements)) entry.sufficient += 1;
    };

    let pending: Array<{ index: number; item: ScanUniverseItem; tried: ColdHistoryProvider[] }> = [];
    for (const [index, item] of universe.rows.entries()) {
      const provider = coldCohorts.get(`${item.exchange}:${item.code}`);
      if (!provider) continue;
      const result = results[index];
      const row = result?.ok ? result.value : undefined;
      recordCoverage(provider, row);
      if (!row || !rowIsSufficient(row, requirements)) {
        pending.push({ index, item, tried: [provider] });
      }
    }

    // Freeze first-round coverage before any fallback attempt. The execution handbook
    // requires every fallback round to be ranked by first-round measured coverage,
    // not by outcomes from earlier fallback rounds.
    const firstRoundCoverage = [...coverage.values()].map((entry) => ({ ...entry }));
    for (const entry of firstRoundCoverage) {
      const diagnostic = providerDiagnostics[entry.provider];
      diagnostic.firstRoundAssigned = entry.assigned;
      diagnostic.firstRoundValid = entry.valid;
      diagnostic.firstRoundSufficient = entry.sufficient;
    }

    for (let round = 0; round < COLD_HISTORY_PROVIDERS.length - 1 && pending.length > 0; round += 1) {
      const retries: Array<{
        index: number; item: ScanUniverseItem; provider: ColdHistoryProvider;
      }> = [];
      for (const entry of pending) {
        const next = rankFallbackProviders(firstRoundCoverage, entry.tried, COLD_HISTORY_PROVIDERS)[0];
        if (!next) continue;
        entry.tried.push(next);
        retries.push({ index: entry.index, item: entry.item, provider: next });
      }
      if (retries.length === 0) break;

      const retryResults = await mapLimit(
        retries,
        PHASE2_FALLBACK_CONCURRENCY,
        async (entry, _index, workerSignal) => {
          try {
            const input = await loadWithHistoryCache(
              entry.item,
              workerSignal ?? signal,
              dependencies,
              repository,
              {
                get cacheHits() { return cacheHits; },
                set cacheHits(value: number) { cacheHits = value; },
                get cacheMisses() { return cacheMisses; },
                set cacheMisses(value: number) { cacheMisses = value; },
                get cacheErrors() { return cacheErrors; },
                set cacheErrors(value: number) { cacheErrors = value; },
              providerDiagnostics,
              },
              requirements,
              prefetchedQuotes?.get(eastmoneyEtfScanQuoteKey(entry.item)),
              entry.provider,
              providerHealth,
              quoteScope,
              undefined, undefined, cacheManifest,
            );
            const enriched = enrichScanInput(entry.item, input);
            const row = buildEtfScanRow(enriched, enriched.tradingDate);
            return {
              index: entry.index,
              provider: entry.provider,
              row,
              rpsHistory: rpsSelected ? buildEtfRpsScanHistory(enriched, row) : undefined,
            };
          } catch {
            return { index: entry.index, provider: entry.provider, row: undefined, rpsHistory: undefined };
          }
        },
        signal,
      );

      for (const result of retryResults) {
        if (!result.ok) continue;
        const retry = result.value;
        const current = results[retry.index];
        const currentRow = current?.ok ? current.value : undefined;
        if (retry.row && rowIsBetter(retry.row, currentRow, requirements)) {
          if (!current?.ok) failed = Math.max(0, failed - 1);
          results[retry.index] = { ok: true, value: retry.row };
          if (rpsSelected) rpsHistories[retry.index] = retry.rpsHistory;
        }
      }
      pending = pending.filter((entry) => {
        const result = results[entry.index];
        return !result.ok || !rowIsSufficient(result.value, requirements);
      });
    }
    progress();
  }
  if (performanceState) performanceState.phase2Ms = monotonicNow() - phase2StartedAt;

  const finalizeStartedAt = performanceState ? monotonicNow() : 0;
  const sourceDates = results.flatMap((result) =>
    result.ok && result.value.tradingDate ? [result.value.tradingDate] : [],
  ).sort();
  const asOf = sourceDates.at(-1);
  if (!asOf) {
    const details = results.map((result, index) =>
      universe.rows[index].code + ': ' + (result.ok ? '缺少源端交易日期' : errorMessage(result.error)),
    ).slice(0, 8);
    throw new Error('ETF 行情全部不可用：' + details.join('；'));
  }

  const rows = results.map((result, index) => {
    if (!result.ok) {
      const item = universe.rows[index];
      const row = buildEtfScanRow({
        code: item.code,
        name: item.name,
        exchange: item.exchange,
        assetClass: item.assetClass,
        marketScope: item.marketScope,
        instrumentStatus: item.instrumentStatus,
        ...(item.benchmark ? { benchmark: item.benchmark } : {}),
        ...(item.classificationSource && typeof item.classificationSource !== 'string' ? { classificationSource: item.classificationSource } : {}),
        ...(item.sourceEvidence ? { sourceEvidence: item.sourceEvidence } : {}),
        daily: [],
      }, asOf);
      row.issues = [errorMessage(result.error)];
      return row;
    }

    const row = result.value;
    if (row.tradingDate && row.tradingDate !== asOf) {
      const reason = '报价交易日期与扫描快照 asOf 不一致，拒绝确认该序列';
      const unavailable = (period: PeriodKey) => ({
        period,
        status: 'unavailable' as const,
        barCount: 0,
        provisional: false,
        historyTail: [],
        reason,
      });
      row.periods = {
        monthly: unavailable('monthly'),
        weekly: unavailable('weekly'),
        daily: unavailable('daily'),
      };
    }
    return row;
  });

  const finalRows = rpsSelected ? applyEtfRpsScanResults(rows, rpsHistories, asOf) : rows;
  const snapshot = buildEtfScanSnapshotFromRows({
    mode: 'confirmed',
    asOf,
    adjustment: 'none',
    rows: finalRows,
  });
  if (performanceState) {
    performanceState.finalizeMs = monotonicNow() - finalizeStartedAt;
    dependencies.onPerformance?.(finishScanPerformance(performanceState, performanceStartedAt));
  }
  return snapshot;
}
