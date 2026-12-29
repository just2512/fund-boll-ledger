/** ETF 扫描器 —— 日线历史分段 / 合并 / 重叠 / 缓存键（P2 核心，§5.2 / §5.3 / §5.4）。
 *
 * 纯函数，不请求网络、不写文件。fetch 适配器在 scripts/etf-screener 注入，
 * 这里只负责分页规划、跨页合并、重叠校验与缓存键。
 */

import { formatIsoDateDay, isIsoDate, parseIsoDateDay } from '../iso-date';

export interface DailyBar {
  date: string; // YYYY-MM-DD
  close: number;
  /** Eastmoney f52 open (source unit: price). Optional for close-only fallback/cache. */
  open?: number;
  /** Eastmoney f54 high (source unit: price). */
  high?: number;
  /** Eastmoney f55 low (source unit: price). */
  low?: number;
  /** Eastmoney f56 volume (source unit: hands / 手, 100 shares per hand); never converted here. */
  volume?: number;
  /** Eastmoney f57 amount (source unit: yuan / 元); never converted here. */
  amount?: number;
}

export type OhlcvField = 'open' | 'high' | 'low' | 'volume' | 'amount';
export const OHLCV_FIELDS: readonly OhlcvField[] = ['open', 'high', 'low', 'volume', 'amount'];

/** True only when all five source fields are present and internally valid. */
export function hasCompleteOhlcv(bar: DailyBar): boolean {
  return OHLCV_FIELDS.every((field) => bar[field] !== undefined) && isValidOhlcv(bar);
}

/** A close-only series is valid for legacy MACD, but it is never OHLCV-complete. */
export function hasCompleteOhlcvHistory(bars: readonly DailyBar[]): boolean {
  return bars.length > 0 && bars.every((bar) => hasCompleteOhlcv(bar));
}

function isValidOhlcv(bar: DailyBar): boolean {
  let present = 0;
  for (const field of OHLCV_FIELDS) {
    if (bar[field] !== undefined) present += 1;
  }
  if (present === 0) return true;
  if (present !== OHLCV_FIELDS.length) return false;
  const { open, high, low, volume, amount } = bar;
  if (open === undefined || high === undefined || low === undefined
    || volume === undefined || amount === undefined) return false;
  if (![open, high, low].every((value) => Number.isFinite(value) && value > 0)) return false;
  if (![volume, amount].every((value) => Number.isFinite(value) && value >= 0)) return false;
  if (high < Math.max(open, low, bar.close) || low > Math.min(open, high, bar.close)) return false;
  return true;
}

/** Copy only the declared daily-bar fields, preserving optional OHLCV when present. */
export function copyDailyBar(bar: DailyBar): DailyBar {
  const copy: DailyBar = { date: bar.date, close: bar.close };
  for (const field of OHLCV_FIELDS) {
    if (bar[field] !== undefined) copy[field] = bar[field];
  }
  return copy;
}

function ohlcvDifferences(left: DailyBar, right: DailyBar): OhlcvField[] {
  return OHLCV_FIELDS.filter((field) => left[field] !== right[field]);
}

/** 计算下一页的 end 参数：本页最早一根交易日再向前一天（YYYYMMDD）。
 *  东方财富 push2his 的 end 为含该日的结束边界，返回 lmt 根、含 end 本身。 */
export function nextPageEndFromBars(bars: readonly DailyBar[]): string | null {
  if (bars.length === 0) return null;
  let earliest = bars[0].date;
  for (const bar of bars) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(bar.date)) throw new Error(`无效日期：${bar.date}`);
    const parsed = new Date(bar.date + 'T00:00:00.000Z');
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== bar.date) {
      throw new Error(`无效日期：${bar.date}`);
    }
    if (bar.date < earliest) earliest = bar.date;
  }
  const d = new Date(earliest + 'T00:00:00.000Z');
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

/** 合并多页日线：按日期去重并升序输出。相邻页重叠的那一根 must 收盘价一致，否则抛错
 *  （§5.3 禁止把两个来源 / 两个版本逐根拼接混用）。 */
