/**
 * SZSE 官方指数代码补充：解析 `fund_etf` 报表的 `nhzs`（拟合指数）并合并进主名单。
 *
 * 纯函数：不请求网络、不写存储。主名单仍以 `1000_lf` 为准；本模块只补
 * benchmark.indexCode / indexName，绝不覆盖名称、分类、上市日期、ETF 类型或
 * sourceEvidence，也不改变 benchmark.verification（保持 pending）。
 */

import type { OfficialEtfListing } from './official-universe';

export const SZSE_INDEX_SUPPLEMENT_SCHEMA_VERSION = 1;

/** 指数代码的保守格式：2–16 位大写字母/数字（覆盖 000300、H30269、CN5082、HSI 等实测形态）。 */
const INDEX_CODE_PATTERN = /^[A-Za-z0-9]{2,16}$/;
const ETF_CODE_PATTERN = /^\d{6}$/;

export interface SzseIndexSupplementEntry {
  /** 六位 ETF 证券代码。 */
  code: string;
  indexCode: string;
  indexName?: string;
}

export interface SzseIndexSupplementCache {
  schemaVersion: 1;
  /** 补充源（fund_etf）的源端快照日期，必须与主名单 1000_lf 的快照日期一致才可使用。 */
  sourceSnapshotDate: string;
  fetchedAt: string;
  entries: SzseIndexSupplementEntry[];
}

/** 生产环境的 IndexedDB app-meta 适配器；测试可注入内存实现。 */
export interface SzseIndexSupplementCacheAdapter {
  load(): Promise<unknown>;
  save(value: unknown): Promise<void>;
}

/**
 * 解析 `nhzs`：首个空格分隔的 token 作为指数代码，其余文本作为指数名称。
 * 空值、空白、HTML 残留或格式异常一律返回 null，绝不抛错。
 */
export function parseSzseIndexLink(raw: string | null | undefined): { indexCode: string; indexName?: string } | null {
  if (typeof raw !== 'string') return null;
  const text = raw.replace(/<[^>]*>/g, ' ').trim();
  if (!text) return null;
  const parts = text.split(/\s+/);
  const indexCode = parts[0];
  if (!INDEX_CODE_PATTERN.test(indexCode)) return null;
  const indexName = parts.slice(1).join(' ').trim();
  return indexName ? { indexCode, indexName } : { indexCode };
}

function isIsoCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * 校验缓存记录。`expectedSnapshotDate` 为主名单源端日期：传入时要求完全一致，
 * 不一致或结构不完整一律返回 null（调用方不得使用旧数据）。
 */
export function validateSzseIndexSupplementCache(
  value: unknown,
  expectedSnapshotDate?: string | null,
): SzseIndexSupplementCache | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== SZSE_INDEX_SUPPLEMENT_SCHEMA_VERSION) return null;
  if (!isIsoCalendarDate(record.sourceSnapshotDate)) return null;
  if (expectedSnapshotDate && record.sourceSnapshotDate !== expectedSnapshotDate) return null;
  if (typeof record.fetchedAt !== 'string' || !record.fetchedAt) return null;
  if (!Array.isArray(record.entries)) return null;

  const entries: SzseIndexSupplementEntry[] = [];
  const seen = new Set<string>();
  for (const item of record.entries) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const entry = item as Record<string, unknown>;
    if (typeof entry.code !== 'string' || !ETF_CODE_PATTERN.test(entry.code)) return null;
    if (typeof entry.indexCode !== 'string' || !INDEX_CODE_PATTERN.test(entry.indexCode)) return null;
    if (seen.has(entry.code)) return null;
    seen.add(entry.code);
    if (entry.indexName !== undefined) {
      if (typeof entry.indexName !== 'string' || !entry.indexName.trim()) return null;
      entries.push({ code: entry.code, indexCode: entry.indexCode, indexName: entry.indexName.trim() });
    } else {
      entries.push({ code: entry.code, indexCode: entry.indexCode });
    }
  }

  return {
    schemaVersion: SZSE_INDEX_SUPPLEMENT_SCHEMA_VERSION,
    sourceSnapshotDate: record.sourceSnapshotDate,
    fetchedAt: record.fetchedAt,
    entries,
  };
}

export interface SzseIndexSupplementMergeResult {
  rows: OfficialEtfListing[];
  /** 已带指数代码或成功补入的 SZSE 行数。 */
  mapped: number;
  /** 未获得指数代码的 SZSE 行数（含 nhzs 为空、解析失败或主名单无此代码）。 */
  missing: number;
}

/**
 * 按六位 ETF 代码合并补充指数代码。只写 benchmark.indexCode / indexName；
 * 主名单的名称、分类、上市日期、ETF 类型与 sourceEvidence 保持不变。
 */
export function mergeSzseIndexSupplement(
  rows: readonly OfficialEtfListing[],
  entries: readonly SzseIndexSupplementEntry[],
): SzseIndexSupplementMergeResult {
  const byCode = new Map(entries.map((entry) => [entry.code, entry]));
  let mapped = 0;
  let missing = 0;
  const merged = rows.map((row) => {
    if (row.exchange !== 'SZSE') return row;
    const entry = byCode.get(row.code);
    if (row.benchmark.indexCode) {
      mapped += 1;
      return row;
    }
    if (!entry) {
      missing += 1;
      return row;
    }
    mapped += 1;
    return {
      ...row,
      benchmark: {
        ...row.benchmark,
        indexCode: entry.indexCode,
        indexName: row.benchmark.indexName ?? entry.indexName ?? null,
      },
    };
  });
  return { rows: merged, mapped, missing };
}
