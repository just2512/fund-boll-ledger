/**
 * Sequoia-X reusable price/volume strategies, implemented from the verified
 * Sequoia-X source (commit 1bc54e5617b25f3c2c27ffb67750f45e4292bc32):
 * - sequoia_x/strategy/ma_volume.py
 * - sequoia_x/strategy/turtle_trade.py
 * - sequoia_x/strategy/high_tight_flag.py (via ./high-tight-flag, ETF-only)
 *
 * Pure calculation only: no UI, storage, provider, scheduler, or generic DSL.
 */
import {
  hasCompleteOhlcv,
  type DailyBar,
} from './history';
import { evaluateHighTightFlag } from './high-tight-flag';
import { isIsoDate } from '../iso-date';
import { HIGH_TIGHT_FLAG_STRATEGY_ID } from './types';
import type { AssetType, StrategyDefinition, StrategyResult } from './types';

export { HIGH_TIGHT_FLAG_STRATEGY_ID };
export const MA_VOLUME_STRATEGY_ID = 'sequoia-ma-volume';
export const TURTLE_TRADE_STRATEGY_ID = 'sequoia-turtle-trade';

export interface MaVolumeParameters {
  fastWindow: number;
  slowWindow: number;
  volumeWindow: number;
  volumeMultiplier: number;
}

export interface TurtleTradeParameters {
  breakoutWindow: number;
  minAmount: number;
  requireBullishCandle: boolean;
  requireCloseAbovePreviousClose: boolean;
}

export interface StrategyEvaluationInput<P> {
  bars: readonly DailyBar[];
  assetType: AssetType;
  /** Restrict computation to bars on or before this date; protects against future leakage. */
  asOfDate?: string;
  /** Explicit per-asset parameters override the asset default table when provided. */
  parameters?: P;
}

/** Sequoia-X ma_volume.py exact source values: MA5 / MA20 / volume MA20 / 1.5x. */
export const MA_VOLUME_SOURCE_PARAMETERS: Readonly<MaVolumeParameters> = {
  fastWindow: 5,
  slowWindow: 20,
  volumeWindow: 20,
  volumeMultiplier: 1.5,
};

/**
 * Stock and ETF parameter objects are intentionally separate. Both start from
 * the verified Sequoia-X source values; no unverified asset-specific tuning is
 * hidden in a shared object.
 */
export const MA_VOLUME_PARAMETERS_BY_ASSET: Readonly<Record<AssetType, Readonly<MaVolumeParameters>>> = {
  stock: { ...MA_VOLUME_SOURCE_PARAMETERS },
  etf: { ...MA_VOLUME_SOURCE_PARAMETERS },
};

/** Sequoia-X turtle_trade.py exact source values: 20-day breakout, amount > 100M. */
export const TURTLE_TRADE_SOURCE_PARAMETERS: Readonly<TurtleTradeParameters> = {
  breakoutWindow: 20,
  minAmount: 100_000_000,
  requireBullishCandle: true,
  requireCloseAbovePreviousClose: true,
};

/**
 * Stock and ETF parameter objects are separate. Sequoia-X's `turnover` column is
 * populated from the provider's `amount` (yuan) field. No ETF-specific threshold
 * has been invented; callers may pass explicit ETF parameters when verified.
 */
export const TURTLE_TRADE_PARAMETERS_BY_ASSET: Readonly<Record<AssetType, Readonly<TurtleTradeParameters>>> = {
  stock: { ...TURTLE_TRADE_SOURCE_PARAMETERS },
  etf: { ...TURTLE_TRADE_SOURCE_PARAMETERS },
};

export const MA_VOLUME_STRATEGY_DEFINITION: StrategyDefinition = {
  id: MA_VOLUME_STRATEGY_ID,
  name: 'Sequoia-X 均线放量',
  algorithmVersion: 'sequoia-ma-volume-v1',
  supportedAssets: ['stock', 'etf'],
  requiredFields: ['open', 'high', 'low', 'close', 'volume', 'amount'],
  requiredIndicators: [],
  requiredBars: Math.max(
    MA_VOLUME_SOURCE_PARAMETERS.slowWindow + 1,
    MA_VOLUME_SOURCE_PARAMETERS.fastWindow + 1,
    MA_VOLUME_SOURCE_PARAMETERS.volumeWindow,
  ),
  parametersByAsset: {
    stock: MA_VOLUME_PARAMETERS_BY_ASSET.stock,
    etf: MA_VOLUME_PARAMETERS_BY_ASSET.etf,
  },
};

export const TURTLE_TRADE_STRATEGY_DEFINITION: StrategyDefinition = {
  id: TURTLE_TRADE_STRATEGY_ID,
  name: 'Sequoia-X 海龟突破',
  algorithmVersion: 'sequoia-turtle-trade-v1',
  supportedAssets: ['stock', 'etf'],
  requiredFields: ['open', 'high', 'low', 'close', 'volume', 'amount'],
  requiredIndicators: [],
  requiredBars: TURTLE_TRADE_SOURCE_PARAMETERS.breakoutWindow + 1,
  parametersByAsset: {
    stock: TURTLE_TRADE_PARAMETERS_BY_ASSET.stock,
    etf: TURTLE_TRADE_PARAMETERS_BY_ASSET.etf,
  },
};