export function mergeKlinePages(pages: readonly (readonly DailyBar[])[]): DailyBar[] {
  const byDate = new Map<string, DailyBar>();
  for (const page of pages) {
    for (const bar of page) {
      if (!Number.isFinite(bar.close) || bar.close <= 0) throw new Error(`无效收盘价：${bar.date}`);
      if (!isValidOhlcv(bar)) throw new Error(`无效 OHLCV：${bar.date}`);
      const previous = byDate.get(bar.date);
      if (previous !== undefined) {
        if (previous.close !== bar.close) {
          throw new Error(`分页重叠处收盘价冲突：${bar.date}（${previous.close} vs ${bar.close}）`);
        }
        const changed = ohlcvDifferences(previous, bar);
        if (changed.length) throw new Error(`分页重叠处 OHLCV 冲突：${bar.date}（${changed.join(',')}）`);
        continue;
      }
      byDate.set(bar.date, copyDailyBar(bar));
    }
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export interface OverlapChange {
  date: string;
  oldClose: number;
  newClose: number;
  /** Present only when the close is unchanged but OHLCV fields differ. */
  changedFields?: OhlcvField[];
}

/** 重叠校验（§5.4）：existing 与同源 incoming 的共有日期里，收盘价或 OHLCV 变化的样本。
 *  变化原因（修订/复权/源端修正/解析错误）在新来源无解释时由调用方整只重取或标 data_error。 */
export function detectOverlapChanges(
  existing: readonly DailyBar[],
  incoming: readonly DailyBar[],
): OverlapChange[] {
  const incomingByDate = new Map(incoming.map((bar) => [bar.date, bar] as const));
  const changed: OverlapChange[] = [];
  for (const bar of existing) {
    const next = incomingByDate.get(bar.date);
    if (!next) continue;
    if (next.close !== bar.close) {
      changed.push({ date: bar.date, oldClose: bar.close, newClose: next.close });
      continue;
    }
    const changedFields = ohlcvDifferences(bar, next);
    if (changedFields.length) {
      changed.push({ date: bar.date, oldClose: bar.close, newClose: next.close, changedFields });
    }
  }
  return changed;
}

export interface HistoryCacheKeyFields {
  /** v1.2 §C：缓存键至少含资产类型；预留 stock/etf/index，避免跨资产串数据。 */
  assetType: 'stock' | 'etf' | 'index';
  code: string;
  exchange: 'SH' | 'SZ';
  historySource: string;
  adjustment: 'none' | 'qfq' | 'hfq';
  /** v1.2 §C：周期分键。 */
  timeframe: '1d' | '1w' | '1mo';
  schemaVersion: number;
  parserVersion: string;
  lastBarDate: string;
}

/** 缓存键（§5.4 / v1.2 §C）：含 assetType/code/exchange/来源/复权/周期/schema/parser/最新 bar 日期，不能只按 code 命中。 */
export function makeHistoryCacheKey(fields: HistoryCacheKeyFields): string {
  const { assetType, code, exchange, historySource, adjustment, timeframe, schemaVersion, parserVersion, lastBarDate } = fields;
  const parts = [
    assetType, code, exchange, historySource, adjustment, timeframe,
    `v${schemaVersion}`, parserVersion, lastBarDate,
  ];
  if (parts.some((part) => typeof part !== 'string' || part.length === 0 || part.includes('|'))) {
    throw new Error('缓存键字段必须为非空字符串且不能包含分隔符 |');
  }
  if (!['stock', 'etf', 'index'].includes(assetType)) throw new Error('缓存键 assetType 必须为 stock、etf 或 index');
  if (!['SH', 'SZ'].includes(exchange)) throw new Error('缓存键 exchange 必须为 SH 或 SZ');
  if (!['none', 'qfq', 'hfq'].includes(adjustment)) throw new Error('缓存键 adjustment 必须为 none、qfq 或 hfq');
  if (!['1d', '1w', '1mo'].includes(timeframe)) throw new Error('缓存键 timeframe 必须为 1d、1w 或 1mo');
  if (!/^\d{6}$/.test(code)) throw new Error('缓存键 code 必须为六位证券代码');
  if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 1) throw new Error('缓存键 schemaVersion 必须为正整数');
  if (!isIsoDate(lastBarDate)) {
    throw new Error('缓存键 lastBarDate 必须为有效 YYYY-MM-DD 日期');
  }
  return parts.join('|');
}

/** 分页规划（§5.3）：给定目标根数下限与单页上限，返回需要的页数。end 参数由逐页数据驱动，
 *  第一页 end 用 20500101（至今），后续用 nextPageEndFromBars。 */
export function requiredPageCount(minBars: number, maxBarsPerPage: number): number {
  if (!Number.isInteger(minBars) || minBars < 0) throw new Error('minBars 必须为非负整数');
  if (!Number.isInteger(maxBarsPerPage) || maxBarsPerPage <= 0) throw new Error('maxBarsPerPage 必须为正整数');
  return Math.ceil(minBars / maxBarsPerPage);
}
export type CachedDailyBar = DailyBar;
export interface HistoryCacheIdentity {
  assetType: 'stock' | 'etf' | 'index';
  code: string;
  exchange: 'SH' | 'SZ';
  provider: string;
  adjustment: 'none' | 'qfq' | 'hfq';
  timeframe: '1d' | '1w' | '1mo';
  schemaVersion: number;
  parserVersion: string;
}
export interface HistoryCacheRecord extends HistoryCacheIdentity {
  cacheKey: string; fetchedAt: string; barCount: number;
  firstBarDate: string; lastBarDate: string; bars: CachedDailyBar[];
  /** False while a first-time history backfill has more older pages to fetch. */
  historyComplete: boolean;
  /** YYYYMMDD exclusive end cursor for the next older page; only present while incomplete. */
  nextPageEnd?: string;
  /** Last successful same-source overlap validation, even when no newer bar was returned. */
  lastSuccessfulProbeAt?: string;
  /** Trading date whose no-newer-bar state was successfully verified. */
  lastSuccessfulProbeTradingDate?: string;
}
export type HistoryCacheValidation =
  | { valid: true; record: HistoryCacheRecord }
  | { valid: false; reason: string };

function isCacheRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function isCacheDate(value: unknown): value is string {
  return isIsoDate(value);
}
function isPageCursor(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{8}$/.test(value)) return false;
  const iso = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
  return isCacheDate(iso);
}
function assertCacheIdentity(identity: HistoryCacheIdentity): void {
  if (!['stock', 'etf', 'index'].includes(identity.assetType)) throw new Error('无效缓存资产类型');
  if (!/^\d{6}$/.test(identity.code)) throw new Error('缓存证券代码必须为六位数字');
  if (!['SH', 'SZ'].includes(identity.exchange)) throw new Error('无效缓存交易所');
  if (!identity.provider.trim() || identity.provider.includes('|')) throw new Error('缓存 Provider 必须非空且不能包含分隔符 |');
  if (!['none', 'qfq', 'hfq'].includes(identity.adjustment)) throw new Error('无效缓存复权口径');
  if (!['1d', '1w', '1mo'].includes(identity.timeframe)) throw new Error('无效缓存周期');
  if (!Number.isSafeInteger(identity.schemaVersion) || identity.schemaVersion <= 0) throw new Error('缓存 schemaVersion 必须为正整数');
  if (!identity.parserVersion.trim() || identity.parserVersion.includes('|')) throw new Error('缓存 parserVersion 必须非空且不能包含分隔符 |');
}
function cacheManifestKey(identity: HistoryCacheIdentity, lastBarDate: string): string {
  return makeHistoryCacheKey({
    assetType: identity.assetType, code: identity.code, exchange: identity.exchange,
    historySource: identity.provider, adjustment: identity.adjustment, timeframe: identity.timeframe,
    schemaVersion: identity.schemaVersion, parserVersion: identity.parserVersion, lastBarDate,
  });
}
export function createHistoryCacheRecord(args: {
  identity: HistoryCacheIdentity; fetchedAt: string; bars: readonly CachedDailyBar[];
  historyComplete?: boolean; nextPageEnd?: string;
  lastSuccessfulProbeAt?: string; lastSuccessfulProbeTradingDate?: string;
}): HistoryCacheRecord {
  const {
    identity, fetchedAt, bars, historyComplete = true, nextPageEnd,
    lastSuccessfulProbeAt, lastSuccessfulProbeTradingDate,
  } = args;
  assertCacheIdentity(identity);
  const fetched = new Date(fetchedAt);
  if (!Number.isFinite(fetched.getTime()) || fetched.toISOString() !== fetchedAt) throw new Error('缓存 fetchedAt 必须是有效 ISO 8601 时间');
  if (!bars.length) throw new Error('空历史序列不得写入缓存');
  let previous: string | undefined;
  for (const [index, bar] of bars.entries()) {
    if (!isCacheDate(bar.date)) throw new Error(`缓存第 ${index + 1} 根日期无效`);
    if (!Number.isFinite(bar.close) || bar.close <= 0) throw new Error(`缓存第 ${index + 1} 根收盘价无效`);
    if (!isValidOhlcv(bar)) throw new Error(`缓存第 ${index + 1} 根 OHLCV 无效`);
    if (previous !== undefined && bar.date <= previous) throw new Error('缓存日线必须按日期严格升序且不得重复');
    previous = bar.date;
  }
  const firstBarDate = bars[0].date, lastBarDate = bars[bars.length - 1].date;
  if (typeof historyComplete !== 'boolean') throw new Error('缓存 historyComplete 必须为布尔值');
  if (!historyComplete) {
    if (!isPageCursor(nextPageEnd) || nextPageEnd >= firstBarDate.replace(/-/g, '')) {
      throw new Error('未完成历史缓存必须有早于最早缓存 K 线的有效分页游标');
    }
  } else if (nextPageEnd !== undefined) {
    throw new Error('已完成历史缓存不得保留分页游标');
  }
  if ((lastSuccessfulProbeAt === undefined) !== (lastSuccessfulProbeTradingDate === undefined)) {
    throw new Error('成功探测时间与探测交易日必须同时存在');
  }
  if (lastSuccessfulProbeAt !== undefined) {
    const probe = new Date(lastSuccessfulProbeAt);
    if (!Number.isFinite(probe.getTime()) || probe.toISOString() !== lastSuccessfulProbeAt) {
      throw new Error('成功探测时间必须是有效 ISO 8601 时间');
    }
    if (!isCacheDate(lastSuccessfulProbeTradingDate)
      || lastSuccessfulProbeTradingDate < lastBarDate) {
      throw new Error('成功探测交易日必须是有效日期且不得早于最新 K 线日期');
    }
  }
  return {
    ...identity, cacheKey: cacheManifestKey(identity, lastBarDate), fetchedAt,
    barCount: bars.length, firstBarDate, lastBarDate, bars: bars.map(copyDailyBar),
    historyComplete, ...(nextPageEnd ? { nextPageEnd } : {}),
    ...(lastSuccessfulProbeAt !== undefined
      ? { lastSuccessfulProbeAt, lastSuccessfulProbeTradingDate }
      : {}),
  };
}
/** Header fields shared by full cache validation and the lazy preload manifest. */
export interface HistoryCacheHeader {
  historyComplete: boolean;
  lastSuccessfulProbeAt?: string;
  lastSuccessfulProbeTradingDate?: string;
}

