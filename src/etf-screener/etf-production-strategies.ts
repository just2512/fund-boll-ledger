/** Production ETF strategy wiring for the v1.2 approved strategy set.
 *
 * Only MaVolume and TurtleTrade are wired here. RPS is intentionally not
 * included because its benchmark pool and minimum coverage threshold are not
 * frozen yet. Results always pass through the shared strategy pipeline and
 * readiness gates so missing OHLCV/history remains UNKNOWN, never NO_MATCH.
 */
import { isIsoDate } from '../iso-date';
import { hasCompleteOhlcv, type DailyBar } from './history';
import {
  MA_VOLUME_STRATEGY_DEFINITION,
  MA_VOLUME_STRATEGY_ID,
  TURTLE_TRADE_STRATEGY_DEFINITION,
  TURTLE_TRADE_STRATEGY_ID,
  evaluateMaVolumeStrategy,
  evaluateTurtleTradeStrategy,
  type MaVolumeParameters,
  type TurtleTradeParameters,
} from './sequoia-strategies';
import { runStrategyPipeline, type StrategyPipelineOutput } from './strategy-pipeline';
import type {
  ApprovedStrategyId,
  AssetType,
  EtfInstrumentStatus,
  StrategyDefinition,
  StrategyResult,
} from './types';

export const APPROVED_ETF_STRATEGY_DEFINITIONS: readonly StrategyDefinition[] = [
  MA_VOLUME_STRATEGY_DEFINITION,
  TURTLE_TRADE_STRATEGY_DEFINITION,
];

const MAX_REQUIRED_BARS = Math.max(
  ...APPROVED_ETF_STRATEGY_DEFINITIONS.map((definition) => definition.requiredBars),
);
const OHLCV_AND_CLOSE_FIELDS = ['open', 'high', 'low', 'close', 'volume', 'amount'] as const;

export interface EtfProductionStrategyInput {
  daily: readonly DailyBar[];
  instrumentStatus: EtfInstrumentStatus;
  /** Confirmed as-of date; bars after this date are ignored by readiness and executors. */
  asOfDate?: string;
  /** Set when the scan row's confirmed sequence is unavailable or has a calendar data error. */
  stale?: boolean;
}

/**
 * Readiness evidence is derived only from the same-source bars being scanned.
 * A partial/close-only OHLCV series exposes only 'close', so the shared
 * readiness gate returns UNKNOWN MISSING_FIELD before any executor runs.
 */
function availableFields(bars: readonly DailyBar[]): string[] {
  if (bars.length === 0) return [];
  const window = bars.slice(-MAX_REQUIRED_BARS);
  if (window.every((bar) => hasCompleteOhlcv(bar))) return [...OHLCV_AND_CLOSE_FIELDS];
  if (window.every((bar) => Number.isFinite(bar.close) && bar.close > 0)) return ['close'];
  return [];
}

function executeProductionStrategy(
  definition: StrategyDefinition,
  assetType: AssetType,
  input: EtfProductionStrategyInput,
): StrategyResult {
  if (assetType !== 'etf') {
    return {
      strategyId: definition.id,
      assetType,
      status: 'UNKNOWN',
      reason: 'UNSUPPORTED_ASSET_FOR_ETF_PRODUCTION_STRATEGY',
    };
  }
  if (definition.id === MA_VOLUME_STRATEGY_ID) {
    const parameters = definition.parametersByAsset.etf as unknown as MaVolumeParameters | undefined;
    return evaluateMaVolumeStrategy({
      bars: input.daily,
      assetType,
      ...(input.asOfDate !== undefined ? { asOfDate: input.asOfDate } : {}),
      ...(parameters ? { parameters } : {}),
    });
  }
  if (definition.id === TURTLE_TRADE_STRATEGY_ID) {
    const parameters = definition.parametersByAsset.etf as unknown as TurtleTradeParameters | undefined;
    return evaluateTurtleTradeStrategy({
      bars: input.daily,
      assetType,
      ...(input.asOfDate !== undefined ? { asOfDate: input.asOfDate } : {}),
      ...(parameters ? { parameters } : {}),
    });
  }
  return {
    strategyId: definition.id,
    assetType,
    status: 'UNKNOWN',
    reason: `UNSUPPORTED_PRODUCTION_STRATEGY:${definition.id}`,
  };
}

/** Execute both approved ETF strategies through readiness -> executor -> aggregation. */
export function evaluateEtfProductionStrategyPipeline(
  input: EtfProductionStrategyInput,
): StrategyPipelineOutput {
  const asOfDateValid = input.asOfDate === undefined || isIsoDate(input.asOfDate);
  const selected = input.asOfDate !== undefined && asOfDateValid
    ? input.daily.filter((bar) => bar.date <= input.asOfDate!)
    : input.daily;
  // A valid as-of date is already applied to selected; omit it from executor input
  // so the strategy layer does not filter and validate the same series again.
  const strategyInput = asOfDateValid && input.asOfDate !== undefined
    ? { ...input, daily: selected, asOfDate: undefined }
    : input;
  return runStrategyPipeline({
    assetType: 'etf',
    definitions: APPROVED_ETF_STRATEGY_DEFINITIONS,
    evidence: {
      availableFields: availableFields(selected),
      availableIndicators: [],
      availableBars: selected.length,
      instrumentStatus: input.instrumentStatus,
      stale: input.stale === true,
      sourceMismatch: false,
      adjustment: 'none',
    },
    combine: 'AND',
    execute: (definition, assetType) => executeProductionStrategy(definition, assetType, strategyInput),
  });
}

export function evaluateEtfProductionStrategies(input: EtfProductionStrategyInput): StrategyResult[] {
  return evaluateEtfProductionStrategyPipeline(input).results;
}

export function isApprovedStrategyId(value: unknown): value is ApprovedStrategyId {
  return APPROVED_ETF_STRATEGY_DEFINITIONS.some((definition) => definition.id === value);
}
