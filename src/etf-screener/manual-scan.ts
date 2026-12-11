import { fetchEastmoneyEtfUniverse, type EtfUniverseItem } from './eastmoney-universe';
import {
  fetchEastmoneyEtfDailyHistory,
  fetchEastmoneyEtfScanQuote,
  type EastmoneyEtfScanQuote,
  type EastmoneyEtfDailyHistoryCheckpoint,
  type EastmoneyEtfDailyHistoryRequest,
} from './eastmoney-scan-source';
import { mapLimit } from './batch';
import { buildEtfScanSnapshot, type ScanInputRow } from './scan-engine';
import {
  createHistoryCacheRecord,
  type DailyBar,
  type HistoryCacheIdentity,
  type HistoryCacheRecord,
  type HistoryCacheValidation,
} from './history';
import { updateHistoryCacheRecord } from './history-cache-update';
import type { FilterConfig, EtfScanSnapshot } from './types';
import {
  createHistoryCacheRepository,
  createIndexedDbHistoryCacheDriver,
  type HistoryCacheRepository,
} from './history-cache-storage';

import { fetchConfirmedTechnicalHistory, fetchLatestQuote, hasSufficientTechnicalHistory, type HistoryDepthRequirements } from '../market-data';

const CACHE_IDENTITY_SCHEMA_VERSION = 1;
const EASTMONEY_CACHE_PARSER_VERSION = 'eastmoney-kline-v1';
const EASTMONEY_CACHE_PROVIDER = 'eastmoney';
const MAX_CACHED_DAILY_BARS = 2500;

export interface ManualEtfScanProgress {
  completed: number;
  total: number;
  failed: number;
  cacheHits: number;
  cacheMisses: number;
  cacheErrors: number;
}

export interface ManualEtfScanDependencies {
  loadUniverse: (signal: AbortSignal) => Promise<{ rows: EtfUniverseItem[] }>;
  loadInput: (item: EtfUniverseItem, signal: AbortSignal, requirements?: HistoryDepthRequirements) => Promise<ScanInputRow>;
  loadQuote?: (item: EtfUniverseItem, signal: AbortSignal) => Promise<EastmoneyEtfScanQuote>;
  loadDailyHistory?: (item: EtfUniverseItem, signal: AbortSignal, request?: EastmoneyEtfDailyHistoryRequest) => Promise<DailyBar[]>;
  getHistoryCacheRepository?: () => HistoryCacheRepository;
  now?: () => string;
}

const DEFAULT_CONCURRENCY = 4;
let indexedDbHistoryCacheRepository: HistoryCacheRepository | undefined;

function getDefaultHistoryCacheRepository(): HistoryCacheRepository {
  indexedDbHistoryCacheRepository ??= createHistoryCacheRepository(createIndexedDbHistoryCacheDriver());
  return indexedDbHistoryCacheRepository;
}


/**
 * Use one complete no-adjust history series: Eastmoney → BaoStock → Tencent.
 * Baidu is quote-only here because its ETF daily history was measured as forward-adjusted.
 */
async function fetchMultiSourceScanInput(item: EtfUniverseItem, signal: AbortSignal, requirements?: HistoryDepthRequirements): Promise<ScanInputRow> {
  if (signal.aborted) throw new Error('ETF 扫描已取消');
  const request = { code: item.code, market: item.exchange === 'SH' ? '沪市' as const : '深市' as const };
  const quote = await fetchLatestQuote(request, signal);
  const history = await fetchConfirmedTechnicalHistory(request, 'daily', quote, signal, {
    allowBaoStock: true,
    requirements,
  });
  if (signal.aborted) throw new Error('ETF 扫描已取消');
  if (history.validity !== 'VALID') throw new Error(history.reason);
  if (!history.series.source) throw new Error('历史 K 线缺少实际 Provider 来源');
  if (history.series.bars.length === 0) throw new Error('现有行情源未返回可用的已确认日线');
  return {
    code: item.code,
    name: quote.name ?? item.name,
    exchange: item.exchange,
    assetClass: item.assetClass,
    marketScope: item.marketScope,
    instrumentStatus: item.instrumentStatus,
    ...(item.listingDate === 'unknown' ? {} : { listingDate: item.listingDate }),
    daily: history.series.bars.map((bar) => ({ date: bar.date, close: bar.close })),
    historySource: history.series.source,
    quoteSource: quote.source,
    ...(quote.quotedAt ? { quoteTime: quote.quotedAt } : {}),
    ...(quote.tradingDate ? { tradingDate: quote.tradingDate } : {}),
  };
}