export type HistoryCacheHeaderValidation =
  | { valid: true; header: HistoryCacheHeader }
  | { valid: false; reason: string };

/** Lift the identity shape from a raw record without validating it yet. */
export function historyCacheIdentityFromRecord(value: unknown): HistoryCacheIdentity | undefined {
  if (!isCacheRecord(value)) return undefined;
  const record = value as Partial<HistoryCacheRecord>;
  return {
    assetType: record.assetType as HistoryCacheIdentity['assetType'],
    code: record.code as string,
    exchange: record.exchange as HistoryCacheIdentity['exchange'],
    provider: record.provider as string,
    adjustment: record.adjustment as HistoryCacheIdentity['adjustment'],
    timeframe: record.timeframe as HistoryCacheIdentity['timeframe'],
    schemaVersion: record.schemaVersion as number,
    parserVersion: record.parserVersion as string,
  };
}

function validateHistoryCacheHeaderPrefix(
  value: unknown,
  expected: HistoryCacheIdentity,
): { valid: true; bars: unknown[] } | { valid: false; reason: string } {
  try { assertCacheIdentity(expected); } catch { return { valid: false, reason: 'expected_identity_invalid' }; }
  if (!isCacheRecord(value)) return { valid: false, reason: 'record_not_object' };
  const identityFields: (keyof HistoryCacheIdentity)[] = [
    'assetType', 'code', 'exchange', 'provider', 'adjustment', 'timeframe', 'schemaVersion', 'parserVersion',
  ];
  for (const field of identityFields) {
    if (value[field] !== expected[field]) return { valid: false, reason: `identity_mismatch:${field}` };
  }
  if (typeof value.fetchedAt !== 'string') return { valid: false, reason: 'fetched_at_missing' };
  const fetched = new Date(value.fetchedAt);
  if (!Number.isFinite(fetched.getTime()) || fetched.toISOString() !== value.fetchedAt) {
    return { valid: false, reason: 'fetched_at_invalid' };
  }
  if (!Array.isArray(value.bars) || typeof value.barCount !== 'number'
    || !Number.isSafeInteger(value.barCount) || value.barCount <= 0 || value.barCount !== value.bars.length) {
    return { valid: false, reason: 'bar_count_mismatch' };
  }
  return { valid: true, bars: value.bars };
}

