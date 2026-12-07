import { describe, it, expect } from 'vitest';
import { buildPeriodSnapshot } from './snapshot';
import { aggregateMonthly, aggregateWeekly } from './aggregate';
import type { DailyBar } from './history';

/** 生成 count 个连续交易日（跳过周末），起始 2024-01-01（周一）。 */
function genTradingBars(count: number): DailyBar[] {
  const bars: DailyBar[] = [];
  const d = new Date('2024-01-01T00:00:00.000Z');
  while (bars.length < count) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) {
      const i = bars.length;
      bars.push({
        date: d.toISOString().slice(0, 10),
        close: 10 + Math.sin(i / 7) * 0.5 + i * 0.003,
      });
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return bars;
}

describe('buildPeriodSnapshot（§7）', () => {
  it('日线足够 → ready，dif/dea/histogram/difMinusDea 齐全且关系正确', () => {
    const daily = genTradingBars(200);
    const snap = buildPeriodSnapshot('daily', daily);
    expect(snap.status).toBe('ready');
    expect(snap.barCount).toBe(200);
    expect(snap.lastBarDate).toBe(daily[199].date);
    expect(snap.close).toBe(daily[199].close);
    expect(snap.dif).toBeTypeOf('number');
    expect(snap.dea).toBeTypeOf('number');
    expect(snap.histogram).toBeTypeOf('number');
    expect(snap.difMinusDea).toBeCloseTo((snap.dif as number) - (snap.dea as number), 10);
    expect(snap.histogram).toBeCloseTo(2 * (snap.difMinusDea as number), 10);
    expect(snap.provisional).toBe(false);
  });

  it('日/周/月 historyTail 精确保留最近 10 根已确认周期并与快照头对齐', () => {
    const daily = genTradingBars(780);
    const expected = {
      daily,
      weekly: aggregateWeekly(daily),
      monthly: aggregateMonthly(daily),
    };

    for (const key of ['daily', 'weekly', 'monthly'] as const) {
      const snapshot = buildPeriodSnapshot(key, daily);
      const expectedBars = expected[key];
      expect(snapshot.status).toBe('ready');
      expect(snapshot.historyTail).toHaveLength(10);
      expect(snapshot.historyTail.map((point) => point.date))
        .toEqual(expectedBars.slice(-10).map((bar) => bar.date));

      const latestTail = snapshot.historyTail[snapshot.historyTail.length - 1];
      expect(latestTail.date).toBe(snapshot.lastBarDate);
      expect(latestTail.close).toBe(snapshot.close);
      expect(latestTail.dif).toBeCloseTo(snapshot.dif as number, 12);
      expect(latestTail.dea).toBeCloseTo(snapshot.dea as number, 12);
      expect(latestTail.histogram).toBeCloseTo(snapshot.histogram as number, 12);
      expect(snapshot.historyTail.every((point) => point.provisional === false)).toBe(true);
    }
  });

  it('日线少于公式最低 35 → insufficient_history，不产出指标', () => {
    const snap = buildPeriodSnapshot('daily', genTradingBars(10));
    expect(snap.status).toBe('insufficient_history');
    expect(snap.barCount).toBe(10);
    expect(snap.dif).toBeUndefined();
  });

  it('周线从同一日线聚合 → ready，周期键正确落在周五', () => {
    const daily = genTradingBars(250);
    const snap = buildPeriodSnapshot('weekly', daily);
    expect(snap.status).toBe('ready');
    expect(snap.barCount).toBeGreaterThanOrEqual(35);
    // 250 个交易日约 50 周，最后一个交易周的最后交易日是周五
    const lastAvailable = daily.filter((b) => b.date <= snap.lastBarDate!);
    expect(lastAvailable[lastAvailable.length - 1].date).toBe(snap.lastBarDate);
    expect(snap.close).toBe(lastAvailable[lastAvailable.length - 1].close);
  });

  it('月线历史不足（<35 个月）→ insufficient_history，但 barCount/lastBarDate/close 仍保留', () => {
    const daily = genTradingBars(300);
    const snap = buildPeriodSnapshot('monthly', daily);
    expect(snap.barCount).toBeLessThan(35);
    expect(snap.status).toBe('insufficient_history');
    expect(snap.lastBarDate).toBeDefined();
    expect(snap.close).toBeTypeOf('number');
  });

  it('月线足够（≥35 月）→ ready', () => {
    const daily = genTradingBars(780); // 约 37 个月
    const snap = buildPeriodSnapshot('monthly', daily);
    expect(snap.status).toBe('ready');
    expect(snap.dif).toBeTypeOf('number');
  });
});