const defaultDependencies: ManualEtfScanDependencies = {
  loadUniverse: (signal) => fetchEastmoneyEtfUniverse(signal),
  loadInput: (item, signal, requirements) => fetchMultiSourceScanInput(item, signal, requirements),
  loadQuote: (item, signal) => fetchEastmoneyEtfScanQuote(item.code, item.exchange, signal),
  loadDailyHistory: (item, signal, request) => fetchEastmoneyEtfDailyHistory(item.code, item.exchange, signal, request),
  getHistoryCacheRepository: getDefaultHistoryCacheRepository,
};


function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function cacheIdentity(item: EtfUniverseItem): HistoryCacheIdentity {
  return {
    assetType: 'etf',
    code: item.code,
    exchange: item.exchange,
    provider: EASTMONEY_CACHE_PROVIDER,
    adjustment: 'none',
    timeframe: '1d',
    schemaVersion: CACHE_IDENTITY_SCHEMA_VERSION,
    parserVersion: EASTMONEY_CACHE_PARSER_VERSION,
  };
}

function buildScanInput(
  item: EtfUniverseItem,
  quote: EastmoneyEtfScanQuote,
  daily: readonly DailyBar[],
): ScanInputRow {
  return {
    code: item.code,
    name: quote.name ?? item.name,
    exchange: item.exchange,
    assetClass: item.assetClass,
    marketScope: item.marketScope,
    instrumentStatus: item.instrumentStatus,
    listingDate: item.listingDate === 'unknown' ? undefined : item.listingDate,
    daily,
    historySource: '东方财富',
    quoteSource: '东方财富',
    quoteTime: quote.quoteTime,
    tradingDate: quote.tradingDate,
  };
}

