import { describe, expect, it, vi } from 'vitest';
import type { DailyBar } from './history';
import type { AssetType, StrategyResult } from './types';
import { runStrategyPipeline } from './strategy-pipeline';
import {
  HIGH_TIGHT_FLAG_PARAMETERS_BY_ASSET,
  HIGH_TIGHT_FLAG_STRATEGY_DEFINITION,
  HIGH_TIGHT_FLAG_STRATEGY_ID,
  MA_VOLUME_PARAMETERS_BY_ASSET,
  MA_VOLUME_STRATEGY_DEFINITION,
  MA_VOLUME_STRATEGY_ID,
  TURTLE_TRADE_PARAMETERS_BY_ASSET,
  TURTLE_TRADE_STRATEGY_DEFINITION,
  TURTLE_TRADE_STRATEGY_ID,
  evaluateHighTightFlagStrategy,
  evaluateMaVolumeStrategy,
  evaluateTurtleTradeStrategy,
} from './sequoia-strategies';

function dateAt(index: number): string {
  return new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10);
}

function bar(index: number, close: number, overrides: Partial<DailyBar> = {}): DailyBar {
  return {
    date: dateAt(index),
    open: close,
    high: close + 0.2,
    low: close - 0.2,
    close,
    volume: 1000,
    amount: 100_000_000,
    ...overrides,
  };
}

function maVolumeGoldenCrossBars(): DailyBar[] {
  const closes = [
    ...Array.from({ length: 15 }, () => 10),
    ...Array.from({ length: 5 }, () => 9),
    20,
  ];
  return closes.map((close, index) => bar(index, close, {
    volume: index === closes.length - 1 ? 200 : 100,
    amount: 50_000_000,
  }));
}

function turtleBreakoutBars(): DailyBar[] {
  return Array.from({ length: 21 }, (_, index) => {
    const latest = index === 20;
    return bar(index, latest ? 12 : 10, {
      open: 10,
      high: latest ? 12.2 : 10.2,
      low: latest ? 9.5 : 9.8,
      volume: 1000,
      amount: latest ? 150_000_000 : 50_000_000,
    });
  });
}