export interface HighTightFlagParameters {
  momentumWindow: number;
  consolidationWindow: number;
  volumeWindow: number;
  momentumMultiplier: number;
  consolidationRatio: number;
  highLevelRatio: number;
  volumeShrinkRatio: number;
}

/** Sequoia-X high_tight_flag.py exact source constants; there are no externalized parameters. */
export const HIGH_TIGHT_FLAG_SOURCE_PARAMETERS: Readonly<HighTightFlagParameters> = {
  momentumWindow: 40,
  consolidationWindow: 10,
  volumeWindow: 20,
  momentumMultiplier: 1.6,
  consolidationRatio: 1.15,
  highLevelRatio: 0.8,
  volumeShrinkRatio: 0.6,
};

/**
 * ETF-only applicability: the five conditions use only same-source unadjusted
 * daily high/low/volume ratios (see high-tight-flag.ts evidence comment) and no
 * stock-only input. Stock has no parameter set and inherits nothing.
 */
export const HIGH_TIGHT_FLAG_PARAMETERS_BY_ASSET: Readonly<Record<'etf', Readonly<HighTightFlagParameters>>> = {
  etf: { ...HIGH_TIGHT_FLAG_SOURCE_PARAMETERS },
};

export const HIGH_TIGHT_FLAG_STRATEGY_DEFINITION: StrategyDefinition = {
  id: HIGH_TIGHT_FLAG_STRATEGY_ID,
  name: 'Sequoia-X 高紧旗形',
  algorithmVersion: 'sequoia-high-tight-flag-v1',
  supportedAssets: ['etf'],
  requiredFields: ['close', 'high', 'low', 'volume'],
  requiredIndicators: [],
  requiredBars: HIGH_TIGHT_FLAG_SOURCE_PARAMETERS.momentumWindow,
  parametersByAsset: {
    etf: HIGH_TIGHT_FLAG_PARAMETERS_BY_ASSET.etf,
  },
};

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function unknown(
  strategyId: string,
  assetType: AssetType,
  reason: string,
): StrategyResult {
  return { strategyId, assetType, status: 'UNKNOWN', reason };
}

type PreparedSeries =
  | { ok: true; bars: readonly DailyBar[] }
  | { ok: false; reason: string };

/**
 * Validate the selected history and apply the as-of cutoff before any rolling
 * calculation. Non-chronological or duplicate dates are data-quality failures,
 * not silently sorted away.
 */
function prepareSeries(bars: readonly DailyBar[], asOfDate?: string): PreparedSeries {
  if (asOfDate !== undefined && !isIsoDate(asOfDate)) {
    return { ok: false, reason: 'INVALID_AS_OF_DATE' };
  }
  const selected = asOfDate === undefined ? bars : bars.filter((bar) => bar.date <= asOfDate);
  if (selected.length === 0) return { ok: true, bars: [] };
  let previous: string | undefined;
  for (const bar of selected) {
    if (!isIsoDate(bar.date)) return { ok: false, reason: `INVALID_HISTORY:${String(bar.date)}` };
    if (!Number.isFinite(bar.close) || bar.close <= 0) return { ok: false, reason: `INVALID_HISTORY:${bar.date}` };
    if (previous !== undefined && bar.date <= previous) {
      return { ok: false, reason: `INVALID_HISTORY:duplicate_or_unordered:${bar.date}` };
    }
    previous = bar.date;
  }
  return { ok: true, bars: selected };
}

function validatePositiveInteger(value: number, field: string): string | undefined {
  return Number.isInteger(value) && value > 0 ? undefined : `INVALID_PARAMETERS:${field}`;
}