async function loadWithHistoryCache(
  item: EtfUniverseItem,
  signal: AbortSignal,
  dependencies: ManualEtfScanDependencies,
  repository: HistoryCacheRepository,
  counters: { cacheHits: number; cacheMisses: number; cacheErrors: number },
): Promise<ScanInputRow> {
  const identity = cacheIdentity(item);
  let cached: HistoryCacheValidation;
  try {
    cached = await repository.load(identity);
  } catch {
    counters.cacheErrors += 1;
    // Cancellation wins over the cache fallback: do not start new live requests.
    if (signal.aborted) throw new Error('ETF 扫描已取消');
    // Cache I/O is an optimization; a storage fault must not discard a usable live scan.
    return dependencies.loadInput(item, signal);
  }
  if (signal.aborted) throw new Error('ETF 扫描已取消');

  const quote = await dependencies.loadQuote!(item, signal);
  let daily: DailyBar[];
  let record: HistoryCacheRecord;

  const persistCheckpoint = async (checkpoint: EastmoneyEtfDailyHistoryCheckpoint) => {
    if (checkpoint.bars.length === 0) return;
    try {
      await repository.save(createHistoryCacheRecord({
        identity,
        fetchedAt: (dependencies.now ?? (() => new Date().toISOString()))(),
        bars: checkpoint.bars.slice(-MAX_CACHED_DAILY_BARS),
        historyComplete: checkpoint.historyComplete,
        ...(checkpoint.nextPageEnd ? { nextPageEnd: checkpoint.nextPageEnd } : {}),
      }));
    } catch {
      // Cache writes are an optimization; keep the in-memory scan usable.
      counters.cacheErrors += 1;
    }
  };
  const loadFullHistory = (resume?: { bars: readonly DailyBar[]; nextPageEnd: string }) =>
    dependencies.loadDailyHistory!(item, signal, {
      ...(resume ? { resume } : {}),
      onCheckpoint: persistCheckpoint,
    });

  if (cached.valid && !cached.record.historyComplete) {
    // Resume the same provider/adjustment history at the last verified older-page cursor.
    counters.cacheHits += 1;
    daily = await loadFullHistory({
      bars: cached.record.bars,
      nextPageEnd: cached.record.nextPageEnd!,
    });
    record = createHistoryCacheRecord({
      identity,
      fetchedAt: (dependencies.now ?? (() => new Date().toISOString()))(),
      bars: daily.slice(-MAX_CACHED_DAILY_BARS),
    });
  } else if (cached.valid) {
    const incoming = await dependencies.loadDailyHistory!(item, signal, cached.record.lastBarDate);
    if (signal.aborted) throw new Error('ETF 扫描已取消');
    const update = updateHistoryCacheRecord({
      existing: cached.record,
      identity,
      fetchedAt: (dependencies.now ?? (() => new Date().toISOString()))(),
      incoming,
    });
    if (update.status === 'updated') {
      daily = update.record.bars.slice(-MAX_CACHED_DAILY_BARS);
      record = createHistoryCacheRecord({
        identity,
        fetchedAt: (dependencies.now ?? (() => new Date().toISOString()))(),
        bars: daily,
      });
      counters.cacheHits += 1;
    } else {
      // Overlap changed or disappeared: do not splice. Re-download this ETF in full.
      counters.cacheMisses += 1;
      daily = await loadFullHistory();
      record = createHistoryCacheRecord({
        identity,
        fetchedAt: (dependencies.now ?? (() => new Date().toISOString()))(),
        bars: daily.slice(-MAX_CACHED_DAILY_BARS),
      });
    }
  } else {
    counters.cacheMisses += 1;
    daily = await loadFullHistory();
    record = createHistoryCacheRecord({
      identity,
      fetchedAt: (dependencies.now ?? (() => new Date().toISOString()))(),
      bars: daily.slice(-MAX_CACHED_DAILY_BARS),
    });
  }

  if (signal.aborted) throw new Error('ETF 扫描已取消');
  try {
    await repository.save(record);
  } catch {
    counters.cacheErrors += 1;
    // The current run still uses the validated in-memory history; the next run will refetch.
  }
  return buildScanInput(item, quote, daily);
}

/** User-triggered ETF scan. History is cached separately from ledger data; no timer or ledger writes. */
function requirementsFromFilterConfig(config?: FilterConfig): HistoryDepthRequirements | undefined {
  if (!config) return undefined;
  return {
    ...(config.daily.enabled ? { minimumDailyBars: config.daily.minBars } : {}),
    ...(config.weekly.enabled ? { minimumWeeklyBars: config.weekly.minBars } : {}),
    ...(config.monthly.enabled ? { minimumMonthlyBars: config.monthly.minBars } : {}),
  };
}