describe('Sequoia-X MaVolume strategy', () => {
  it('matches MA5 crossing above MA20 with volume > 1.5x the 20-day volume mean', () => {
    const bars = maVolumeGoldenCrossBars();
    expect(evaluateMaVolumeStrategy({ bars, assetType: 'stock' })).toEqual({
      strategyId: MA_VOLUME_STRATEGY_ID, assetType: 'stock', status: 'MATCH',
    });
    expect(evaluateMaVolumeStrategy({ bars, assetType: 'etf' })).toEqual({
      strategyId: MA_VOLUME_STRATEGY_ID, assetType: 'etf', status: 'MATCH',
    });
  });

  it('keeps cross strict and volume equality as NO_MATCH', () => {
    const flat = Array.from({ length: 21 }, (_, index) => bar(index, 10, { volume: 100, amount: 1_000_000 }));
    expect(evaluateMaVolumeStrategy({ bars: flat, assetType: 'stock' }).status).toBe('NO_MATCH');

    const bars = maVolumeGoldenCrossBars();
    bars[bars.length - 1].volume = 150;
    expect(evaluateMaVolumeStrategy({ bars, assetType: 'stock' }).status).toBe('NO_MATCH');
  });

  it('returns UNKNOWN for insufficient history, close-only history or missing volume', () => {
    const bars = maVolumeGoldenCrossBars();
    expect(evaluateMaVolumeStrategy({ bars: bars.slice(0, 20), assetType: 'stock' })).toMatchObject({
      status: 'UNKNOWN', reason: 'INSUFFICIENT_HISTORY:required=21,available=20',
    });
    const closeOnly = bars.map(({ date, close }) => ({ date, close }));
    expect(evaluateMaVolumeStrategy({ bars: closeOnly, assetType: 'stock' })).toMatchObject({
      status: 'UNKNOWN', reason: 'MISSING_OHLCV',
    });
    const missingVolume = bars.map((copy, index) => index === 19 ? { ...copy, volume: undefined } : copy);
    expect(evaluateMaVolumeStrategy({ bars: missingVolume, assetType: 'stock' })).toMatchObject({
      status: 'UNKNOWN', reason: 'MISSING_OHLCV',
    });
  });

  it('uses asOfDate cutoff so later bars cannot leak into the evaluation', () => {
    const bars = maVolumeGoldenCrossBars();
    const matchedDate = bars[bars.length - 1].date;
    const withFuture = [...bars, bar(21, 100, { volume: 100, amount: 50_000_000 })];
    expect(evaluateMaVolumeStrategy({ bars: withFuture, assetType: 'stock', asOfDate: matchedDate }).status).toBe('MATCH');
    expect(evaluateMaVolumeStrategy({ bars: withFuture, assetType: 'stock' }).status).not.toBe('MATCH');
    expect(evaluateMaVolumeStrategy({ bars, assetType: 'stock', asOfDate: '2025-13-40' })).toMatchObject({
      status: 'UNKNOWN', reason: 'INVALID_AS_OF_DATE',
    });
  });

  it('keeps stock and ETF parameters as separate objects', () => {
    expect(MA_VOLUME_PARAMETERS_BY_ASSET.stock).not.toBe(MA_VOLUME_PARAMETERS_BY_ASSET.etf);
    expect(MA_VOLUME_PARAMETERS_BY_ASSET.stock).toEqual({ fastWindow: 5, slowWindow: 20, volumeWindow: 20, volumeMultiplier: 1.5 });
    expect(MA_VOLUME_STRATEGY_DEFINITION.parametersByAsset.stock).not.toBe(MA_VOLUME_STRATEGY_DEFINITION.parametersByAsset.etf);
  });
});

describe('Sequoia-X TurtleTrade strategy', () => {
  it('matches prior-20-high breakout, amount > 100M, bullish candle and close > previous close', () => {
    const bars = turtleBreakoutBars();
    expect(evaluateTurtleTradeStrategy({ bars, assetType: 'stock' })).toEqual({
      strategyId: TURTLE_TRADE_STRATEGY_ID, assetType: 'stock', status: 'MATCH',
    });
    expect(evaluateTurtleTradeStrategy({ bars, assetType: 'etf' })).toEqual({
      strategyId: TURTLE_TRADE_STRATEGY_ID, assetType: 'etf', status: 'MATCH',
    });
  });

  it('treats boundary equality as NO_MATCH for breakout, amount, candle body and true-up', () => {
    const breakoutBoundary = turtleBreakoutBars();
    breakoutBoundary[20] = { ...breakoutBoundary[20], close: 10.2, high: 10.2, open: 10, low: 9.8 };
    expect(evaluateTurtleTradeStrategy({ bars: breakoutBoundary, assetType: 'stock' }).status).toBe('NO_MATCH');

    const amountBoundary = turtleBreakoutBars();
    amountBoundary[20].amount = 100_000_000;
    expect(evaluateTurtleTradeStrategy({ bars: amountBoundary, assetType: 'stock' }).status).toBe('NO_MATCH');

    const doji = turtleBreakoutBars();
    doji[20] = { ...doji[20], open: 12, close: 12, high: 12.2, low: 11.8 };
    expect(evaluateTurtleTradeStrategy({ bars: doji, assetType: 'stock' }).status).toBe('NO_MATCH');

    const flatClose = turtleBreakoutBars();
    for (let index = 0; index < 20; index += 1) {
      flatClose[index] = { ...flatClose[index], close: 12, high: 12.2 };
    }
    flatClose[20] = { ...flatClose[20], close: 12, open: 10, high: 12.2, low: 9.5 };
    expect(evaluateTurtleTradeStrategy({ bars: flatClose, assetType: 'stock' }).status).toBe('NO_MATCH');
  });

  it('returns UNKNOWN for insufficient history, close-only history and source-quality failures', () => {
    const bars = turtleBreakoutBars();
    expect(evaluateTurtleTradeStrategy({ bars: bars.slice(0, 20), assetType: 'stock' })).toMatchObject({
      status: 'UNKNOWN', reason: 'INSUFFICIENT_HISTORY:required=21,available=20',
    });
    const closeOnly = bars.map(({ date, close }) => ({ date, close }));
    expect(evaluateTurtleTradeStrategy({ bars: closeOnly, assetType: 'stock' })).toMatchObject({
      status: 'UNKNOWN', reason: 'MISSING_OHLCV',
    });
    const unordered = [bars[1], bars[0], ...bars.slice(2)];
    expect(evaluateTurtleTradeStrategy({ bars: unordered, assetType: 'stock' })).toMatchObject({
      status: 'UNKNOWN', reason: expect.stringContaining('INVALID_HISTORY'),
    });
    const invalidClose = bars.map((copy) => ({ ...copy }));
    invalidClose[20].close = 0;
    expect(evaluateTurtleTradeStrategy({ bars: invalidClose, assetType: 'stock' })).toMatchObject({
      status: 'UNKNOWN', reason: expect.stringContaining('INVALID_HISTORY'),
    });
  });

  it('allows explicit per-asset parameters overriding the defaults', () => {
    const bars = turtleBreakoutBars();
    bars[20].amount = 50_000_000;
    expect(evaluateTurtleTradeStrategy({ bars, assetType: 'etf' }).status).toBe('NO_MATCH');
    expect(evaluateTurtleTradeStrategy({
      bars, assetType: 'etf', parameters: { ...TURTLE_TRADE_PARAMETERS_BY_ASSET.etf, minAmount: 10_000_000 },
    }).status).toBe('MATCH');
    expect(TURTLE_TRADE_PARAMETERS_BY_ASSET.stock).not.toBe(TURTLE_TRADE_PARAMETERS_BY_ASSET.etf);
  });
});

