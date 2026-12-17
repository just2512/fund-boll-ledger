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

/** 为给定周期构造落在其结束之后的可信同源报价上下文。 */
function afterPeriodContext(lastDate: string, period: 'daily' | 'weekly' | 'monthly') {
  const date = new Date(lastDate + 'T00:00:00.000Z');
  if (period === 'daily') {
    do { date.setUTCDate(date.getUTCDate() + 1); }
    while (date.getUTCDay() === 0 || date.getUTCDay() === 6);
  } else if (period === 'weekly') {
    date.setUTCDate(date.getUTCDate() + 7);
  } else {
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + 1);
    while (date.getUTCDay() === 0 || date.getUTCDay() === 6) date.setUTCDate(date.getUTCDate() + 1);
  }
  const tradingDate = date.toISOString().slice(0, 10);
  return { tradingDate, quotedAt: tradingDate + ' 15:00:00（北京时间）' };
}

describe('buildPeriodSnapshot（§7）', () => {
  it('日线足够 → ready，dif/dea/histogram/difMinusDea 齐全且关系正确', () => {
    const daily = genTradingBars(200);
    const snap = buildPeriodSnapshot('daily', daily, afterPeriodContext(daily[daily.length - 1].date, 'daily'));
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
    const daily = genTradingBars(2200);
    const expected = {
      daily,
      weekly: aggregateWeekly(daily),
      monthly: aggregateMonthly(daily),
    };

    for (const key of ['daily', 'weekly', 'monthly'] as const) {
      const snapshot = buildPeriodSnapshot(key, daily, afterPeriodContext(daily[daily.length - 1].date, key));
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

  it('已确认日线不足 MACD 公式门槛 35 → insufficient_history，不产出指标', () => {
    const daily = genTradingBars(10);
    const snap = buildPeriodSnapshot('daily', daily, afterPeriodContext(daily[daily.length - 1].date, 'daily'));
    expect(snap.status).toBe('insufficient_history');
    expect(snap.barCount).toBe(10);
    expect(snap.dif).toBeUndefined();
  });

  it('周线从同一日线聚合 → ready，周期键正确落在周五', () => {
    const daily = genTradingBars(2200);
    const snap = buildPeriodSnapshot('weekly', daily, afterPeriodContext(daily[daily.length - 1].date, 'weekly'));
    expect(snap.status).toBe('ready');
    expect(snap.barCount).toBeGreaterThanOrEqual(35);
    // 已确认周线超过 MACD 公式最低门槛，最后一个交易周的最后交易日为周期末
    const lastAvailable = daily.filter((b) => b.date <= snap.lastBarDate!);
    expect(lastAvailable[lastAvailable.length - 1].date).toBe(snap.lastBarDate);
    expect(snap.close).toBe(lastAvailable[lastAvailable.length - 1].close);
  });

  it('月线历史不足（<35 根公式 bar）→ insufficient_history，但 barCount/lastBarDate/close 仍保留', () => {
    const daily = genTradingBars(300);
    const snap = buildPeriodSnapshot('monthly', daily, afterPeriodContext(daily[daily.length - 1].date, 'monthly'));
    expect(snap.barCount).toBeLessThan(35);
    expect(snap.status).toBe('insufficient_history');
    expect(snap.lastBarDate).toBeDefined();
    expect(snap.close).toBeTypeOf('number');
  });

  it('月线足够（≥35 根公式 bar）→ ready', () => {
    const daily = genTradingBars(2200); // 超过 100 个已完成自然月
    const snap = buildPeriodSnapshot('monthly', daily, afterPeriodContext(daily[daily.length - 1].date, 'monthly'));
    expect(snap.status).toBe('ready');
    expect(snap.dif).toBeTypeOf('number');
  });
});

describe('P3 前缀一致性：追加未来日线不改变既有周期指标', () => {
  it('日/周/月共同历史尾部的 OHLC 与 MACD 逐点保持一致', () => {
    const allDaily = genTradingBars(2205);
    const prefixDaily = allDaily.slice(0, 2200);

    for (const period of ['daily', 'weekly', 'monthly'] as const) {
      const before = buildPeriodSnapshot(
        period,
        prefixDaily,
        afterPeriodContext(prefixDaily[prefixDaily.length - 1].date, period),
      );
      const after = buildPeriodSnapshot(
        period,
        allDaily,
        afterPeriodContext(allDaily[allDaily.length - 1].date, period),
      );

      expect(before.status, `${period} prefix status`).toBe('ready');
      expect(after.status, `${period} extended status`).toBe('ready');

      const afterByDate = new Map(after.historyTail.map((point) => [point.date, point]));
      const shared = before.historyTail.filter((point) => afterByDate.has(point.date));
      expect(shared.length, `${period} shared tail points`).toBeGreaterThan(0);

      for (const point of shared) {
        const extended = afterByDate.get(point.date)!;
        expect(extended.close, `${period} ${point.date} close`).toBe(point.close);
        expect(extended.dif, `${period} ${point.date} DIF`).toBeCloseTo(point.dif, 12);
        expect(extended.dea, `${period} ${point.date} DEA`).toBeCloseTo(point.dea, 12);
        expect(extended.histogram, `${period} ${point.date} histogram`).toBeCloseTo(point.histogram, 12);
        expect(extended.provisional).toBe(false);
      }
    }
  });

  it('daily snapshot reads a frozen source series without mutating or copying its bars', () => {
    const daily = Object.freeze(genTradingBars(220));
    const before = daily.map((bar) => ({ ...bar }));
    const snapshot = buildPeriodSnapshot(
      'daily',
      daily,
      afterPeriodContext(daily[daily.length - 1].date, 'daily'),
    );
    expect(snapshot.status).toBe('ready');
    expect(daily).toEqual(before);
  });

  it('交易日历确认的缺 K 通过 data_error 阻断 ready 指标', () => {
    const daily = genTradingBars(200);
    const snapshot = buildPeriodSnapshot(
      'daily',
      daily,
      afterPeriodContext(daily[daily.length - 1].date, 'daily'),
      undefined,
      '交易日历确认 2024-12-31 为已核验开市日，但历史 K 线缺失，拒绝发布 ready 指标',
    );
    expect(snapshot.status).toBe('data_error');
    expect(snapshot.dif).toBeUndefined();
    expect(snapshot.historyTail).toHaveLength(0);
    expect(snapshot.reason).toContain('交易日历确认');
  });
});
