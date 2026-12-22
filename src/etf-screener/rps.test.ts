import { describe, expect, it } from 'vitest';
import type { AssetType } from './types';
import {
  evaluateRpsBreakout,
  type RpsPriceBar,
  type RpsSecurityHistory,
} from './rps';

function dateAt(index: number): string {
  return new Date(Date.UTC(2024, 0, 1 + index)).toISOString().slice(0, 10);
}

function monotonicBars(
  count: number,
  startClose: number,
  endClose: number,
  options: { high?: number | ((close: number) => number); latestHigh?: number } = {},
): RpsPriceBar[] {
  return Array.from({ length: count }, (_, index) => {
    const ratio = count === 1 ? 0 : index / (count - 1);
    const close = startClose + (endClose - startClose) * ratio;
    const high = options.high === undefined
      ? close * 1.05
      : typeof options.high === 'function' ? options.high(close) : options.high;
    return {
      date: dateAt(index),
      close: Number(close.toFixed(6)),
      high: index === count - 1 && options.latestHigh !== undefined ? options.latestHigh : Number(high.toFixed(6)),
    };
  });
}

function history(
  symbol: string,
  assetType: AssetType,
  bars: RpsPriceBar[],
): RpsSecurityHistory {
  return { symbol, assetType, bars };
}

describe('RPS trailing return and cross-sectional ranking', () => {
  it('computes the 120-row trailing return from close/close[120 rows ago] and ranks a single symbol at 100', () => {
    const bars = monotonicBars(121, 100, 120);
    const [result] = evaluateRpsBreakout([history('000001', 'stock', bars)]);
    expect(result.status).toBe('MATCH');
    expect(result.periodReturn).toBeCloseTo(0.2, 10);
    expect(result.rps).toBe(100);
    expect(result.rollingHigh).toBeCloseTo(120 * 1.05, 6);
  });

  it('ranks stock and ETF pools independently and never mixes them', () => {
    const results = evaluateRpsBreakout([
      history('S_STRONG', 'stock', monotonicBars(121, 100, 120)),
      history('S_FLAT', 'stock', monotonicBars(121, 100, 100)),
      history('E_MID', 'etf', monotonicBars(121, 100, 105)),
    ]);
    const bySymbol = Object.fromEntries(results.map((result) => [result.symbol, result]));
    expect(bySymbol.S_STRONG).toMatchObject({ assetType: 'stock', status: 'MATCH', rps: 100 });
    expect(bySymbol.S_FLAT).toMatchObject({ assetType: 'stock', status: 'NO_MATCH', rps: 50 });
    expect(bySymbol.E_MID).toMatchObject({ assetType: 'etf', status: 'MATCH', rps: 100 });
    expect(bySymbol.E_MID.periodReturn).toBeCloseTo(0.05, 10);
  });

  it('uses average rank for ties (pandas rank(pct=True) * 100)', () => {
    const results = evaluateRpsBreakout([
      history('A', 'stock', monotonicBars(121, 100, 110)),
      history('B', 'stock', monotonicBars(121, 100, 110)),
      history('C', 'stock', monotonicBars(121, 100, 120)),
    ]);
    expect(results.map((result) => result.rps)).toEqual([50, 50, 100]);
    expect(results.map((result) => result.status)).toEqual(['NO_MATCH', 'NO_MATCH', 'MATCH']);
  });

  it('uses the Sequoia-X breakout boundary close >= rollingHigh * 0.90 and RPS >= 90', () => {
    const boundary = monotonicBars(121, 100, 90, { high: 100, latestHigh: 100 });
    const exact = evaluateRpsBreakout([history('BOUNDARY', 'stock', boundary)]);
    expect(exact[0]).toMatchObject({ status: 'MATCH', rps: 100, rollingHigh: 100 });

    const below = monotonicBars(121, 100, 89.99, { high: 100, latestHigh: 100 });
    expect(evaluateRpsBreakout([history('BELOW', 'stock', below)])[0].status).toBe('NO_MATCH');

    const lowRps = evaluateRpsBreakout([
      history('LOW', 'stock', monotonicBars(121, 100, 90)),
      history('HIGH', 'stock', monotonicBars(121, 100, 130)),
    ]);
    expect(lowRps.find((result) => result.symbol === 'LOW')).toMatchObject({ status: 'NO_MATCH', rps: 50 });
  });
});