export async function runManualEtfScan(
  signal: AbortSignal,
  onProgress: (progress: ManualEtfScanProgress) => void,
  dependencies: ManualEtfScanDependencies = defaultDependencies,
  filterConfig?: FilterConfig,
): Promise<EtfScanSnapshot> {
  if (signal.aborted) throw new Error('ETF 扫描已取消');
  const historyRequirements = requirementsFromFilterConfig(filterConfig);

  const universe = await dependencies.loadUniverse(signal);
  const total = universe.rows.length;
  if (total === 0) throw new Error('东方财富 ETF 池为空，拒绝生成空扫描结果');

  let completed = 0;
  let failed = 0;
  let cacheHits = 0;
  let cacheMisses = 0;
  let cacheErrors = 0;
  let repository: HistoryCacheRepository | undefined;
  if (dependencies.getHistoryCacheRepository) {
    try {
      repository = dependencies.getHistoryCacheRepository();
    } catch {
      cacheErrors += 1;
    }
  }
  const progress = () => onProgress({
    completed, total, failed, cacheHits, cacheMisses, cacheErrors,
  });
  progress();

  const results = await mapLimit(
    universe.rows,
    DEFAULT_CONCURRENCY,
    async (item, _index, workerSignal) => {
      const itemSignal = workerSignal ?? signal;
      try {
        if (repository && dependencies.loadQuote && dependencies.loadDailyHistory) {
          let cachedInput: ScanInputRow;
          try {
            cachedInput = await loadWithHistoryCache(item, itemSignal, dependencies, repository, {
              get cacheHits() { return cacheHits; },
              set cacheHits(value: number) { cacheHits = value; },
              get cacheMisses() { return cacheMisses; },
              set cacheMisses(value: number) { cacheMisses = value; },
              get cacheErrors() { return cacheErrors; },
              set cacheErrors(value: number) { cacheErrors = value; },
            });
          } catch (primaryError) {
            if (itemSignal.aborted) throw new Error('ETF 扫描已取消');
            try {
              // Keep the Eastmoney cache isolated; retry this ETF as a whole via existing providers.
              return await dependencies.loadInput(item, itemSignal, historyRequirements);
            } catch (fallbackError) {
              if (itemSignal.aborted) throw new Error('ETF 扫描已取消');
              throw new Error('东方财富缓存扫描失败：' + errorMessage(primaryError) + '；现有多源回退失败：' + errorMessage(fallbackError));
            }
          }
          if (itemSignal.aborted) throw new Error('ETF 扫描已取消');
          if (!hasSufficientTechnicalHistory(cachedInput.daily, { tradingDate: cachedInput.tradingDate, quotedAt: cachedInput.quoteTime }, historyRequirements)) {
            // A successful but shallow Eastmoney cache is not a usable scan source.
            // Re-fetch this ETF as a whole through the no-adjust provider selector.
            return await dependencies.loadInput(item, itemSignal, historyRequirements);
          }
          return cachedInput;
        }
        return await dependencies.loadInput(item, itemSignal, historyRequirements);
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

  if (signal.aborted) throw new Error('ETF 扫描已取消');

  const sourceDates = results.flatMap((result) =>
    result.ok && result.value.tradingDate ? [result.value.tradingDate] : [],
  ).sort();
  const asOf = sourceDates.at(-1);
  if (!asOf) {
    const details = results.map((result, index) =>
      `${universe.rows[index].code}: ${result.ok ? '缺少源端交易日期' : errorMessage(result.error)}`,
    ).slice(0, 8);
    throw new Error(`ETF 行情全部不可用：${details.join('；')}`);
  }

  const inputs: ScanInputRow[] = results.map((result, index) => {
    const item = universe.rows[index];
    if (result.ok) {
      return {
        ...result.value,
        assetClass: item.assetClass,
        marketScope: item.marketScope,
        instrumentStatus: item.instrumentStatus,
        ...(item.listingDate === 'unknown' ? {} : { listingDate: item.listingDate }),
      };
    }
    return {
      code: item.code,
      name: item.name,
      exchange: item.exchange,
      assetClass: item.assetClass,
      marketScope: item.marketScope,
      instrumentStatus: item.instrumentStatus,
      daily: [],
    };
  });

  const snapshot = buildEtfScanSnapshot({ mode: 'confirmed', asOf, adjustment: 'none', rows: inputs });
  results.forEach((result, index) => {
    if (!result.ok) snapshot.rows[index].issues = [errorMessage(result.error)];
  });
  return snapshot;
}