export function evaluateMaVolumeStrategy(
  input: StrategyEvaluationInput<MaVolumeParameters>,
): StrategyResult {
  const { assetType, asOfDate } = input;
  const parameters = input.parameters ?? MA_VOLUME_PARAMETERS_BY_ASSET[assetType];
  if (!parameters) return unknown(MA_VOLUME_STRATEGY_ID, assetType, 'MISSING_ASSET_PARAMETERS');
  const invalidParameter = validatePositiveInteger(parameters.fastWindow, 'fastWindow')
    ?? validatePositiveInteger(parameters.slowWindow, 'slowWindow')
    ?? validatePositiveInteger(parameters.volumeWindow, 'volumeWindow')
    ?? (!Number.isFinite(parameters.volumeMultiplier) || parameters.volumeMultiplier <= 0
      ? 'INVALID_PARAMETERS:volumeMultiplier' : undefined);
  if (invalidParameter) return unknown(MA_VOLUME_STRATEGY_ID, assetType, invalidParameter);

  const prepared = prepareSeries(input.bars, asOfDate);
  if (!prepared.ok) return unknown(MA_VOLUME_STRATEGY_ID, assetType, prepared.reason);
  const requiredBars = Math.max(
    parameters.slowWindow + 1,
    parameters.fastWindow + 1,
    parameters.volumeWindow,
  );
  if (prepared.bars.length < requiredBars) {
    return unknown(
      MA_VOLUME_STRATEGY_ID,
      assetType,
      `INSUFFICIENT_HISTORY:required=${requiredBars},available=${prepared.bars.length}`,
    );
  }
  const window = prepared.bars.slice(-requiredBars);
  if (!window.every((bar) => hasCompleteOhlcv(bar))) {
    return unknown(MA_VOLUME_STRATEGY_ID, assetType, 'MISSING_OHLCV');
  }

  const closes = window.map((bar) => bar.close);
  const volumes = window.map((bar) => bar.volume as number);
  const previousCloses = closes.slice(0, -1);
  const previousFastMean = mean(previousCloses.slice(-parameters.fastWindow));
  const previousSlowMean = mean(previousCloses.slice(-parameters.slowWindow));
  const latestFastMean = mean(closes.slice(-parameters.fastWindow));
  const latestSlowMean = mean(closes.slice(-parameters.slowWindow));
  const latestVolumeMean = mean(volumes.slice(-parameters.volumeWindow));
  const latestVolume = volumes[volumes.length - 1];

  const goldenCross = previousFastMean < previousSlowMean && latestFastMean > latestSlowMean;
  const volumeSurge = latestVolume > latestVolumeMean * parameters.volumeMultiplier;
  return {
    strategyId: MA_VOLUME_STRATEGY_ID,
    assetType,
    status: goldenCross && volumeSurge ? 'MATCH' : 'NO_MATCH',
  };
}

export function evaluateTurtleTradeStrategy(
  input: StrategyEvaluationInput<TurtleTradeParameters>,
): StrategyResult {
  const { assetType, asOfDate } = input;
  const parameters = input.parameters ?? TURTLE_TRADE_PARAMETERS_BY_ASSET[assetType];
  if (!parameters) return unknown(TURTLE_TRADE_STRATEGY_ID, assetType, 'MISSING_ASSET_PARAMETERS');
  const invalidParameter = validatePositiveInteger(parameters.breakoutWindow, 'breakoutWindow')
    ?? (!Number.isFinite(parameters.minAmount) || parameters.minAmount < 0
      ? 'INVALID_PARAMETERS:minAmount' : undefined);
  if (invalidParameter) return unknown(TURTLE_TRADE_STRATEGY_ID, assetType, invalidParameter);

  const prepared = prepareSeries(input.bars, asOfDate);
  if (!prepared.ok) return unknown(TURTLE_TRADE_STRATEGY_ID, assetType, prepared.reason);
  const requiredBars = parameters.breakoutWindow + 1;
  if (prepared.bars.length < requiredBars) {
    return unknown(
      TURTLE_TRADE_STRATEGY_ID,
      assetType,
      `INSUFFICIENT_HISTORY:required=${requiredBars},available=${prepared.bars.length}`,
    );
  }
  const window = prepared.bars.slice(-requiredBars);
  if (!window.every((bar) => hasCompleteOhlcv(bar))) {
    return unknown(TURTLE_TRADE_STRATEGY_ID, assetType, 'MISSING_OHLCV');
  }

  const latest = window[window.length - 1];
  const previous = window[window.length - 2];
  const priorWindow = window.slice(0, parameters.breakoutWindow);
  const priorHigh = Math.max(...priorWindow.map((bar) => bar.high as number));

  const breakout = latest.close > priorHigh;
  const liquid = (latest.amount as number) > parameters.minAmount;
  const bullish = !parameters.requireBullishCandle || latest.close > (latest.open as number);
  const trulyUp = !parameters.requireCloseAbovePreviousClose || latest.close > previous.close;
  return {
    strategyId: TURTLE_TRADE_STRATEGY_ID,
    assetType,
    status: breakout && liquid && bullish && trulyUp ? 'MATCH' : 'NO_MATCH',
  };
}

/**
 * ETF-only adapter around the verified Sequoia-X HighTightFlag pure helper.
 * The helper fixes the five source thresholds, so there is no override to
 * apply; the asset parameter object exists for readiness/asset separation.
 */
export function evaluateHighTightFlagStrategy(
  input: StrategyEvaluationInput<HighTightFlagParameters>,
): StrategyResult {
  const { assetType, asOfDate } = input;
  if (assetType !== 'etf') {
    return {
      strategyId: HIGH_TIGHT_FLAG_STRATEGY_ID,
      assetType,
      status: 'N/A',
      reason: 'STRATEGY_NOT_SUPPORTED_FOR_ASSET',
    };
  }
  const result = evaluateHighTightFlag({
    bars: input.bars,
    ...(asOfDate !== undefined ? { asOfDate } : {}),
  });
  if (result.status === 'UNKNOWN') {
    return {
      strategyId: HIGH_TIGHT_FLAG_STRATEGY_ID,
      assetType,
      status: 'UNKNOWN',
      reason: result.reason ?? 'HIGH_TIGHT_FLAG_UNKNOWN',
    };
  }
  return { strategyId: HIGH_TIGHT_FLAG_STRATEGY_ID, assetType, status: result.status };
}