describe('RPS UNKNOWN semantics and data quality', () => {
  it('returns UNKNOWN for insufficient history, missing latest bar, invalid close and no usable high data', () => {
    const poolBars = monotonicBars(121, 100, 110);
    const shortWithLatestDate = poolBars.slice(0, 120).map((bar, index) => ({ ...bar, date: dateAt(index + 1) }));
    const results = evaluateRpsBreakout([
      history('SHORT', 'stock', shortWithLatestDate),
      history('LATE', 'stock', poolBars.slice(0, 120)),
      history('GOOD', 'stock', poolBars),
      history('BAD_CLOSE', 'stock', poolBars.map((bar, index) => index === 3 ? { ...bar, close: 0 } : bar)),
      history('NO_HIGH', 'stock', monotonicBars(121, 100, 130).map(({ date, close }) => ({ date, close }))),
    ]);
    const bySymbol = Object.fromEntries(results.map((result) => [result.symbol, result]));
    expect(bySymbol.SHORT).toMatchObject({
      status: 'UNKNOWN', reason: 'INSUFFICIENT_HISTORY:required=121,available=120',
    });
    expect(bySymbol.LATE).toMatchObject({
      status: 'UNKNOWN', reason: expect.stringContaining('MISSING_LATEST_BAR'),
    });
    expect(bySymbol.BAD_CLOSE).toMatchObject({
      status: 'UNKNOWN', reason: expect.stringContaining('INVALID_HISTORY'),
    });
    expect(bySymbol.NO_HIGH).toMatchObject({ status: 'UNKNOWN', reason: 'MISSING_HIGH' });
    expect(bySymbol.GOOD).toMatchObject({ status: 'NO_MATCH', rps: 50 });
  });

  it('honors min_periods for partial highs and keeps high-incomplete returns in the RPS denominator', () => {
    const lowReturn = monotonicBars(121, 100, 110);
    const highReturn = monotonicBars(121, 100, 130).map((bar, index) =>
      index < 62 ? { date: bar.date, close: bar.close } : bar,
    );

    const ranked = evaluateRpsBreakout([
      history('LOW_RETURN', 'etf', lowReturn),
      history('HIGH_RETURN_NO_HIGH', 'etf', highReturn),
    ]);
    const bySymbol = Object.fromEntries(ranked.map((result) => [result.symbol, result]));

    // The high-return symbol has only 59 usable highs in the 120-bar window,
    // but its valid close return still ranks the pool; it must not turn LOW_RETURN
    // from the correct 50th percentile into an artificial 100th percentile.
    expect(bySymbol.LOW_RETURN).toMatchObject({ status: 'NO_MATCH', rps: 50 });
    expect(bySymbol.HIGH_RETURN_NO_HIGH).toMatchObject({
      status: 'UNKNOWN',
      rps: 100,
      reason: 'INSUFFICIENT_HIGH_HISTORY:required=60,available=59',
    });

    const exactlyMinimumHighs = monotonicBars(121, 100, 130).map((bar, index) =>
      index < 61 ? { date: bar.date, close: bar.close } : bar,
    );
    const minimumResult = evaluateRpsBreakout([
      history('MINIMUM_HIGH', 'etf', exactlyMinimumHighs),
    ]);
    expect(minimumResult[0]).toMatchObject({ status: 'MATCH', rps: 100 });
    expect(minimumResult[0].rollingHigh).toBeDefined();
  });

  it('ignores bars after asOfDate to prevent future-data leakage', () => {
    const bars = monotonicBars(121, 100, 110);
    const cutoff = bars[bars.length - 1].date;
    const withFuture = [
      ...bars,
      { date: dateAt(121), close: 999, high: 999 },
    ];
    const atCutoff = evaluateRpsBreakout([history('X', 'stock', withFuture)], { asOfDate: cutoff });
    expect(atCutoff[0].status).toBe('MATCH');
    expect(atCutoff[0].periodReturn).toBeCloseTo(0.1, 10);
    const withFutureResult = evaluateRpsBreakout([history('X', 'stock', withFuture)]);
    expect(withFutureResult[0].periodReturn).toBeGreaterThan(5);
  });

  it('rejects invalid parameters and duplicate symbols instead of guessing', () => {
    const bars = monotonicBars(121, 100, 110);
    expect(evaluateRpsBreakout([history('X', 'stock', bars)], { period: 1 })[0]).toMatchObject({
      status: 'UNKNOWN', reason: 'INVALID_PARAMETERS:period',
    });
    expect(evaluateRpsBreakout([history('X', 'stock', bars)], { threshold: 101 })[0]).toMatchObject({
      status: 'UNKNOWN', reason: 'INVALID_PARAMETERS:threshold',
    });
    const duplicate = evaluateRpsBreakout([
      history('X', 'stock', bars),
      history('X', 'stock', bars),
    ]);
    expect(duplicate.map((result) => result.status)).toEqual(['UNKNOWN', 'UNKNOWN']);
    expect(duplicate[0].reason).toBe('DUPLICATE_SYMBOL_IN_POOL');
  });
});
