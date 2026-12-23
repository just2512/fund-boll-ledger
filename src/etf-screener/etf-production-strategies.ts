/** Production ETF strategy wiring for the v1.2 approved strategy set.
 *
 * Only MaVolume and TurtleTrade are wired here. RPS is intentionally not
 * included because its benchmark pool and minimum coverage threshold are not
 * frozen yet. Results always pass through the shared strategy pipeline and
 * readiness gates so missing OHLCV/history remains UNKNOWN, never NO_MATCH.
 */
import { selectConfirmedMacdBars, type MacdQuoteContext } from '../macd';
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

/** True when the latest raw strategy window contains complete same-source OHLCV. */
export function hasCompleteEtfProductionStrategyWindow(bars: readonly DailyBar[]): boolean {
  return bars.length >= MAX_REQUIRED_BARS
    && bars.slice(-MAX_REQUIRED_BARS).every(hasCompleteOhlcv);
}

/** True only when the latest confirmed window required by every wired ETF strategy has complete same-source OHLCV. */
export function hasRequiredEtfProductionStrategyHistory(
  bars: readonly DailyBar[],
  quote: MacdQuoteContext,
): boolean {
  // Reuse the MACD confirmation rule: an in-progress same-day bar must not count
  // toward the strategy's required history before the Beijing close.
  const selection = selectConfirmedMacdBars(bars, 'daily', quote);
  if (!selection.valid) return false;
  const asOfDate = selection.bars.at(-1)?.date;
  if (!asOfDate) return false;

  const quotedDate = quote.quotedAt?.match(/^(\d{4}-\d{2}-\d{2})/)?.[1];
  const timeMatch = quote.quotedAt?.match(/(?:^|\s)(\d{2}):(\d{2})(?::(\d{2}))?/);
  const quoteConfirmsDailyClose = quotedDate === quote.tradingDate
    && !!timeMatch
    && Number(timeMatch[1]) * 60 + Number(timeMatch[2]) >= 15 * 60;
  // After the quote's own trading day has closed, an older last bar is stale:
  // it must not win the provider/cache selection merely because 21 prior bars exist.
  if (quoteConfirmsDailyClose && asOfDate !== quote.tradingDate) return false;

  const confirmedBars = bars.filter((bar) => bar.date <= asOfDate);
  let previousDate = '';
  for (const bar of confirmedBars) {
    if (bar.date <= previousDate) return false;
    previousDate = bar.date;
  }

  return hasCompleteEtfProductionStrategyWindow(confirmedBars);
}

const OHLCV_AND_CLOSE_FIELDS = ['open', 'high', 'low', 'close', 'volume', 'amount'] as const;

export interface EtfProductionStrategyInput {
  daily: readonly DailyBar[];
  instrumentStatus: EtfInstrumentStatus;
  /** Confirmed as-of date; bars after this date are ignored by readiness and executors. */
  asOfDate?: string;
  /** Set when the scan row's confirmed sequence is unavailable or has a calendar data error. */
  stale?: boolean;
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function selectBars(daily: readonly DailyBar[], asOfDate?: string): readonly DailyBar[] {
  if (asOfDate === undefined || !isCalendarDate(asOfDate)) return daily;
  return daily.filter((bar) => bar.date <= asOfDate);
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
  const selected = selectBars(input.daily, input.asOfDate);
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
    execute: (definition, assetType) => executeProductionStrategy(definition, assetType, input),
  });
}

export function evaluateEtfProductionStrategies(input: EtfProductionStrategyInput): StrategyResult[] {
  return evaluateEtfProductionStrategyPipeline(input).results;
}

export function isApprovedStrategyId(value: unknown): value is ApprovedStrategyId {
  return APPROVED_ETF_STRATEGY_DEFINITIONS.some((definition) => definition.id === value);
}
