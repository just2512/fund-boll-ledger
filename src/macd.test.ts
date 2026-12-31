import { describe, expect, it } from 'vitest';
import { calculateMacdFromConfirmedSeries, calculateMacdHistoryFromConfirmedSeries, calculateMacdPeriod, calculateMacdSnapshotFromConfirmedSeries, macdArrangementLabel, macdMomentumLabel, macdZeroAxisLabel, minimumMacdHistoryBars, selectConfirmedMacdBars, summarizeMacdPeriods, unavailableMacdPeriod, type MacdBar } from './macd';
import type { ConfirmedTechnicalSeries } from './technical-state/types';

function barsWithReversal(): MacdBar[] {
  const start = new Date('2025-01-01T00:00:00.000Z');
  return Array.from({ length: 200 }, (_, index) => {
    const date = new Date(start);
    date.setUTCDate(date.getUTCDate() + index);
    const close = index < 48 ? 30 - index * 0.22 : 30 - 48 * 0.22 + (index - 48) * 0.28;
    return { date: date.toISOString().slice(0, 10), close: close.toFixed(3) };
  });
}
function contextFor(bars: MacdBar[], time = '15:05'): { tradingDate: string; quotedAt: string } {
  const date = bars[bars.length - 1].date;
  return { tradingDate: date, quotedAt: date + ' ' + time + ':00（北京时间）' };
}
describe('MACD deterministic multi-timeframe rules', () => {
  it('requires enough closed bars instead of inventing a status', () => {
    const shortBars = barsWithReversal().slice(0, 30);
    const state = calculateMacdPeriod(shortBars, 'daily', contextFor(shortBars));
    expect(state.error).toContain('不足');
    expect(state.availability).toBe('insufficient-history');
    expect(macdArrangementLabel(state)).toBe('历史不足');
  });
  it('uses the empirically calibrated stable-history gate by interval', () => {
    expect(minimumMacdHistoryBars('daily')).toBe(160);
    expect(minimumMacdHistoryBars('weekly')).toBe(160);
    expect(minimumMacdHistoryBars('monthly')).toBe(100);
    const source = barsWithReversal();
    const belowMinimum = source.slice(0, 159);
    const atMinimum = source.slice(0, 160);
    expect(calculateMacdPeriod(belowMinimum, 'daily', contextFor(belowMinimum)).availability)
      .toBe('insufficient-history');
    expect(calculateMacdPeriod(atMinimum, 'daily', contextFor(atMinimum)).availability)
      .toBe('ready');
  });
  it.each([
    ['daily', 160],
    ['weekly', 160],
    ['monthly', 100],
  ] as const)('enforces the exact %s stability floor at %i confirmed bars', (interval, minimum) => {
    const buildBars = (count: number): MacdBar[] => Array.from({ length: count }, (_, index) => {
      const date = interval === 'monthly'
        ? new Date(Date.UTC(2010, index, 1))
        : new Date(Date.UTC(2010, 0, 4 + index * (interval === 'weekly' ? 7 : 1)));
      const close = 30 + index * 0.03 + Math.sin(index / 7);
      return { date: date.toISOString().slice(0, 10), close: close.toFixed(3) };
    });
    const contextAfterLastPeriod = (bars: MacdBar[]) => {
      const date = new Date(bars[bars.length - 1].date + 'T00:00:00.000Z');
      if (interval === 'monthly') date.setUTCMonth(date.getUTCMonth() + 1);
      else if (interval === 'weekly') date.setUTCDate(date.getUTCDate() + 7);
      else date.setUTCDate(date.getUTCDate() + 1);
      const tradingDate = date.toISOString().slice(0, 10);
      return { tradingDate, quotedAt: tradingDate + ' 15:05:00（北京时间）' };
    };

    const below = buildBars(minimum - 1);
    const exact = buildBars(minimum);
    expect(calculateMacdPeriod(below, interval, contextAfterLastPeriod(below)).availability)
      .toBe('insufficient-history');
    const state = calculateMacdPeriod(exact, interval, contextAfterLastPeriod(exact));
    expect(state.availability).toBe('ready');
    expect(state.barsUsed).toBe(minimum);
    expect(state.asOfDate).toBe(exact[exact.length - 1].date);
  });

  it('separates the 35-bar MACD formula floor from the longer product stability gate', () => {
    const toConfirmed = (source: MacdBar[]): ConfirmedTechnicalSeries => ({
      interval: 'daily',
      asOfDate: source[source.length - 1].date,
      bars: source.map((bar) => ({ date: bar.date, close: Number(bar.close) })),
      excludedInProgressBar: false,
    });
    const belowFormulaFloor = toConfirmed(barsWithReversal().slice(0, 34));
    const atFormulaFloor = toConfirmed(barsWithReversal().slice(0, 35));

    expect(calculateMacdFromConfirmedSeries(belowFormulaFloor).availability).toBe('insufficient-history');
    const calculated = calculateMacdFromConfirmedSeries(atFormulaFloor);
    expect(calculated.availability).toBe('ready');
    expect(calculated.barsUsed).toBe(35);
    expect(calculated.preRollBars).toBe(0);

    const history = calculateMacdHistoryFromConfirmedSeries(atFormulaFloor);
    expect(history).toHaveLength(35);
    expect(history[33].formulaReady).toBe(false);
    expect(history[34].formulaReady).toBe(true);
  });

  it('excludes the active intraday candle for cross confirmation', () => {
    const source = barsWithReversal();
    const state = calculateMacdPeriod(source, 'daily', contextFor(source, '11:30'));
    expect(state.error).toBeUndefined();
    expect(state.asOfDate).toBe(source[source.length - 2].date);
  });
  it('includes the current interval bar only when source time confirms its close', () => {
    const source = barsWithReversal();
    const state = calculateMacdPeriod(source, 'daily', contextFor(source, '15:05'));
    expect(state.asOfDate).toBe(source[source.length - 1].date);
  });
  it('excludes the in-progress weekly bar even after intraweek 15:00', () => {
    // Weekly candles close with the week itself; an intraweek 15:05 stamp must NOT confirm it.
    const mondays = Array.from({ length: 180 }, (_, index) => {
      const date = new Date(Date.UTC(2025, 0, 6)); // a Monday
      date.setUTCDate(date.getUTCDate() + index * 7);
      const close = index < 48 ? 30 - index * 0.22 : 30 - 48 * 0.22 + (index - 48) * 0.28;
      return { date: date.toISOString().slice(0, 10), close: close.toFixed(3) };
    });
    const lastBar = mondays[mondays.length - 1];
    const wednesdaySameWeek = new Date(lastBar.date + 'T00:00:00.000Z');
    wednesdaySameWeek.setUTCDate(wednesdaySameWeek.getUTCDate() + 2); // Wed of the last bar's week
    const wednesdayIso = wednesdaySameWeek.toISOString().slice(0, 10);
    const state = calculateMacdPeriod(mondays, 'weekly', { tradingDate: wednesdayIso, quotedAt: wednesdayIso + ' 15:05:00（北京时间）' });
    // The quote shares the last bar's week: the bar is in progress and must be excluded.
    expect(state.asOfDate).toBe(mondays[mondays.length - 2].date);
    // A quote dated after the last bar's week confirms it: the last bar stays.
    const mondayAfter = new Date(lastBar.date + 'T00:00:00.000Z');
    mondayAfter.setUTCDate(mondayAfter.getUTCDate() + 7);
    const afterWeek = calculateMacdPeriod(mondays, 'weekly', { tradingDate: mondayAfter.toISOString().slice(0, 10) });
    expect(afterWeek.asOfDate).toBe(lastBar.date);
  });
  it('distinguishes a new cross from an existing persistent arrangement', () => {
    const source = barsWithReversal();
    const state = calculateMacdPeriod(source, 'daily', contextFor(source));
    expect(state.error).toBeUndefined();
    expect(state.crossEvent).toBe('none');
    expect(['bull-after-golden', 'bear-after-death']).toContain(state.arrangement);
    expect(['golden', 'death']).toContain(state.lastCross);
  });
  it('returns explicit unknown status when the data source is unavailable', () => {
    const monthly = unavailableMacdPeriod('monthly', 'fixture error');
    const weekly = unavailableMacdPeriod('weekly', 'fixture error');
    const daily = unavailableMacdPeriod('daily', 'fixture error');
    const result = summarizeMacdPeriods({ monthly, weekly, daily });
    expect(result.summary).toBe('MACD 数据不完整');
    expect(monthly.availability).toBe('unavailable');
    expect(macdZeroAxisLabel(monthly)).toBe('数据不可用');
    expect(macdMomentumLabel(daily)).toBe('数据不可用');
  });
  it('exposes the existing calculation through a confirmed-series entry point and records EMA seed metadata', () => {
    const source = barsWithReversal();
    const confirmed: ConfirmedTechnicalSeries = {
      interval: 'daily',
      asOfDate: source[source.length - 1].date,
      bars: source.map((bar) => ({ date: bar.date, close: Number(bar.close) })),
      excludedInProgressBar: false,
      source: '东方财富',
    };
    const direct = calculateMacdFromConfirmedSeries(confirmed);
    const wrapped = calculateMacdPeriod(source, 'daily', contextFor(source));
    expect(direct.error).toBeUndefined();
    expect(direct.asOfDate).toBe(confirmed.asOfDate);
    expect(direct.dif).toBeCloseTo(wrapped.dif!, 12);
    expect(direct.dea).toBeCloseTo(wrapped.dea!, 12);
    expect(direct.barsUsed).toBe(200);
    expect(direct.emaSeedDate).toBe(source[0].date);
    expect(direct.preRollBars).toBe(165);
  });

  it('rejects conflicting duplicate dates instead of silently choosing the last row', () => {
    const source = barsWithReversal();
    const conflict = [...source, { ...source[source.length - 1], close: '99.999' }];
    const state = calculateMacdPeriod(conflict, 'daily', contextFor(source));
    expect(state.error).toContain('冲突收盘价');
  });

  it('describes the legacy multi-timeframe summary as DIF zero-axis position, not a full bullish/bearish verdict', () => {
    const source = barsWithReversal();
    const base = calculateMacdPeriod(source, 'daily', contextFor(source));
    const summary = summarizeMacdPeriods({
      monthly: { ...base, interval: 'monthly', zeroAxis: 'above' },
      weekly: { ...base, interval: 'weekly', zeroAxis: 'above' },
      daily: { ...base, interval: 'daily', zeroAxis: 'above' },
    });
    expect(summary.summary).toBe('三周期 DIF 位于零轴上方');
    expect(summary.summary).not.toBe('三周期偏多');
    expect(summary.summaryTone).toBe('neutral');
  });

  it('rejects malformed dates and non-positive closes in legacy MACD input', () => {
    const source = barsWithReversal();
    const badDate = [...source];
    badDate[5] = { ...badDate[5], date: 'not-a-date' };
    const badClose = [...source];
    badClose[5] = { ...badClose[5], close: '0' };
    const invalidDateState = calculateMacdPeriod(badDate, 'daily', contextFor(source));
    const invalidCloseState = calculateMacdPeriod(badClose, 'daily', contextFor(source));
    expect(invalidDateState.error).toContain('日期');
    expect(invalidDateState.availability).toBe('invalid-data');
    expect(invalidDateState.crossEvent).toBe('unknown');
    expect(invalidCloseState.error).toContain('收盘价');
    expect(invalidCloseState.availability).toBe('invalid-data');
    expect(invalidCloseState.crossEvent).toBe('unknown');
  });

  it('reuses date-aligned MACD history without changing the current snapshot', () => {
    const source = barsWithReversal();
    const confirmed: ConfirmedTechnicalSeries = {
      interval: 'daily',
      asOfDate: source[source.length - 1].date,
      bars: source.map((bar) => ({ date: bar.date, close: Number(bar.close) })),
      excludedInProgressBar: false,
      source: '东方财富',
    };
    const history = calculateMacdHistoryFromConfirmedSeries(confirmed);
    expect(calculateMacdFromConfirmedSeries(confirmed, history)).toEqual(calculateMacdFromConfirmedSeries(confirmed));
    const mismatched = history.map((point, index) => index === 0 ? { ...point, date: '1900-01-01' } : point);
    expect(calculateMacdFromConfirmedSeries(confirmed, mismatched).availability).toBe('invalid-data');
  });

  it('windowed snapshot matches the full history + state path exactly', () => {
    const source = barsWithReversal();
    const confirmed: ConfirmedTechnicalSeries = {
      interval: 'daily',
      asOfDate: source[source.length - 1].date,
      bars: source.map((bar) => ({ date: bar.date, close: Number(bar.close) })),
      excludedInProgressBar: false,
    };
    const fullHistory = calculateMacdHistoryFromConfirmedSeries(confirmed);
    const fullState = calculateMacdFromConfirmedSeries(confirmed, fullHistory);
    const windowed = calculateMacdSnapshotFromConfirmedSeries(confirmed, 10);
    expect(windowed.state).toEqual(fullState);
    expect(windowed.history).toEqual(fullHistory.slice(-10));

    const shortBars = confirmed.bars.slice(0, 20);
    const insufficient = calculateMacdSnapshotFromConfirmedSeries({
      ...confirmed,
      asOfDate: shortBars[shortBars.length - 1].date,
      bars: shortBars,
    }, 10);
    expect(insufficient.state.availability).toBe('insufficient-history');
    expect(insufficient.history).toEqual([]);

    const invalidOrder = calculateMacdSnapshotFromConfirmedSeries({
      ...confirmed,
      bars: [confirmed.bars[1], confirmed.bars[0], ...confirmed.bars.slice(2)],
    }, 10);
    expect(invalidOrder.state.availability).toBe('invalid-data');
    expect(invalidOrder.history).toEqual([]);
  });

  it('selectConfirmedMacdBars dedupes equal duplicate dates and sorts out-of-order input', () => {
    const source = barsWithReversal();
    const ordered = selectConfirmedMacdBars(source, 'daily', contextFor(source));
    expect(ordered.valid).toBe(true);
    if (!ordered.valid) return;
    const duplicated = [...source];
    duplicated.splice(5, 0, { ...source[5] });
    expect(selectConfirmedMacdBars(duplicated, 'daily', contextFor(source))).toEqual(ordered);
    const reversed = [...source].reverse();
    const sorted = selectConfirmedMacdBars(reversed, 'daily', contextFor(source));
    expect(sorted.valid).toBe(true);
    if (sorted.valid) expect(sorted.bars.map((entry) => entry.date)).toEqual(ordered.bars.map((entry) => entry.date));
  });

  it('returns date-aligned MACD history and the exact latest confirmed cross date', () => {
    const source = barsWithReversal();
    const confirmed: ConfirmedTechnicalSeries = {
      interval: 'daily',
      asOfDate: source[source.length - 1].date,
      bars: source.map((bar) => ({ date: bar.date, close: Number(bar.close) })),
      excludedInProgressBar: false,
      source: '东方财富',
    };
    const history = calculateMacdHistoryFromConfirmedSeries(confirmed);
    const state = calculateMacdFromConfirmedSeries(confirmed);
    const latest = history.at(-1)!;
    expect(history).toHaveLength(confirmed.bars.length);
    expect(history[0].date).toBe(confirmed.bars[0].date);
    expect(latest.date).toBe(confirmed.asOfDate);
    expect(latest.formulaReady).toBe(true);
    expect(latest.dif).toBeCloseTo(state.dif!, 12);
    expect(latest.dea).toBeCloseTo(state.dea!, 12);
    expect(latest.histogram).toBeCloseTo(state.histogram!, 12);
    expect(latest.lastCrossDate).toBe(state.lastCrossDate);
    expect(latest.arrangementStartDate).toBe(state.arrangementStartDate);
  });

});
