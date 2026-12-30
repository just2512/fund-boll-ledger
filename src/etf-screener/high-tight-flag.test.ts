import { describe, expect, it } from 'vitest';
import {
  evaluateHighTightFlag,
  type HighTightFlagBar,
} from './high-tight-flag';

function dateAt(index: number): string {
  return new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10);
}

interface ScenarioOptions {
  high40?: number;
  low40?: number;
  high10?: number;
  low10?: number;
  todayVolume?: number;
  priorVolume?: number;
}

function scenarioBars(options: ScenarioOptions = {}): HighTightFlagBar[] {
  const high40 = options.high40 ?? 100;
  const low40 = options.low40 ?? 50;
  const high10 = options.high10 ?? 90;
  const low10 = options.low10 ?? 81;
  const todayVolume = options.todayVolume ?? 59;
  const priorVolume = options.priorVolume ?? 100;
  const midHigh = Math.min(high40, high10);
  const midLow = Math.max(low40, low10);

  return Array.from({ length: 40 }, (_, index) => {
    const date = dateAt(index);
    if (index === 0) return { date, high: high40, low: midLow, volume: priorVolume };
    if (index === 1) return { date, high: midHigh, low: low40, volume: priorVolume };
    if (index >= 30) {
      return {
        date,
        high: high10,
        low: low10,
        volume: index === 39 ? todayVolume : priorVolume,
      };
    }
    return { date, high: midHigh, low: midLow, volume: priorVolume };
  });
}

function withBar(
  index: number,
  patch: Partial<HighTightFlagBar>,
): HighTightFlagBar[] {
  return scenarioBars().map((bar, barIndex) =>
    barIndex === index ? { ...bar, ...patch } : bar);
}