function validateHistoryCacheHeaderSuffix(
  value: Record<string, unknown>,
  expected: HistoryCacheIdentity,
  firstBarDate: string,
  lastBarDate: string,
): { valid: true; header: HistoryCacheHeader } | { valid: false; reason: string } {
  if (value.firstBarDate !== firstBarDate || value.lastBarDate !== lastBarDate) {
    return { valid: false, reason: 'date_bounds_mismatch' };
  }
  // Older cache records predate page checkpoints; treat them as completed histories.
  const historyComplete = value.historyComplete === undefined ? true : value.historyComplete;
  if (typeof historyComplete !== 'boolean') return { valid: false, reason: 'history_complete_invalid' };
  if (!historyComplete) {
    if (!isPageCursor(value.nextPageEnd) || value.nextPageEnd >= firstBarDate.replace(/-/g, '')) {
      return { valid: false, reason: 'page_cursor_invalid' };
    }
  } else if (value.nextPageEnd !== undefined) {
    return { valid: false, reason: 'completed_cache_has_page_cursor' };
  }
  const probeAt = value.lastSuccessfulProbeAt;
  const probeDate = value.lastSuccessfulProbeTradingDate;
  if ((probeAt === undefined) !== (probeDate === undefined)) {
    return { valid: false, reason: 'probe_fields_incomplete' };
  }
  if (probeAt !== undefined) {
    if (typeof probeAt !== 'string') return { valid: false, reason: 'probe_at_invalid' };
    const probe = new Date(probeAt);
    if (!Number.isFinite(probe.getTime()) || probe.toISOString() !== probeAt) {
      return { valid: false, reason: 'probe_at_invalid' };
    }
    if (!isCacheDate(probeDate) || probeDate < lastBarDate) {
      return { valid: false, reason: 'probe_date_invalid' };
    }
    const normalizedProbeDate: string = probeDate;
    if (value.cacheKey !== cacheManifestKey(expected, lastBarDate)) {
      return { valid: false, reason: 'cache_key_mismatch' };
    }
    return {
      valid: true,
      header: {
        historyComplete,
        lastSuccessfulProbeAt: probeAt,
        lastSuccessfulProbeTradingDate: normalizedProbeDate,
      },
    };
  }
  if (value.cacheKey !== cacheManifestKey(expected, lastBarDate)) {
    return { valid: false, reason: 'cache_key_mismatch' };
  }
  return { valid: true, header: { historyComplete } };
}

