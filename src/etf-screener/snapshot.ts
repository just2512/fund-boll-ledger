/** ETF 扫描器 —— 从确认日线构建单周期指标快照（P3 核心，§7）。
 *
 * 纯函数：日线 → 日/周/月聚合 → 复用现有 macd.ts 计算 dif/dea/histogram，
 * 产出 PeriodMetricSnapshot。不请求网络、不写文件。
 * 用户历史门槛（minBars）由 filter.ts 在前端判断，这里只做公式可达与数据状态。
 */
import { calculateMacdFromConfirmedSeries, MIN_MACD_BARS } from '../macd';
import type { ConfirmedTechnicalSeries, TechnicalInterval } from '../technical-state/types';
import { aggregateWeekly, aggregateMonthly } from './aggregate';
import type { DailyBar } from './history';
import type { PeriodDataStatus, PeriodKey, PeriodMetricSnapshot } from './types';

function periodBars(daily: readonly DailyBar[], period: PeriodKey): DailyBar[] {
  if (period === 'daily') return [...daily];
  if (period === 'weekly') return aggregateWeekly(daily);
  return aggregateMonthly(daily);
}

/** 构建单周期快照。bars 必须是同源/同复权、升序、去重的确认日线。 */
export function buildPeriodSnapshot(period: PeriodKey, daily: readonly DailyBar[]): PeriodMetricSnapshot {
  const bars = periodBars(daily, period);
  const last = bars[bars.length - 1];
  const base = {
    period,
    barCount: bars.length,
    ...(last ? { lastBarDate: last.date, close: last.close } : {}),
    provisional: false,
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
    const status: PeriodDataStatus =
      macd.availability === 'insufficient-history' ? 'insufficient_history' : 'data_error';
    return { ...base, status, reason: macd.error };
  }

  const dif = macd.dif as number;
  const dea = macd.dea as number;
  return {
    ...base,
    status: 'ready' as PeriodDataStatus,
    dif,
    dea,
    difMinusDea: dif - dea,
    histogram: macd.histogram,
  };
}