describe('Sequoia-X HighTightFlag strategy (ETF-only)', () => {
  function highTightBars(overrides: { todayVolume?: number } = {}): DailyBar[] {
    const todayVolume = overrides.todayVolume ?? 59;
    return Array.from({ length: 40 }, (_, index) => {
      const high = index === 0 ? 100 : 90;
      const low = index === 1 ? 50 : index >= 30 ? 81 : 81;
      const close = Number(((high + low) / 2).toFixed(6));
      return bar(index, close, {
        open: close,
        high,
        low,
        volume: index === 39 ? todayVolume : 100,
        amount: 100_000_000,
      });
    });
  }

  it('matches the five verified conditions and maps UNKNOWN reasons through', () => {
    expect(evaluateHighTightFlagStrategy({ bars: highTightBars(), assetType: 'etf' })).toEqual({
      strategyId: HIGH_TIGHT_FLAG_STRATEGY_ID,
      assetType: 'etf',
      status: 'MATCH',
    });
    expect(evaluateHighTightFlagStrategy({ bars: highTightBars({ todayVolume: 60 }), assetType: 'etf' })).toEqual({
      strategyId: HIGH_TIGHT_FLAG_STRATEGY_ID,
      assetType: 'etf',
      status: 'NO_MATCH',
    });
    expect(evaluateHighTightFlagStrategy({ bars: highTightBars().slice(0, 39), assetType: 'etf' })).toEqual({
      strategyId: HIGH_TIGHT_FLAG_STRATEGY_ID,
      assetType: 'etf',
      status: 'UNKNOWN',
      reason: 'INSUFFICIENT_HISTORY:required=40,available=39',
    });
    const missingHigh = highTightBars().map((item, index) =>
      index === 10 ? { ...item, high: undefined } : item);
    expect(evaluateHighTightFlagStrategy({ bars: missingHigh, assetType: 'etf' })).toMatchObject({
      status: 'UNKNOWN',
      reason: expect.stringContaining('MISSING_FIELDS'),
    });
    expect(evaluateHighTightFlagStrategy({
      bars: highTightBars(),
      assetType: 'etf',
      asOfDate: '2025-02-30',
    })).toEqual({
      strategyId: HIGH_TIGHT_FLAG_STRATEGY_ID,
      assetType: 'etf',
      status: 'UNKNOWN',
      reason: 'INVALID_AS_OF_DATE',
    });
  });

  it('declares a 40-bar ETF-only definition with no stock parameters', () => {
    expect(HIGH_TIGHT_FLAG_STRATEGY_DEFINITION).toMatchObject({
      id: HIGH_TIGHT_FLAG_STRATEGY_ID,
      algorithmVersion: 'sequoia-high-tight-flag-v1',
      supportedAssets: ['etf'],
      requiredFields: ['close', 'high', 'low', 'volume'],
      requiredIndicators: [],
      requiredBars: 40,
    });
    expect(HIGH_TIGHT_FLAG_STRATEGY_DEFINITION.parametersByAsset.stock).toBeUndefined();
    expect(HIGH_TIGHT_FLAG_STRATEGY_DEFINITION.parametersByAsset.etf).toEqual(HIGH_TIGHT_FLAG_PARAMETERS_BY_ASSET.etf);
    expect(HIGH_TIGHT_FLAG_PARAMETERS_BY_ASSET.etf).toEqual({
      momentumWindow: 40,
      consolidationWindow: 10,
      volumeWindow: 20,
      momentumMultiplier: 1.6,
      consolidationRatio: 1.15,
      highLevelRatio: 0.8,
      volumeShrinkRatio: 0.6,
    });
    expect(evaluateHighTightFlagStrategy({ bars: highTightBars(), assetType: 'stock' })).toEqual({
      strategyId: HIGH_TIGHT_FLAG_STRATEGY_ID,
      assetType: 'stock',
      status: 'N/A',
      reason: 'STRATEGY_NOT_SUPPORTED_FOR_ASSET',
    });
  });
});

