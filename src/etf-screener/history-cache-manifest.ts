/** P2 历史缓存记录契约：将资产身份、数据来源和解析版本绑定到持久化日线。 */

import { makeHistoryCacheKey } from './history';

export interface CachedDailyBar {
  date: string;
  close: number;
  open?: number;
  high?: number;
  low?: number;
  volume?: number;
  amount?: number;
}

const OHLCV_FIELDS = ['open', 'high', 'low', 'volume', 'amount'] as const;

function isValidOhlcv(bar: CachedDailyBar): boolean {
  const present = OHLCV_FIELDS.filter((field) => bar[field] !== undefined);
  if (present.length === 0) return true;
  if (present.length !== OHLCV_FIELDS.length) return false;
  const { open, high, low, volume, amount } = bar;
  if (open === undefined || high === undefined || low === undefined
    || volume === undefined || amount === undefined) return false;
  if (![open, high, low].every((value) => Number.isFinite(value) && value > 0)) return false;
  if (![volume, amount].every((value) => Number.isFinite(value) && value >= 0)) return false;
  return high >= Math.max(open, low, bar.close) && low <= Math.min(open, high, bar.close);
}

function copyDailyBar(bar: CachedDailyBar): CachedDailyBar {
  const copy: CachedDailyBar = { date: bar.date, close: bar.close };
  for (const field of OHLCV_FIELDS) {
    if (bar[field] !== undefined) copy[field] = bar[field];
  }
  return copy;
}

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
  /** 复用 history.ts 的完整缓存键；包括最新 bar 日期，避免仅按代码命中。 */
  cacheKey: string;
  fetchedAt: string;
  barCount: number;
  firstBarDate: string;
  lastBarDate: string;
  bars: CachedDailyBar[];
}

export type HistoryCacheValidation =
  | { valid: true; record: HistoryCacheRecord }
  | { valid: false; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== 10 || value[4] !== '-' || value[7] !== '-') return false;
  for (const index of [0, 1, 2, 3, 5, 6, 8, 9]) {
    const code = value.charCodeAt(index);
    if (code < 48 || code > 57) return false;
  }
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day <= daysInMonth;
}

function assertIdentity(identity: HistoryCacheIdentity): void {
  if (!['stock', 'etf', 'index'].includes(identity.assetType)) throw new Error('无效缓存资产类型');
  if (!/^\d{6}$/.test(identity.code)) throw new Error('缓存证券代码必须为六位数字');
  if (identity.exchange !== 'SH' && identity.exchange !== 'SZ') throw new Error('无效缓存交易所');
  if (!identity.provider.trim() || identity.provider.includes('|')) throw new Error('缓存 Provider 必须非空且不能包含分隔符 |');
  if (!['none', 'qfq', 'hfq'].includes(identity.adjustment)) throw new Error('无效缓存复权口径');
  if (!['1d', '1w', '1mo'].includes(identity.timeframe)) throw new Error('无效缓存周期');
  if (!Number.isSafeInteger(identity.schemaVersion) || identity.schemaVersion <= 0) throw new Error('缓存 schemaVersion 必须为正整数');
  if (!identity.parserVersion.trim() || identity.parserVersion.includes('|')) throw new Error('缓存 parserVersion 必须非空且不能包含分隔符 |');
}

/** 复用 history.ts 的唯一缓存键实现；provider 映射到该接口的 historySource 维度。 */
function serializeCacheKey(identity: HistoryCacheIdentity, lastBarDate: string): string {
  return makeHistoryCacheKey({
    assetType: identity.assetType,
    code: identity.code,
    exchange: identity.exchange,
    historySource: identity.provider,
    adjustment: identity.adjustment,
    timeframe: identity.timeframe,
    schemaVersion: identity.schemaVersion,
    parserVersion: identity.parserVersion,
    lastBarDate,
  });
}