describe('Sequoia-X HighTightFlag pure calculation', () => {
  it('matches the five source conditions and uses only the trailing windows', () => {
    const bars = scenarioBars();
    expect(evaluateHighTightFlag({ bars })).toEqual({ status: 'MATCH' });

    const olderOutlier: HighTightFlagBar = {
      date: dateAt(-1),
      high: 1000,
      low: 1,
      volume: 1_000_000,
    };
    expect(evaluateHighTightFlag({ bars: [olderOutlier, ...bars] })).toEqual({ status: 'MATCH' });
  });

  it('enforces the 39/40-bar minimum history boundary', () => {
    expect(evaluateHighTightFlag({ bars: scenarioBars().slice(0, 39) })).toMatchObject({
      status: 'UNKNOWN',
      reason: 'INSUFFICIENT_HISTORY:required=40,available=39',
    });
    expect(evaluateHighTightFlag({ bars: scenarioBars() })).toEqual({ status: 'MATCH' });
  });

  it('enforces strict high40/low40 > 1.6', () => {
    expect(evaluateHighTightFlag({
      bars: scenarioBars({ high40: 80, high10: 70, low10: 65 }),
    })).toEqual({ status: 'NO_MATCH' });
    expect(evaluateHighTightFlag({
      bars: scenarioBars({ high40: 81, high10: 70, low10: 65 }),
    })).toEqual({ status: 'MATCH' });
  });

  it('enforces strict high10/low10 < 1.15', () => {
    expect(evaluateHighTightFlag({
      bars: scenarioBars({ high10: 92, low10: 80 }),
    })).toEqual({ status: 'NO_MATCH' });
    expect(evaluateHighTightFlag({
      bars: scenarioBars({ high10: 91.99, low10: 80 }),
    })).toEqual({ status: 'MATCH' });
  });

  it('enforces inclusive low10 >= high40 * 0.8', () => {
    expect(evaluateHighTightFlag({
      bars: scenarioBars({ high10: 90, low10: 80 }),
    })).toEqual({ status: 'MATCH' });
    expect(evaluateHighTightFlag({
      bars: scenarioBars({ high10: 90, low10: 79.99 }),
    })).toEqual({ status: 'NO_MATCH' });
  });

  it('uses the prior-20 volume mean excluding today and strict 0.6 shrink boundary', () => {
    expect(evaluateHighTightFlag({
      bars: scenarioBars({ todayVolume: 60 }),
    })).toEqual({ status: 'NO_MATCH' });
    // Prior 20 mean is 100, so 59 < 60 matches. If today were included in the mean,
    // the threshold would be about 58.83 and this fixture would not match.
    expect(evaluateHighTightFlag({
      bars: scenarioBars({ todayVolume: 59 }),
    })).toEqual({ status: 'MATCH' });
  });

  it('returns UNKNOWN for missing high, low or volume fields', () => {
    const cases: Array<[string, HighTightFlagBar[]]> = [
      ['missing high', withBar(10, { high: undefined })],
      ['missing low', withBar(10, { low: undefined })],
      ['missing volume', withBar(10, { volume: undefined })],
    ];
    for (const [label, bars] of cases) {
      const result = evaluateHighTightFlag({ bars });
      expect(result.status, label).toBe('UNKNOWN');
      expect(result.reason, label).toContain('MISSING_FIELDS');
    }
  });

  it('returns UNKNOWN for NaN, non-positive price, inverted price and invalid volume', () => {
    const cases: Array<[string, HighTightFlagBar[]]> = [
      ['NaN high', withBar(35, { high: Number.NaN })],
      ['NaN low', withBar(35, { low: Number.NaN })],
      ['zero high', withBar(35, { high: 0 })],
      ['zero low', withBar(35, { low: 0 })],
      ['negative high', withBar(5, { high: -1 })],
      ['inverted high/low', withBar(35, { high: 70, low: 85 })],
      ['NaN volume', withBar(5, { volume: Number.NaN })],
      ['negative volume', withBar(5, { volume: -1 })],
    ];
    for (const [label, bars] of cases) {
      const result = evaluateHighTightFlag({ bars });
      expect(result.status, label).toBe('UNKNOWN');
      expect(result.reason, label).toContain('INVALID_HISTORY');
    }
  });

  it('returns UNKNOWN for invalid, duplicate or unordered dates', () => {
    const invalidDate = withBar(39, { date: '2025-02-30' });
    expect(evaluateHighTightFlag({ bars: invalidDate })).toEqual({
      status: 'UNKNOWN',
      reason: 'INVALID_HISTORY:2025-02-30',
    });

    const malformedDate = withBar(5, { date: 'not-a-date' });
    expect(evaluateHighTightFlag({ bars: malformedDate })).toEqual({
      status: 'UNKNOWN',
      reason: 'INVALID_HISTORY:not-a-date',
    });

    const duplicate = scenarioBars();
    duplicate[20].date = duplicate[19].date;
    expect(evaluateHighTightFlag({ bars: duplicate })).toMatchObject({
      status: 'UNKNOWN',
      reason: expect.stringContaining('duplicate_or_unordered'),
    });

    const unordered = scenarioBars();
    const firstDate = unordered[19].date;
    unordered[19].date = unordered[20].date;
    unordered[20].date = firstDate;
    expect(evaluateHighTightFlag({ bars: unordered })).toMatchObject({
      status: 'UNKNOWN',
      reason: expect.stringContaining('duplicate_or_unordered'),
    });
  });

  it('rejects invalid asOfDate and ignores bars after the cutoff', () => {
    expect(evaluateHighTightFlag({
      bars: scenarioBars(),
      asOfDate: '2025-02-30',
    })).toEqual({ status: 'UNKNOWN', reason: 'INVALID_AS_OF_DATE' });
    expect(evaluateHighTightFlag({
      bars: scenarioBars(),
      asOfDate: 'not-a-date',
    })).toEqual({ status: 'UNKNOWN', reason: 'INVALID_AS_OF_DATE' });

    const bars = scenarioBars();
    const cutoff = bars[bars.length - 1].date;
    const futureBar: HighTightFlagBar = {
      date: dateAt(40),
      high: 500,
      low: 80,
      volume: 1000,
    };
    const withFuture = [...bars, futureBar];
    expect(evaluateHighTightFlag({ bars: withFuture, asOfDate: cutoff })).toEqual({ status: 'MATCH' });
    expect(evaluateHighTightFlag({ bars: withFuture })).toEqual({ status: 'NO_MATCH' });
    expect(evaluateHighTightFlag({
      bars,
      asOfDate: dateAt(38),
    })).toMatchObject({
      status: 'UNKNOWN',
      reason: 'INSUFFICIENT_HISTORY:required=40,available=39',
    });
  });
});
