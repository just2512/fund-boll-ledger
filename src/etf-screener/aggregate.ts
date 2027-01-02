/** ETF 扫描器 —— 日线聚合周线 / 月线（P3 核心，§6.1）。
 *
 * 纯函数，不请求网络、不写文件。输入为同一来源、同一复权口径、按日期升序的
 * 有效日线；输出每个自然周 / 自然月一条（该周期最后一个实际交易日线的收盘价）。
 */

import { formatIsoDateDay, isIsoDate, mondayEpochDay, monthIndexOfIsoDate, parseIsoDateDay } from '../iso-date';

export interface DailyBar {
  date: string; // YYYY-MM-DD
  close: number;
}

/** 周线周期键：该日期所在周的周一（ISO 周，周一为起点）。 */
export function weekKey(date: string): string {
  const day = parseIsoDateDay(date);
  if (day === undefined) throw new Error(`无效日期：${date}`);
  return formatIsoDateDay(mondayEpochDay(day));
}

/** 月线周期键：YYYY-MM。 */
export function monthKey(date: string): string {
  if (!isIsoDate(date)) throw new Error(`无效日期：${date}`);
  return date.slice(0, 7);
}

function aggregateByKeyLegacy(
  bars: readonly DailyBar[],
  weekly: boolean,
): DailyBar[] {
  // 去重 + 上传校验：同一日期冲突收盘价视为数据错误
  const byDate = new Map<string, { close: number; day: number }>();
  let previousDate = '';
  let alreadySorted = true;
  for (const bar of bars) {
    const day = parseIsoDateDay(bar.date);
    if (day === undefined) throw new Error(`无效日期：${bar.date}`);
    if (!Number.isFinite(bar.close) || bar.close <= 0) throw new Error(`无效收盘价：${bar.date}`);
    const existing = byDate.get(bar.date);
    if (existing !== undefined && existing.close !== bar.close) {
      throw new Error(`同一交易日冲突收盘价：${bar.date}`);
    }
    if (previousDate && bar.date < previousDate) alreadySorted = false;
    previousDate = bar.date;
    byDate.set(bar.date, { close: bar.close, day });
  }

  // 升序日线 → 取出每个周期最后一个实际交易日线的收盘价
  const entries = [...byDate.entries()];
  if (!alreadySorted) entries.sort(([a], [b]) => a.localeCompare(b));

  const result = new Map<string, DailyBar>();
  for (const [date, { close, day }] of entries) {
    // 升序遍历，同一周期后面的 bar 覆盖前面的 → 保留该周期最后一根
    const key = weekly ? formatIsoDateDay(mondayEpochDay(day)) : date.slice(0, 7);
    result.set(key, { date, close });
  }
  return [...result.values()];
}

function aggregateByKey(
  bars: readonly DailyBar[],
  weekly: boolean,
): DailyBar[] {
  if (bars.length === 0) return [];
  // Fast path for the production contract: ascending unique dates. Stream each
  // period's last bar directly; fall back to the sorted/deduped map path as soon
  // as an out-of-order date is observed so duplicate/conflict semantics stay exact.
  const result: DailyBar[] = [];
  let previousDate = '';
  let lastKey: number | undefined;
  for (const bar of bars) {
    const day = parseIsoDateDay(bar.date);
    if (day === undefined) throw new Error(`无效日期：${bar.date}`);
    if (!Number.isFinite(bar.close) || bar.close <= 0) throw new Error(`无效收盘价：${bar.date}`);
    if (previousDate) {
      if (bar.date < previousDate) return aggregateByKeyLegacy(bars, weekly);
      if (bar.date === previousDate) {
        const last = result[result.length - 1];
        if (last.close !== bar.close) throw new Error(`同一交易日冲突收盘价：${bar.date}`);
        continue;
      }
    }
    previousDate = bar.date;
    const key = weekly ? mondayEpochDay(day) : monthIndexOfIsoDate(bar.date);
    if (result.length > 0 && key === lastKey) {
      const last = result[result.length - 1];
      last.date = bar.date;
      last.close = bar.close;
    } else {
      result.push({ date: bar.date, close: bar.close });
      lastKey = key;
    }
  }
  return result;
}

/** 日线 → 周线：每个交易周最后一根实际交易日线的收盘价。 */
export function aggregateWeekly(bars: readonly DailyBar[]): DailyBar[] {
  return aggregateByKey(bars, true);
}

/** 日线 → 月线：每个自然月最后一根实际交易日线的收盘价。 */
export function aggregateMonthly(bars: readonly DailyBar[]): DailyBar[] {
  return aggregateByKey(bars, false);
}