/**
 * Header-only validation for preload planning. This is the single owner of
 * identity/timestamp/row-count/date-bounds/page-cursor/probe/cache-key rules;
 * it validates the header plus the first/last bar dates but deliberately does
 * not walk every bar. Callers must still run validateHistoryCacheRecord before
 * using a series, which rejects corrupt inner bars.
 */
export function validateHistoryCacheHeader(
  value: unknown,
  expected: HistoryCacheIdentity,
): HistoryCacheHeaderValidation {
  const prefix = validateHistoryCacheHeaderPrefix(value, expected);
  if (!prefix.valid) return prefix;
  const bars = prefix.bars;
  const firstRaw = bars[0] as unknown;
  if (!isCacheRecord(firstRaw) || !isCacheDate(firstRaw.date)) {
    return { valid: false, reason: 'bar_invalid:0' };
  }
  const lastIndex = bars.length - 1;
  const lastRaw = bars[lastIndex] as unknown;
  if (!isCacheRecord(lastRaw) || !isCacheDate(lastRaw.date)) {
    return { valid: false, reason: `bar_invalid:${lastIndex}` };
  }
  const suffix = validateHistoryCacheHeaderSuffix(
    value as Record<string, unknown>,
    expected,
    firstRaw.date,
    lastRaw.date,
  );
  if (!suffix.valid) return suffix;
  return { valid: true, header: suffix.header };
}

