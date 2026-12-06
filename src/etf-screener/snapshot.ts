/** ETF 扫描器 —— 从确认日线构建单周期指标快照（P3 v1.1，§7）。
 *
 * 纯函数：日线 → 日/周/月聚合 → 复用 macd.ts 计算 dif/dea/histogram 及
 * 最近 10 根指标历史尾部（historyTail，供 lag / cross 判断）。不网络、不写文件。
 */
import { calculateMacdFromConfirmedSeries, calculateMacdHistoryFromConfirmedSeries, MIN_MACD_BARS } from '../macd';
import type { ConfirmedTechnicalSeries, TechnicalInterval } from '../technical-state/types';
import { aggregateWeekly, aggregateMonthly } from './aggregate';
import type { DailyBar } from './history';
import type { MacdHistorySnapshotPoint, PeriodDataStatus, PeriodKey, PeriodMetricSnapshot } from './types';

export const HISTORY_TAIL_LENGTH = 10;

function periodBars(daily: readonly DailyBar[], period: PeriodKey): DailyBar[] {
  if (period === 'daily') return [...daily];
  if (period === 'weekly') return aggregateWeekly(daily);
  return aggregateMonthly(daily);
}

export function buildPeriodSnapshot(period: PeriodKey, daily: readonly DailyBar[]): PeriodMetricSnapshot {
  const bars = periodBars(daily, period);
  const last = bars[bars.length - 1];
  const base = {
    period,
    barCount: bars.length,
    ...(last ? { lastBarDate: last.date, close: last.close } : {}),
    provisional: false,
    historyTail: [] as MacdHistorySnapshotPoint[],
  };

  if (bars.length < MIN_MACD_BARS) {
    return { ...base, status: 'insufficient_history' as PeriodDataStatus, reason: `确认历史不足 ${MIN_MACD_BARS} 根` };
  }

  const interval = period as TechnicalInterval;
  const series: ConfirmedTechnicalSeries = {
    interval,
    asOfDate: last!.date,
    bars: bars.map((bar) => ({ date: bar.date, close: bar.close })),
    excludedInProgressBar: false,
  };

  const macd = calculateMacdFromConfirmedSeries(series);
  if (macd.availability !== 'ready') {
    const status: PeriodDataStatus = macd.availability === 'insufficient-history' ? 'insufficient_history' : 'data_error';
    return { ...base, status, reason: macd.error };
  }

  const history = calculateMacdHistoryFromConfirmedSeries(series);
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
    status: 'ready' as PeriodDataStatus,
    dif,
    dea,
    difMinusDea: dif - dea,
    histogram: macd.histogram,
    historyTail: tail,
  };
}