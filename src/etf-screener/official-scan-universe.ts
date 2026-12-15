import { fetchOfficialEtfUniverse, type OfficialEtfUniverseOptions } from './official-universe-fetch';
import type { OfficialEtfListing } from './official-universe';
import { loadSzseIndexSupplementCache, saveSzseIndexSupplementCache } from '../storage';
import type { SzseIndexSupplementCacheAdapter } from './szse-index-supplement';
import type {
  EtfAssetClass,
  EtfBenchmarkMetadata,
  EtfClassificationSourceEvidence,
  EtfExchange,
  EtfInstrumentStatus,
  EtfListingSourceEvidence,
  EtfMarketScope,
} from './types';

/**
 * The manual ETF scanner takes its membership from the two exchange-official
 * ETF lists. Eastmoney remains the quote/history provider; its clist is no
 * longer used to decide which official ETFs are eligible to appear in the pool.
 */
export interface ScanUniverseItem {
  code: string;
  name: string;
  exchange: EtfExchange;
  assetClass: EtfAssetClass;
  marketScope: EtfMarketScope;
  listingDate?: string;
  instrumentStatus: EtfInstrumentStatus;
  benchmark?: EtfBenchmarkMetadata;
  classificationSource?: EtfClassificationSourceEvidence | string;
  sourceEvidence?: EtfListingSourceEvidence;
}

function toScanUniverseItem(row: OfficialEtfListing): ScanUniverseItem {
  const sourceUpdatedAt = row.sourceEvidence.responseSnapshotDate;
  return {
    code: row.code,
    name: row.shortName,
    exchange: row.exchange === 'SSE' ? 'SH' : 'SZ',
    assetClass: row.assetClass,
    marketScope: row.marketScope,
    ...(row.listingDate ? { listingDate: row.listingDate } : {}),
    // Official list membership is not proof of active/trading status.
    instrumentStatus: 'unknown',
    benchmark: {
      verification: 'pending',
      ...(row.benchmark.indexCode ? { indexCode: row.benchmark.indexCode } : {}),
      ...(row.benchmark.indexName ? { indexName: row.benchmark.indexName } : {}),
      evidenceSource: row.sourceEvidence.endpoint,
      ...(sourceUpdatedAt ? { sourceUpdatedAt } : {}),
    },
    classificationSource: row.classificationSource,
    sourceEvidence: row.sourceEvidence,
  };
}

/** Exclude money-market ETFs by default on both exchanges, using source classification only. */
export function mapOfficialEtfListingsToScanUniverse(
  rows: readonly OfficialEtfListing[],
  options: { includeCurrencyEtfs?: boolean } = {},
): ScanUniverseItem[] {
  return rows
    .filter((row) => options.includeCurrencyEtfs || row.currencyCategory !== 'money_market')
    .map(toScanUniverseItem);
}

/** app-meta 中的 SZSE 指数补充缓存；同一源端快照日期只抓一次 fund_etf。 */
const productionSzseIndexSupplementCache: SzseIndexSupplementCacheAdapter = {
  load: loadSzseIndexSupplementCache,
  save: saveSzseIndexSupplementCache,
};

export interface OfficialEtfScanUniverseOptions extends OfficialEtfUniverseOptions {}

const shanghaiCalendarDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

interface InMemoryUniverseSnapshot {
  shanghaiDate: string;
  rows: readonly ScanUniverseItem[];
}

// The exchange membership list is stable intraday. Reuse it only within the
// same Shanghai calendar day and only for the production supplement adapter.
// It is deliberately memory-only: app restart or the next Shanghai date forces
// a fresh official read. Technical history and scan results are never cached here.
const sameDayUniverseCache = new Map<boolean, InMemoryUniverseSnapshot>();

function cloneUniverseRows(rows: readonly ScanUniverseItem[]): ScanUniverseItem[] {
  return structuredClone(rows);
}

/** Manual-refresh-only official ETF pool; no timers, persistence, or ledger writes. */
export async function fetchOfficialEtfScanUniverse(
  signal: AbortSignal,
  options: OfficialEtfScanUniverseOptions = {},
): Promise<{ rows: ScanUniverseItem[] }> {
  if (signal.aborted) throw new Error('沪深官方 ETF 扫描池获取已取消');

  const includeCurrencyEtfs = options.includeCurrencyEtfs === true;
  const usesProductionSupplementCache = options.szseIndexSupplementCache === undefined;
  const dateParts = new Map(
    shanghaiCalendarDate.formatToParts(new Date()).map((part) => [part.type, part.value]),
  );
  const todayInShanghai = [
    dateParts.get('year'),
    dateParts.get('month'),
    dateParts.get('day'),
  ].join('-');

  if (usesProductionSupplementCache) {
    const cached = sameDayUniverseCache.get(includeCurrencyEtfs);
    if (cached?.shanghaiDate === todayInShanghai) {
      return { rows: cloneUniverseRows(cached.rows) };
    }
  }

  const snapshot = await fetchOfficialEtfUniverse(signal, undefined, undefined, {
    ...options,
    szseIndexSupplementCache: options.szseIndexSupplementCache ?? productionSzseIndexSupplementCache,
  });
  if (signal.aborted) throw new Error('沪深官方 ETF 扫描池获取已取消');

  const rows = mapOfficialEtfListingsToScanUniverse(snapshot.rows, options);
  if (rows.length === 0) {
    throw new Error('沪深官方 ETF 扫描池为空，拒绝生成空扫描结果');
  }

  if (usesProductionSupplementCache) {
    sameDayUniverseCache.set(includeCurrencyEtfs, {
      shanghaiDate: todayInShanghai,
      rows: cloneUniverseRows(rows),
    });
  }
  return { rows };
}
