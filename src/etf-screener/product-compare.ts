/** P9 同指数 ETF 产品质量比较 —— 纯计算核心（§13 P9）。
 *
 * 只做数学，不抓数据、不排序、不排名、不推荐。所有输入显式传入；缺失 / 样本不足 /
 * 来源不可信一律返回 MISSING（undefined），绝不零填充或向前填补。上游须保证传入序列
 * 已是同口径（复权净值总收益 / 同指数编制机构·代码·方法版本·收益口径·币种）并对齐日期。
 */

export const P9_METRICS_VERSION = 'p9-metrics-v1';
/** 年化交易日因子 v1：全局唯一，P9 所有产品与页面共用，不得混用 250 / 252。 */
export const ANNUALIZATION_TRADING_DAYS = 252;
/** 样本标准差自由度（ddof）。 */
export const SAMPLE_STD_DDOF = 1;

/** 指数收益口径（与 P5 基准元数据同一套取值）；P9 指数水平按此选择同口径序列。 */
export type IndexReturnType = 'price_return' | 'total_return' | 'net_total_return';

/** 水平序列（单位净值复权总收益 / 同口径指数水平），按日期升序。 */
export interface LevelPoint {
  date: string; // YYYY-MM-DD
  value: number;
}

export interface AlignedActiveReturn {
  date: string;
  etfReturn: number;
  indexReturn: number;
  activeReturn: number;
}

export interface TrackingDeviationResult {
  /** 有符号跟踪偏离：ETF 净值总收益 − 同口径指数收益。 */
  signed: number;
  absolute: number;
  startDate: string;
  endDate: string;
  /** 对齐后的水平观测根数。 */
  n: number;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function toMap(series: readonly LevelPoint[]): Map<string, number> | undefined {
  const map = new Map<string, number>();
  for (const p of series) {
    if (!p || !DATE_RE.test(p.date) || !Number.isFinite(p.value) || p.value <= 0) return undefined;
    const existing = map.get(p.date);
    if (existing !== undefined && existing !== p.value) return undefined; // 同日期冲突 → 数据错误，视为 MISSING
    map.set(p.date, p.value);
  }
  return map;
}

/** 日度收益序列（丢弃首根，无前值可比）：r_t = v_t / v_{t-1} − 1。 */
export function dailyReturns(series: readonly LevelPoint[]): Array<{ date: string; r: number }> | undefined {
  const map = toMap(series);
  if (!map || map.size < 2) return undefined;
  const dates = [...map.keys()].sort();
  const out: Array<{ date: string; r: number }> = [];
  for (let i = 1; i < dates.length; i += 1) {
    const prev = map.get(dates[i - 1])!;
    const curr = map.get(dates[i])!;
    out.push({ date: dates[i], r: curr / prev - 1 });
  }
  return out;
}

/** 对齐 ETF 与指数日度收益（按日期交集），计算主动日度收益。非同步日期自动跳过，不填零。
 *  仅当任何一侧收益序列无法计算（样本 <2）时返回 undefined；最小样本门槛由 TD / TE 层裁决。 */
export function alignActiveReturns(etf: readonly LevelPoint[], index: readonly LevelPoint[]): AlignedActiveReturn[] | undefined {
  const er = dailyReturns(etf);
  const ir = dailyReturns(index);
  if (!er || !ir) return undefined;
  const irMap = new Map(ir.map((p) => [p.date, p.r]));
  const out: AlignedActiveReturn[] = [];
  for (const ep of er) {
    const indexR = irMap.get(ep.date);
    if (indexR === undefined) continue; // 非同步 → 跳过该日，不制造连续序列
    out.push({ date: ep.date, etfReturn: ep.r, indexReturn: indexR, activeReturn: ep.r - indexR });
  }
  return out;
}

/** 固定观察窗口内的跟踪偏离 TD = ETF 总收益 − 同口径指数总收益。窗口内对齐观测不足 2 → undefined。 */
export function trackingDeviation(etf: readonly LevelPoint[], index: readonly LevelPoint[], startDate: string, endDate: string): TrackingDeviationResult | undefined {
  const inWindow = (p: LevelPoint) => p.date >= startDate && p.date <= endDate;
  const etfMap = toMap(etf.filter(inWindow));
  const idxMap = toMap(index.filter(inWindow));
  if (!etfMap || !idxMap) return undefined;
  const dates = [...etfMap.keys()].filter((d) => idxMap.has(d)).sort();
  if (dates.length < 2) return undefined;
  const first = dates[0];
  const last = dates[dates.length - 1];
  const etfTotal = etfMap.get(last)! / etfMap.get(first)! - 1;
  const idxTotal = idxMap.get(last)! / idxMap.get(first)! - 1;
  const signed = etfTotal - idxTotal;
  return { signed, absolute: Math.abs(signed), startDate: first, endDate: last, n: dates.length };
}

/** 跟踪误差 TE = std(activeDailyReturns, ddof=1) × sqrt(annualizationTradingDays)。样本 <2 → undefined。 */
export function trackingError(activeReturns: readonly number[], annualizationTradingDays = ANNUALIZATION_TRADING_DAYS, ddof = SAMPLE_STD_DDOF): number | undefined {
  if (!activeReturns || activeReturns.length < 2) return undefined;
  if (!Number.isFinite(annualizationTradingDays) || annualizationTradingDays <= 0) return undefined;
  const n = activeReturns.length;
  const mean = activeReturns.reduce((s, v) => s + v, 0) / n;
  const variance = activeReturns.reduce((s, v) => s + (v - mean) * (v - mean), 0) / (n - ddof);
  if (!Number.isFinite(variance) || variance < 0) return undefined;
  return Math.sqrt(variance) * Math.sqrt(annualizationTradingDays);
}

/** 折溢价（百分比）：(price / referenceValue − 1) × 100。参考值为 0 / 非法 → undefined。 */
export function premiumDiscountPercent(price: number, referenceValue: number): number | undefined {
  if (!Number.isFinite(price) || !Number.isFinite(referenceValue) || referenceValue <= 0) return undefined;
  return (price / referenceValue - 1) * 100;
}

export type ReferenceType = 'IOPV' | 'NAV' | 'other';
export type StaleReason = 'none' | 'reference-market-closed' | 'reference-stale';

/** 折溢价参考值 staleness 判定（纯谓词；交易日历 / 市场时段状态由运行时提供布尔量）。 */
export function isStaleReference(args: { crossBorder: boolean; referenceMarketClosed: boolean; referenceAgeExceeds: boolean }): StaleReason {
  if (args.crossBorder && args.referenceMarketClosed) return 'reference-market-closed';
  if (args.referenceAgeExceeds) return 'reference-stale';
  return 'none';
}

/** 年化总收益：(1 + totalReturn)^(annualizationTradingDays / tradingDays) − 1。 */
export function annualize(totalReturn: number, tradingDays: number, annualizationTradingDays = ANNUALIZATION_TRADING_DAYS): number | undefined {
  if (!Number.isFinite(totalReturn) || totalReturn <= -1) return undefined;
  if (!Number.isFinite(tradingDays) || tradingDays <= 0) return undefined;
  if (!Number.isFinite(annualizationTradingDays) || annualizationTradingDays <= 0) return undefined;
  return (1 + totalReturn) ** (annualizationTradingDays / tradingDays) - 1;
}