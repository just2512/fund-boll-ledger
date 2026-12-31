/** Production ETF strategy wiring for the v1.2 approved strategy set.
 *
 * MaVolume, TurtleTrade, HighTightFlag (ETF-only) and the project-defined MA
 * alignment run per single-security row through the shared strategy pipeline
 * and readiness gates. RPS is a scan-level cross-sectional strategy evaluated
 * once after every official ETF row is available; it is never evaluated by the
 * single-security executor. Missing OHLCV/history remains UNKNOWN, never NO_MATCH.
 */
import { selectConfirmedMacdBars, type MacdQuoteContext } from '../macd';
import { isIsoDate } from '../iso-date';
import { hasCompleteOhlcv, type DailyBar } from './history';
import {
  evaluateRpsBreakout,
  type RpsBreakoutResult,
  type RpsPriceBar,
  type RpsSecurityHistory,
} from './rps';
import {
  HIGH_TIGHT_FLAG_STRATEGY_DEFINITION,
  HIGH_TIGHT_FLAG_STRATEGY_ID,
  MA_ALIGNMENT_STRATEGY_DEFINITION,
  MA_ALIGNMENT_STRATEGY_ID,
  MA_VOLUME_STRATEGY_DEFINITION,
  MA_VOLUME_STRATEGY_ID,
  TURTLE_TRADE_STRATEGY_DEFINITION,
  TURTLE_TRADE_STRATEGY_ID,
  evaluateHighTightFlagStrategy,
  evaluateMaAlignmentStrategy,
  evaluateMaVolumeStrategy,
  evaluateTurtleTradeStrategy,
  type HighTightFlagParameters,
  type MaAlignmentParameters,
  type MaVolumeParameters,
  type TurtleTradeParameters,
} from './sequoia-strategies';
import { runStrategyPipeline, type StrategyPipelineOutput } from './strategy-pipeline';
import { RPS_STRATEGY_ID } from './types';
import type {
  ApprovedStrategyId,
  AssetType,
  EtfExchange,
  EtfInstrumentStatus,
  EtfScanRow,
  PeriodDataStatus,
  StrategyDefinition,
  StrategyResult,
} from './types';

/** Single-security ETF strategies; scan-level RPS is intentionally not part of this list. */
export const APPROVED_ETF_STRATEGY_DEFINITIONS: readonly StrategyDefinition[] = [
  MA_VOLUME_STRATEGY_DEFINITION,
  TURTLE_TRADE_STRATEGY_DEFINITION,
  HIGH_TIGHT_FLAG_STRATEGY_DEFINITION,
  MA_ALIGNMENT_STRATEGY_DEFINITION,
];

export const ETF_RPS_POOL_CONFIG = Object.freeze({
  benchmarkPool: 'official-etf-universe',
  period: 120,
  minimumCloseBars: 121,
  highWindow: 120,
  highMinPeriods: 60,
  threshold: 90,
  breakoutRatio: 0.90,
  minimumPoolCoverage: 0.85,
});

export const RPS_STRATEGY_DEFINITION: StrategyDefinition = {
  id: RPS_STRATEGY_ID,
  name: 'Sequoia-X RPS 相对强度',
  algorithmVersion: 'sequoia-rps-breakout-v1',
  supportedAssets: ['etf'],
  requiredFields: ['close'],
  requiredIndicators: [],
  requiredBars: ETF_RPS_POOL_CONFIG.minimumCloseBars,
  parametersByAsset: { etf: { ...ETF_RPS_POOL_CONFIG } },
};