/** Manifest validation is mandatory on both reads and writes; invalid legacy data is never reused. */
export function validateHistoryCacheRecord(value: unknown, expected: HistoryCacheIdentity): HistoryCacheValidation {
  const prefix = validateHistoryCacheHeaderPrefix(value, expected);
  if (!prefix.valid) return { valid: false, reason: prefix.reason };
  const rawBars = prefix.bars;
  let previous: string | undefined;
  for (const [index, bar] of rawBars.entries()) {
    if (!isCacheRecord(bar) || !isCacheDate(bar.date) || typeof bar.close !== 'number'
      || !Number.isFinite(bar.close) || bar.close <= 0) return { valid: false, reason: `bar_invalid:${index}` };
    if (!isValidOhlcv(bar as unknown as DailyBar)) return { valid: false, reason: `bar_invalid:${index}` };
    if (previous !== undefined && bar.date <= previous) return { valid: false, reason: 'bars_not_strictly_ascending' };
    previous = bar.date;
  }
  const bars = rawBars as CachedDailyBar[];
  const first = bars[0].date;
  const last = bars[bars.length - 1].date;
  const suffix = validateHistoryCacheHeaderSuffix(value as Record<string, unknown>, expected, first, last);
  if (!suffix.valid) return { valid: false, reason: suffix.reason };
  const { header } = suffix;
  if (header.lastSuccessfulProbeAt !== undefined && header.lastSuccessfulProbeTradingDate !== undefined) {
    return {
      valid: true,
      record: {
        ...(value as unknown as HistoryCacheRecord),
        historyComplete: header.historyComplete,
        bars: bars.map(copyDailyBar),
        lastSuccessfulProbeAt: header.lastSuccessfulProbeAt,
        lastSuccessfulProbeTradingDate: header.lastSuccessfulProbeTradingDate,
      },
    };
  }
  return {
    valid: true,
    record: {
      ...(value as unknown as HistoryCacheRecord), historyComplete: header.historyComplete,
      bars: bars.map(copyDailyBar),
    },
  };
}

/**
 * Ask incremental providers for one calendar day before the cached tail.
 * Some APIs treat their start date as exclusive; requesting the previous day
 * guarantees the cached last bar can be returned and overlap-validated.
 */
export function historyIncrementalStartDate(lastBarDate: string): string {
  const day = parseIsoDateDay(lastBarDate);
  if (day === undefined) throw new Error('增量历史缓存尾日无效');
  return formatIsoDateDay(day - 1);
}

/** Persist a successful no-newer-bar probe without touching bars, lastBarDate or fetchedAt. */
export function withSuccessfulHistoryProbe(
  record: HistoryCacheRecord,
  probeAt: string,
  probeTradingDate: string,
): HistoryCacheRecord {
  if (record.lastSuccessfulProbeAt
    && Date.parse(record.lastSuccessfulProbeAt) >= Date.parse(probeAt)) {
    return record;
  }
  const validation = validateHistoryCacheRecord({
    ...record,
    lastSuccessfulProbeAt: probeAt,
    lastSuccessfulProbeTradingDate: probeTradingDate,
  }, record);
  if (!validation.valid) throw new Error(`拒绝写入无效成功探测：${validation.reason}`);
  return validation.record;
}
