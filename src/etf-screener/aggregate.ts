/** ETF 扫描器 —— 日线聚合周线 / 月线（P3 核心，§6.1）。
 *
 * 纯函数，不请求网络、不写文件。输入为同一来源、同一复权口径、按日期升序的
 * 有效日线；输出每个自然周 / 自然月一条（该周期最后一个实际交易日线的收盘价）。
 */

export interface DailyBar {
  date: string; // YYYY-MM-DD
  close: number;
}

/** 周线周期键：该日期所在周的周一（ISO 周，周一为起点）。 */
export function weekKey(date: string): string {
  if (!isValidDate(date)) throw new Error(`无效日期：${date}`);
  const parsed = new Date(date + 'T00:00:00.000Z');
  const daysSinceMonday = (parsed.getUTCDay() + 6) % 7;
  parsed.setUTCDate(parsed.getUTCDate() - daysSinceMonday);
  return parsed.toISOString().slice(0, 10);
}

/** 月线周期键：YYYY-MM。 */
export function monthKey(date: string): string {
  if (!isValidDate(date)) throw new Error(`无效日期：${date}`);
  return date.slice(0, 7);
}

function isValidDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(date + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function aggregateByKey(
  bars: readonly DailyBar[],
  keyOf: (date: string) => string,
): DailyBar[] {
  // 去重 + 上传校验：同一日期冲突收盘价视为数据错误
  const byDate = new Map<string, number>();
  for (const bar of bars) {
    if (!isValidDate(bar.date)) throw new Error(`无效日期：${bar.date}`);
    if (!Number.isFinite(bar.close) || bar.close <= 0) throw new Error(`无效收盘价：${bar.date}`);
    const existing = byDate.get(bar.date);
    if (existing !== undefined && existing !== bar.close) {
      throw new Error(`同一交易日冲突收盘价：${bar.date}`);
    }
    byDate.set(bar.date, bar.close);
  }

  // 升序日线 → 取出每个周期最后一个实际交易日线的收盘价
  const sorted = [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, close]) => ({ date, close }));

  const result = new Map<string, DailyBar>();
  for (const bar of sorted) {
    // 升序遍历，同一周期后面的 bar 覆盖前面的 → 保留该周期最后一根
    result.set(keyOf(bar.date), bar);
  }
  return [...result.values()];
}

/** 日线 → 周线：每个交易周最后一根实际交易日线的收盘价。 */
export function aggregateWeekly(bars: readonly DailyBar[]): DailyBar[] {
  return aggregateByKey(bars, weekKey);
}

/** 日线 → 月线：每个自然月最后一根实际交易日线的收盘价。 */
export function aggregateMonthly(bars: readonly DailyBar[]): DailyBar[] {
  return aggregateByKey(bars, monthKey);
}