/** 创建可持久化缓存记录；空序列、非法日期、非正价格或乱序数据拒绝落盘。 */
export function createHistoryCacheRecord(args: {
  identity: HistoryCacheIdentity;
  fetchedAt: string;
  bars: readonly CachedDailyBar[];
}): HistoryCacheRecord {
  const { identity, fetchedAt, bars } = args;
  assertIdentity(identity);
  const fetchedTime = new Date(fetchedAt);
  if (!Number.isFinite(fetchedTime.getTime()) || fetchedTime.toISOString() !== fetchedAt) {
    throw new Error('缓存 fetchedAt 必须是有效 ISO 8601 时间');
  }
  if (bars.length === 0) throw new Error('空历史序列不得写入缓存');

  let previousDate: string | undefined;
  for (const [index, bar] of bars.entries()) {
    if (!isValidDate(bar.date)) throw new Error(`缓存第 ${index + 1} 根日期无效`);
    if (!Number.isFinite(bar.close) || bar.close <= 0) throw new Error(`缓存第 ${index + 1} 根收盘价无效`);
    if (!isValidOhlcv(bar)) throw new Error(`缓存第 ${index + 1} 根 OHLCV 无效`);
    if (previousDate !== undefined && bar.date <= previousDate) throw new Error('缓存日线必须按日期严格升序且不得重复');
    previousDate = bar.date;
  }

  const firstBarDate = bars[0].date;
  const lastBarDate = bars[bars.length - 1].date;
  return {
    ...identity,
    cacheKey: serializeCacheKey(identity, lastBarDate),
    fetchedAt,
    barCount: bars.length,
    firstBarDate,
    lastBarDate,
    bars: bars.map(copyDailyBar),
  };
}

/** 只有身份维度、缓存键及完整数据自检均匹配时，才允许断点续跑复用。 */
export function validateHistoryCacheRecord(
  value: unknown,
  expected: HistoryCacheIdentity,
): HistoryCacheValidation {
  try {
    assertIdentity(expected);
  } catch {
    return { valid: false, reason: 'expected_identity_invalid' };
  }
  if (!isRecord(value)) return { valid: false, reason: 'record_not_object' };

  const identityFields: (keyof HistoryCacheIdentity)[] = [
    'assetType', 'code', 'exchange', 'provider', 'adjustment', 'timeframe', 'schemaVersion', 'parserVersion',
  ];
  for (const field of identityFields) {
    if (value[field] !== expected[field]) return { valid: false, reason: `identity_mismatch:${field}` };
  }

  if (typeof value.fetchedAt !== 'string') return { valid: false, reason: 'fetched_at_missing' };
  const fetchedAt = new Date(value.fetchedAt);
  if (!Number.isFinite(fetchedAt.getTime()) || fetchedAt.toISOString() !== value.fetchedAt) {
    return { valid: false, reason: 'fetched_at_invalid' };
  }
  if (!Array.isArray(value.bars) || typeof value.barCount !== 'number'
    || !Number.isSafeInteger(value.barCount) || value.barCount <= 0 || value.barCount !== value.bars.length) {
    return { valid: false, reason: 'bar_count_mismatch' };
  }

  let previousDate: string | undefined;
  for (const [index, rawBar] of value.bars.entries()) {
    if (!isRecord(rawBar) || !isValidDate(rawBar.date)
      || typeof rawBar.close !== 'number' || !Number.isFinite(rawBar.close) || rawBar.close <= 0) {
      return { valid: false, reason: `bar_invalid:${index}` };
    }
    if (!isValidOhlcv(rawBar as unknown as CachedDailyBar)) {
      return { valid: false, reason: `bar_invalid:${index}` };
    }
    if (previousDate !== undefined && rawBar.date <= previousDate) {
      return { valid: false, reason: 'bars_not_strictly_ascending' };
    }
    previousDate = rawBar.date;
  }

  const firstBarDate = value.bars[0].date as string;
  const lastBarDate = value.bars[value.bars.length - 1].date as string;
  if (value.firstBarDate !== firstBarDate || value.lastBarDate !== lastBarDate) {
    return { valid: false, reason: 'date_bounds_mismatch' };
  }
  if (value.cacheKey !== serializeCacheKey(expected, lastBarDate)) {
    return { valid: false, reason: 'cache_key_mismatch' };
  }

  return {
    valid: true,
    record: {
      ...(value as unknown as HistoryCacheRecord),
      bars: (value.bars as CachedDailyBar[]).map(copyDailyBar),
    },
  };
}