describe('Sequoia reusable strategy definitions reuse the existing pipeline', () => {
  it('executes both definitions through runStrategyPipeline with OHLCV readiness evidence', () => {
    const bars = maVolumeGoldenCrossBars();
    const evidence = {
      availableFields: ['open', 'high', 'low', 'close', 'volume', 'amount'],
      availableIndicators: [],
      availableBars: bars.length,
      instrumentStatus: 'active' as const,
      adjustment: 'none' as const,
    };
    const output = runStrategyPipeline({
      assetType: 'etf',
      definitions: [MA_VOLUME_STRATEGY_DEFINITION, TURTLE_TRADE_STRATEGY_DEFINITION],
      evidence,
      combine: 'AND',
      execute: (definition, assetType): StrategyResult =>
        definition.id === MA_VOLUME_STRATEGY_ID
          ? evaluateMaVolumeStrategy({ bars, assetType: assetType as AssetType })
          : evaluateTurtleTradeStrategy({ bars: turtleBreakoutBars(), assetType: assetType as AssetType }),
    });
    expect(output.results.map((result) => result.status)).toEqual(['MATCH', 'MATCH']);
    expect(output.aggregate.status).toBe('MATCH');
  });

  it('keeps an open executor hook and rejects execution when OHLCV fields are missing from readiness', () => {
    const execute = vi.fn();
    const output = runStrategyPipeline({
      assetType: 'etf',
      definitions: [MA_VOLUME_STRATEGY_DEFINITION],
      evidence: {
        availableFields: ['close'],
        availableIndicators: [],
        availableBars: 30,
        instrumentStatus: 'active',
        adjustment: 'none',
      },
      combine: 'AND',
      execute,
    });
    expect(execute).not.toHaveBeenCalled();
    expect(output.results[0]).toMatchObject({ status: 'UNKNOWN', reason: expect.stringContaining('MISSING_FIELD') });
  });
});
