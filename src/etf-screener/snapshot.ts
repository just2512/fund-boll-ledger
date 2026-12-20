/** ETF 扫描器 —— 从确认日线构建单周期指标快照（P3 v1.1，§7）。
 *
 * 纯函数：日线 → 日/周/月聚合 → 复用 macd.ts 计算 dif/dea/histogram 及
 * 最近 10 根指标历史尾部（historyTail，供 lag / cross 判断）。不网络、不写文件。
 */
import { calculateMacdFromConfirmedSeries, calculateMacdHistoryFromConfirmedSeries, MIN_MACD_BARS, selectConfirmedMacdBars, type MacdQuoteContext } from '../macd';
import type { ConfirmedTechnicalSeries, TechnicalInterval } from '../technical-state/types';
import { aggregateWeekly, aggregateMonthly } from './aggregate';
import type { DailyBar } from './history';
import type { MacdHistorySnapshotPoint, PeriodDataStatus, PeriodKey, PeriodMetricSnapshot } from './types';

export const HISTORY_TAIL_LENGTH = 10;

function periodBars(daily: readonly DailyBar[], period: PeriodKey): readonly DailyBar[] {
  // Daily consumers are read-only; reuse the immutable input instead of allocating a second full array.
  if (period === 'daily') return daily;
  if (period === 'weekly') return aggregateWeekly(daily);
  return aggregateMonthly(daily);
}

export function buildPeriodSnapshot(
  period: PeriodKey,
  daily: readonly DailyBar[],
  quoteContext?: MacdQuoteContext,
  unavailableReason?: string,
  dataErrorReason?: string,
): PeriodMetricSnapshot {
  // Calendar-verified open day with a missing bar: keep the existing `data_error`
  // semantics and refuse to publish ready indicators.
  if (dataErrorReason) {
    return {
      period,
      status: 'data_error',
      barCount: 0,
      provisional: false,
      historyTail: [],
      reason: dataErrorReason,
    };
  }
  if (!quoteContext?.tradingDate) {
    return {
      period,
      status: 'unavailable',
      barCount: 0,
      provisional: false,
      historyTail: [],
      reason: unavailableReason ?? '缺少可信行情交易日期，拒绝将未确认 K 线标记为 confirmed',
    };
  }

  const interval = period as TechnicalInterval;
  const rawBars = periodBars(daily, period);
  const selection = selectConfirmedMacdBars(rawBars, interval, quoteContext);
  if (!selection.valid) {
    return {
      period,
      status: selection.availability === 'invalid-data' ? 'data_error' : 'unavailable',
      barCount: 0,
      provisional: false,
      historyTail: [],
      reason: selection.reason,
    };
  }

  const bars = selection.bars;
  const last = bars[bars.length - 1];
  const base = {
    period,
    barCount: bars.length,
    ...(last ? { lastBarDate: last.date, close: last.close } : {}),
    provisional: false,
    historyTail: [] as MacdHistorySnapshotPoint[],
  };

  if (bars.length === 0) {
    return { ...base, status: 'unavailable', reason: '当前周期没有已确认收盘的 K 线' };
  }

  if (bars.length < MIN_MACD_BARS) {
    return {
      ...base,
      status: 'insufficient_history',
      reason: `已确认历史不足 MACD 公式最低 ${MIN_MACD_BARS} 根`,
    };
  }

  const series: ConfirmedTechnicalSeries = {
    interval,
    asOfDate: last!.date,
    bars,
    excludedInProgressBar: selection.excludedInProgressBar,
  };

  const history = calculateMacdHistoryFromConfirmedSeries(series);
  const macd = calculateMacdFromConfirmedSeries(series, history);
  if (macd.availability !== 'ready') {
    const status: PeriodDataStatus = macd.availability === 'insufficient-history' ? 'insufficient_history' : 'data_error';
    return { ...base, status, reason: macd.error };
  }

  const tail = history.slice(-HISTORY_TAIL_LENGTH).map((point): MacdHistorySnapshotPoint => ({
    date: point.date,
    close: point.close,
    dif: point.dif as number,
    dea: point.dea as number,
    histogram: point.histogram as number,
    provisional: false,
  }));

  const dif = macd.dif as number;
  const dea = macd.dea as number;
  return {
    ...base,
    status: 'ready',
    dif,
    dea,
    difMinusDea: dif - dea,
    histogram: macd.histogram,
    historyTail: tail,
  };
}