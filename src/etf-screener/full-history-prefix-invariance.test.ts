import { describe, expect, it } from 'vitest';
import { aggregateMonthly, aggregateWeekly } from './etf-screener/aggregate';
import type { DailyBar } from './etf-screener/history';
import {
  calculateMacdHistoryFromConfirmedSeries,
  selectConfirmedMacdBars,
} from './macd';
import type { ConfirmedTechnicalSeries, TechnicalInterval } from './technical-state/types';

function genTradingBars(count: number): DailyBar[] {
  const bars: DailyBar[] = [];
  const date = new Date('2024-01-01T00:00:00.000Z');
  while (bars.length < count) {
    const weekday = date.getUTCDay();
    if (weekday !== 0 && weekday !== 6) {
      const index = bars.length;
      bars.push({
        date: date.toISOString().slice(0, 10),
        close: 10 + Math.sin(index / 7) * 0.5 + index * 0.003,
      });
    }
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return bars;
}

function confirmedHistory(
  daily: readonly DailyBar[],
  interval: TechnicalInterval,
) {
  const sourceBars = interval === 'daily'
    ? [...daily]
    : interval === 'weekly'
      ? aggregateWeekly(daily)
      : aggregateMonthly(daily);
  const tradingDate = daily[daily.length - 1].date;
  const selection = selectConfirmedMacdBars(sourceBars, interval, {
    tradingDate,
    quotedAt: `${tradingDate} 15:00:00（北京时间）`,
  });
  expect(selection.valid, `${interval} source bars must be valid`).toBe(true);
  if (!selection.valid) throw new Error(selection.reason);

  const bars = selection.bars;
  const series: ConfirmedTechnicalSeries = {
    interval,
    asOfDate: bars[bars.length - 1]?.date ?? '',
    bars,
    excludedInProgressBar: selection.excludedInProgressBar,
  };
  return calculateMacdHistoryFromConfirmedSeries(series);
}

describe('P3 完整历史前缀不变性', () => {
  it('追加未来日线不回溯改变所有已确认日/周/月 MACD 历史点', () => {
    const extendedDaily = genTradingBars(2205);
    const prefixDaily = extendedDaily.slice(0, 2200);

    for (const interval of ['daily', 'weekly', 'monthly'] as const) {
      const prefixHistory = confirmedHistory(prefixDaily, interval);
      const extendedHistory = confirmedHistory(extendedDaily, interval);
      const extendedByDate = new Map(extendedHistory.map((point) => [point.date, point]));

      expect(prefixHistory.length, `${interval} confirmed prefix history`).toBeGreaterThan(0);
      expect(extendedHistory.length, `${interval} extended history`).toBeGreaterThanOrEqual(prefixHistory.length);

      for (const point of prefixHistory) {
        expect(extendedByDate.get(point.date), `${interval} ${point.date} historical point`).toEqual(point);
      }
    }
  });
});
