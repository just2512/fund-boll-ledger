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

import {
  P5_FUND_METADATA,
  P5_INDEX_METADATA,
  type P5FundMetadata,
  type P5IndexMetadata,
} from './p5-metadata-map.generated';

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

export interface P5MetadataMaps {
  index: Readonly<Record<string, P5IndexMetadata>>;
  fund: Readonly<Record<string, P5FundMetadata>>;
}

const productionP5Metadata: P5MetadataMaps = {
  index: P5_INDEX_METADATA,
  fund: P5_FUND_METADATA,
};

const INDEX_EVIDENCE_PATH = 'docs/evidence/p5-index-provider/field-completion/coverage_completion.json';
const FX_HEDGED_EVIDENCE_PATH = 'docs/evidence/p5-index-provider/fxhedged-audit-20261230/audit.json';
const FUND_EVIDENCE_PATH = 'docs/evidence/p5-fund-documents/field-extraction/field_extraction.json';
const GROUP_RETURN_TYPES = new Set(['price_return', 'total_return', 'net_total_return']);

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && value !== 'unknown';
}

/**
 * A benchmark can be marked verified only when the generated index metadata
 * carries all six group-key fields from the evidence-backed map:
 * indexProvider, indexCode, indexMethodologyVersion, returnType, currency, fxHedged.
 * Missing / unknown / non-boolean values stay pending; nothing is guessed.
 */
export function hasCompleteVerifiedIndexMetadata(
  indexCode: string | null | undefined,
  indexMetadata: P5IndexMetadata | undefined,
): boolean {
  if (!indexCode || !indexMetadata) return false;
  if (!nonEmptyString(indexMetadata.indexProvider)) return false;
  if (!nonEmptyString(indexMetadata.indexMethodologyVersion)) return false;
  if (typeof indexMetadata.returnType !== 'string' || !GROUP_RETURN_TYPES.has(indexMetadata.returnType)) return false;
  if (!nonEmptyString(indexMetadata.currency)) return false;
  if (typeof indexMetadata.fxHedged !== 'boolean') return false;
  return true;
}

function toScanUniverseItem(row: OfficialEtfListing, metadata: P5MetadataMaps): ScanUniverseItem {
  const sourceUpdatedAt = row.sourceEvidence.responseSnapshotDate;
  const indexCode = row.benchmark.indexCode;
  const indexMetadata = indexCode ? metadata.index[indexCode] : undefined;
  const fundMetadata = metadata.fund[row.code];
  const verified = hasCompleteVerifiedIndexMetadata(indexCode, indexMetadata);
  const evidenceRefs = [
    ...(indexMetadata && indexCode ? [`${INDEX_EVIDENCE_PATH}#${indexCode}`] : []),
    ...(indexMetadata && indexCode && typeof indexMetadata.fxHedged === 'boolean'
      ? [`${FX_HEDGED_EVIDENCE_PATH}#${indexCode}`]
      : []),
    ...(fundMetadata ? [`${FUND_EVIDENCE_PATH}#${row.code}`] : []),
  ];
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
      verification: verified ? 'verified' : 'pending',
      ...(indexCode ? { indexCode } : {}),
      ...(row.benchmark.indexName ? { indexName: row.benchmark.indexName } : {}),
      ...(indexMetadata ?? {}),
      ...(fundMetadata ?? {}),
      evidenceSource: [row.sourceEvidence.endpoint, ...evidenceRefs].join(' | '),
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
  metadata: P5MetadataMaps = productionP5Metadata,
): ScanUniverseItem[] {
  return rows
    .filter((row) => options.includeCurrencyEtfs || row.currencyCategory !== 'money_market')
    .map((row) => toScanUniverseItem(row, metadata));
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
  return rows.map((row) => structuredClone(row));
}

/** Manual-refresh-only official ETF pool; no timers, persistence, or ledger writes. */
export async function fetchOfficialEtfScanUniverse(
  signal: AbortSignal,
  options: OfficialEtfScanUniverseOptions = {},
): Promise<{ rows: ScanUniverseItem[] }> {
  if (signal.aborted) throw new Error('沪深官方 ETF 扫描池获取已取消');

  const includeCurrencyEtfs = options.includeCurrencyEtfs === true;
  const usesProductionSupplementCache = options.szseIndexSupplementCache === undefined;
  const dateParts = shanghaiCalendarDate.formatToParts(new Date());
  const year = dateParts.find((part) => part.type === 'year')?.value;
  const month = dateParts.find((part) => part.type === 'month')?.value;
  const day = dateParts.find((part) => part.type === 'day')?.value;
  if (!year || !month || !day) throw new Error('无法读取上海交易日日期');
  const todayInShanghai = `${year}-${month}-${day}`;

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
