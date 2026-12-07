import { describe, expect, it } from 'vitest';
import { buildPeriodSnapshot } from './snapshot';
import { aggregateMonthly, aggregateWeekly } from './aggregate';
import type { DailyBar } from './history';

function genTradingBars(count: number): DailyBar[] {
  const bars: DailyBar[] = [];
  const date = new Date('2024-01-01T00:00:00.000Z');
  while (bars.length < count) {
    const day = date.getUTCDay();
    if (day !== 0 && day !== 6) {
      const index = bars.length;
      bars.push({
        date: date.toISOString().slice(0, 10),
        close: 20 + Math.sin(index / 9) * 0.7 + index * 0.002,
      });
    }
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return bars;
}

function nextTradingDate(dateText: string): string {
  const date = new Date(dateText + 'T00:00:00.000Z');
  do {
    date.setUTCDate(date.getUTCDate() + 1);
  } while (date.getUTCDay() === 0 || date.getUTCDay() === 6);
  return date.toISOString().slice(0, 10);
}

function nextPeriodContext(dateText: string, period: 'daily' | 'weekly' | 'monthly') {
  const date = new Date(dateText + 'T00:00:00.000Z');
  if (period === 'daily') {
    return {
      tradingDate: nextTradingDate(dateText),
      quotedAt: nextTradingDate(dateText) + ' 15:00:00（北京时间）',
    };
  }
  if (period === 'weekly') date.setUTCDate(date.getUTCDate() + 7);
  else {
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + 1);
    while (date.getUTCDay() === 0 || date.getUTCDay() === 6) date.setUTCDate(date.getUTCDate() + 1);
  }
  const tradingDate = date.toISOString().slice(0, 10);
  return { tradingDate, quotedAt: tradingDate + ' 15:00:00（北京时间）' };
}

describe('confirmed scan snapshots require source-side close confirmation (P0)', () => {
  const daily = genTradingBars(2200);
  const lastDate = daily[daily.length - 1].date;

  it('daily/weekly/monthly use confirmed bars and the formula floor after close filtering', () => {
    for (const period of ['daily', 'weekly', 'monthly'] as const) {
      const context = nextPeriodContext(lastDate, period);
      const snapshot = buildPeriodSnapshot(period, daily, context);
      const expectedBars = period === 'daily'
        ? daily
        : period === 'weekly'
          ? aggregateWeekly(daily)
          : aggregateMonthly(daily);
      expect(snapshot.status).toBe('ready');
      expect(snapshot.barCount).toBe(expectedBars.length);
      expect(snapshot.lastBarDate).toBe(expectedBars[expectedBars.length - 1].date);
      expect(snapshot.historyTail).toHaveLength(10);
      expect(snapshot.provisional).toBe(false);
    }
  });

  it('rejects missing quote context instead of defaulting every bar to confirmed', () => {
    const result = buildPeriodSnapshot('daily', daily);
    expect(result.status).toBe('unavailable');
    expect(result.barCount).toBe(0);
    expect(result.historyTail).toHaveLength(0);
    expect(result.reason).toContain('缺少可信行情交易日期');
  });

  it('excludes same-day daily bar before 15:00 and includes it at 15:00', () => {
    const before = buildPeriodSnapshot('daily', daily, {
      tradingDate: lastDate,
      quotedAt: lastDate + ' 14:59:59（北京时间）',
    });
    const atClose = buildPeriodSnapshot('daily', daily, {
      tradingDate: lastDate,
      quotedAt: lastDate + ' 15:00:00（北京时间）',
    });
    expect(before.status).toBe('ready');
    expect(before.barCount).toBe(daily.length - 1);
    expect(before.lastBarDate).not.toBe(lastDate);
    expect(atClose.status).toBe('ready');
    expect(atClose.barCount).toBe(daily.length);
    expect(atClose.lastBarDate).toBe(lastDate);
  });

  it('excludes current weekly and monthly aggregate even after daily close time', () => {
    const context = {
      tradingDate: lastDate,
      quotedAt: lastDate + ' 15:30:00（北京时间）',
    };
    const weekly = buildPeriodSnapshot('weekly', daily, context);
    const monthly = buildPeriodSnapshot('monthly', daily, context);
    const rawWeekly = aggregateWeekly(daily);
    const rawMonthly = aggregateMonthly(daily);
    expect(weekly.barCount).toBe(rawWeekly.length - 1);
    expect(weekly.lastBarDate).toBe(rawWeekly[rawWeekly.length - 2].date);
    expect(monthly.barCount).toBe(rawMonthly.length - 1);
    expect(monthly.lastBarDate).toBe(rawMonthly[rawMonthly.length - 2].date);
  });

  it('future source bars make the period unavailable', () => {
    const future = [...daily, { date: nextTradingDate(lastDate), close: 999 }];
    const result = buildPeriodSnapshot('daily', future, {
      tradingDate: lastDate,
      quotedAt: lastDate + ' 15:30:00（北京时间）',
    });
    expect(result.status).toBe('unavailable');
    expect(result.reason).toContain('晚于可信行情交易日期');
  });
});