/** All selectable ETF strategies; the single-security pipeline only uses APPROVED_ETF_STRATEGY_DEFINITIONS. */
export const ETF_SELECTABLE_STRATEGY_DEFINITIONS: readonly StrategyDefinition[] = [
  ...APPROVED_ETF_STRATEGY_DEFINITIONS,
  RPS_STRATEGY_DEFINITION,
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
  if (definition.id === HIGH_TIGHT_FLAG_STRATEGY_ID) {
    const parameters = definition.parametersByAsset.etf as unknown as HighTightFlagParameters | undefined;
    return evaluateHighTightFlagStrategy({
      bars: input.daily,
      assetType,
      ...(input.asOfDate !== undefined ? { asOfDate: input.asOfDate } : {}),
      ...(parameters ? { parameters } : {}),
    });
  }
  if (definition.id === MA_ALIGNMENT_STRATEGY_ID) {
    const parameters = definition.parametersByAsset.etf as unknown as MaAlignmentParameters | undefined;
    return evaluateMaAlignmentStrategy({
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

/** Execute all approved single-security ETF strategies through readiness -> executor -> aggregation. */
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

export interface EtfRpsScanHistory {
  code: string;
  exchange: EtfExchange;
  symbol: string;
  assetType: 'etf';
  provider: string | null;
  quoteSource: string | null;
  adjustment: 'none';
  tradingDate: string | null;
  dailyStatus: PeriodDataStatus;
  bars: readonly RpsPriceBar[];
}

export interface EtfRpsScanSummary {
  officialPoolCount: number;
  returnRankCount: number;
  rankableCount: number;
  unknownCount: number;
  coverage: number;
  minimumCoverage: number;
  minimumPoolCount: number;
  suppressed: boolean;
}

export interface EtfRpsScanEvaluation {
  results: StrategyResult[];
  summary: EtfRpsScanSummary;
}

function formatPoolPercent(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

function rpsMetrics(result: RpsBreakoutResult): { periodReturn?: number; rps?: number; rollingHigh?: number } {
  return {
    ...(result.periodReturn !== undefined ? { periodReturn: result.periodReturn } : {}),
    ...(result.rps !== undefined ? { rps: result.rps } : {}),
    ...(result.rollingHigh !== undefined ? { rollingHigh: result.rollingHigh } : {}),
  };
}

function rpsPreEvaluationUnknownReason(
  row: EtfScanRow,
  history: EtfRpsScanHistory | undefined,
  asOf: string,
): string | undefined {
  if (!row.historySource) return 'NO_HISTORY_SOURCE';
  if (!history || !history.provider) return 'RPS_HISTORY_UNAVAILABLE';
  if (history.provider !== row.historySource) return 'RPS_SOURCE_MISMATCH';
  if (history.adjustment !== 'none') return 'RPS_REQUIRES_UNADJUSTED_HISTORY';
  if (!row.quoteSource || !history.quoteSource) return 'MISSING_CONFIRMED_TRADING_DATE';
  if (!row.tradingDate || !history.tradingDate) return 'MISSING_CONFIRMED_TRADING_DATE';
  if (row.tradingDate !== history.tradingDate) return 'RPS_CONFIRMATION_DATE_MISMATCH';
  if (row.tradingDate !== asOf) {
    return `MISSING_LATEST_BAR:poolLatest=${asOf},symbolTradingDate=${row.tradingDate}`;
  }
  if (row.periods.daily.status === 'data_error') {
    const lastBarDate = history.bars.at(-1)?.date;
    if (lastBarDate && lastBarDate !== asOf) {
      return `MISSING_LATEST_BAR:poolLatest=${asOf},symbolLatest=${lastBarDate}`;
    }
    return 'STALE_DATA';
  }
  if (row.periods.daily.status === 'unavailable') return 'STALE_DATA';
  return undefined;
}

/**
 * Scan-level ETF RPS. The official ETF pool is the fixed coverage denominator;
 * only one cross-sectional calculation runs for the whole scan. Rows failing
 * provenance/confirmation gates do not enter the return-rank denominator.
 */
export function evaluateEtfRpsScan(
  rows: readonly EtfScanRow[],
  histories: readonly (EtfRpsScanHistory | undefined)[],
  asOf: string,
): EtfRpsScanEvaluation {
  const officialPoolCount = rows.length;
  const preReasons = rows.map((row, index) => rpsPreEvaluationUnknownReason(row, histories[index], asOf));
  const securityHistories: RpsSecurityHistory[] = rows.map((row, index) => ({
    symbol: histories[index]?.symbol ?? `${row.exchange}:${row.code}`,
    assetType: 'etf',
    bars: preReasons[index] ? [] : (histories[index]?.bars ?? []),
  }));

  const rawResults = evaluateRpsBreakout(securityHistories, {
    period: ETF_RPS_POOL_CONFIG.period,
    threshold: ETF_RPS_POOL_CONFIG.threshold,
    highWindow: ETF_RPS_POOL_CONFIG.highWindow,
    highMinPeriods: ETF_RPS_POOL_CONFIG.highMinPeriods,
    breakoutRatio: ETF_RPS_POOL_CONFIG.breakoutRatio,
    asOfDate: asOf,
  });

  const effectiveStatuses = rows.map((_row, index) => {
    if (preReasons[index]) return 'UNKNOWN' as const;
    return rawResults[index].status;
  });
  const rankableCount = effectiveStatuses.filter((status) => status === 'MATCH' || status === 'NO_MATCH').length;
  const returnRankCount = rawResults.filter((result) => typeof result.rps === 'number').length;
  const minimumCoverage = ETF_RPS_POOL_CONFIG.minimumPoolCoverage;
  const minimumPoolCount = Math.ceil(officialPoolCount * minimumCoverage);
  const coverage = officialPoolCount > 0 ? rankableCount / officialPoolCount : 0;
  const suppressed = officialPoolCount === 0 || rankableCount < minimumPoolCount;
  const summary: EtfRpsScanSummary = {
    officialPoolCount,
    returnRankCount,
    rankableCount,
    unknownCount: officialPoolCount - rankableCount,
    coverage,
    minimumCoverage,
    minimumPoolCount,
    suppressed,
  };
  const poolMeta = { poolCoverage: coverage, poolRankable: rankableCount, poolTotal: officialPoolCount };
  const suppressionReason = `RPS_POOL_COVERAGE_INSUFFICIENT:rankable=${rankableCount},pool=${officialPoolCount},coverage=${formatPoolPercent(coverage)},required=${formatPoolPercent(minimumCoverage)}`;

  const results = rows.map((_row, index): StrategyResult => {
    const base = { strategyId: RPS_STRATEGY_ID, assetType: 'etf' as const, ...poolMeta };
    if (suppressed) {
      return { ...base, status: 'UNKNOWN', reason: suppressionReason };
    }
    const preReason = preReasons[index];
    if (preReason) {
      return { ...base, status: 'UNKNOWN', reason: preReason };
    }
    const raw = rawResults[index];
    const metrics = rpsMetrics(raw);
    if (raw.status === 'UNKNOWN') {
      return { ...base, status: 'UNKNOWN', reason: raw.reason ?? 'RPS_UNKNOWN', ...metrics };
    }
    return { ...base, status: raw.status, ...metrics };
  });

  return { results, summary };
}

/** Attach the scan-level RPS result to every ETF row without touching other strategies. */
export function applyEtfRpsScanResults(
  rows: readonly EtfScanRow[],
  histories: readonly (EtfRpsScanHistory | undefined)[],
  asOf: string,
): EtfScanRow[] {
  const evaluation = evaluateEtfRpsScan(rows, histories, asOf);
  return rows.map((row, index) => ({
    ...row,
    strategyResults: [
      ...(row.strategyResults ?? []).filter((result) => result.strategyId !== RPS_STRATEGY_ID),
      evaluation.results[index],
    ],
  }));
}

export function isApprovedStrategyId(value: unknown): value is ApprovedStrategyId {
  return ETF_SELECTABLE_STRATEGY_DEFINITIONS.some((definition) => definition.id === value);
}
