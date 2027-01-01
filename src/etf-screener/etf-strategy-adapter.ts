import type {
  EtfScanRow,
  FilterConfig,
  PeriodKey,
  PeriodMetricSnapshot,
  StrategyDefinition,
  StrategyResult,
} from './types';
import {
  compileFilterConfig,
  evaluateRowWithPlan,
  type CompiledFilterPlan,
  type OverallVerdict,
  type PeriodVerdict,
} from './filter';
import { runStrategyPipeline } from './strategy-pipeline';
import { aggregateStrategyResults } from './strategy-results';

export interface EtfStrategyEvaluation {
  overall: OverallVerdict;
  periods: Record<PeriodKey, PeriodVerdict>;
  reason?: string;
  /** Results for the selected approved ETF strategies (UNKNOWN when scan result is missing). */
  strategyResults?: StrategyResult[];
}

function hasIndicator(period: PeriodMetricSnapshot, indicator: string, historyBars: number): boolean {
  if (period.status !== 'ready' || period.historyTail.length < historyBars) return false;
  return period.historyTail.every((point) => Number.isFinite(point[indicator as 'dif' | 'dea' | 'histogram']));
}

function strategyDefinition(plan: CompiledFilterPlan, required: readonly string[]): StrategyDefinition {
  return {
    id: 'etf-user-filter',
    name: 'ETF 用户筛选条件',
    algorithmVersion: plan.config.tolerance.version,
    supportedAssets: ['etf'],
    requiredFields: ['close', 'historyTail'],
    requiredIndicators: required,
    // This generic gate only verifies that at least one enabled period has usable
    // indicator evidence. The configured minBars checks belong to evaluateRow(),
    // which evaluates each enabled period independently before three-valued AND/OR.
    requiredBars: 1,
    parametersByAsset: { etf: { filterConfig: plan.config } },
  };
}

function evaluateEnabledMacdFilter(
  row: EtfScanRow,
  plan: CompiledFilterPlan,
  adjustment: 'none' | 'qfq',
): { macdResult: StrategyResult; evaluation: ReturnType<typeof evaluateRowWithPlan> | undefined } {
  const enabled = plan.enabledPeriods;
  if (enabled.length === 0) {
    return {
      macdResult: {
        strategyId: 'etf-user-filter',
        assetType: 'etf',
        status: 'N/A',
        reason: 'NO_ENABLED_MACD_PERIOD',
      },
      evaluation: undefined,
    };
  }
  const periodRequirements = enabled.map((key) => ({
    period: row.periods[key],
    requiredTailBars: plan.periods[key].requiredHistory,
    indicators: plan.periods[key].indicators,
  }));
  // Keep each period's field requirements local. A weekly DEA requirement must not
  // prevent a monthly DIF-only rule from executing when weekly DEA evidence is absent.
  // evaluateRow() still returns null for the incomplete weekly period, then applies
  // the configured three-valued AND/OR composition across all enabled periods.
  const usablePeriods = periodRequirements.filter(({ period, requiredTailBars, indicators }) =>
    period.status === 'ready' &&
    Number.isFinite(period.close) &&
    period.historyTail.length >= requiredTailBars &&
    indicators.every((indicator) => hasIndicator(period, indicator, requiredTailBars)),
  );
  const hasUsablePeriod = usablePeriods.length > 0;
  const availableFields = hasUsablePeriod ? ['close', 'historyTail'] : [];
  const availableIndicators = [...new Set(usablePeriods.flatMap(({ indicators }) => indicators))];
  const evidence = {
    availableFields,
    availableIndicators,
    availableBars: usablePeriods.reduce((max, { period }) => Math.max(max, period.barCount), 0),
    instrumentStatus: row.instrumentStatus,
    stale: row.instrumentStatus === 'stale',
    sourceMismatch: periodRequirements.some(({ period }) =>
      Boolean(row.historySource && period.source && row.historySource !== period.source),
    ),
    adjustment,
  };

  let evaluation: ReturnType<typeof evaluateRowWithPlan> | undefined;
  const output = runStrategyPipeline({
    assetType: 'etf',
    definitions: [strategyDefinition(plan, availableIndicators)],
    evidence,
    combine: 'AND',
    execute: (definition, assetType): StrategyResult => {
      evaluation = evaluateRowWithPlan(row, plan);
      if (evaluation.overall === 'match') {
        return { strategyId: definition.id, assetType, status: 'MATCH' };
      }
      if (evaluation.overall === 'no_match') {
        return { strategyId: definition.id, assetType, status: 'NO_MATCH' };
      }
      return {
        strategyId: definition.id,
        assetType,
        status: 'UNKNOWN',
        reason: evaluation.overall === 'invalid_config' ? 'INVALID_FILTER_CONFIG' : 'FILTER_DATA_UNJUDGEABLE',
      };
    },
  });
  return { macdResult: output.results[0], evaluation };
}

/**
 * Production adapter for the existing ETF scanner. The current ETF UI now enters
 * the same readiness -> executor -> three-valued aggregation path as future stock
 * strategies; no stock provider or stock UI is enabled by this adapter.
 */
export function evaluateEtfRowWithStrategyPipeline(
  row: EtfScanRow,
  config: FilterConfig,
  adjustment: 'none' | 'qfq',
): EtfStrategyEvaluation {
  const compiled = compileFilterConfig(config);
  if (compiled.plan === null) {
    return {
      overall: 'invalid_config',
      periods: { monthly: 'disabled', weekly: 'disabled', daily: 'disabled' },
      reason: 'INVALID_FILTER_CONFIG',
    };
  }
  return evaluateEtfRowWithCompiledPlan(row, compiled.plan, adjustment);
}

/**
 * Same evaluation as evaluateEtfRowWithStrategyPipeline, but reuses a plan compiled
 * once from a validated config. Callers must recompile whenever the config changes;
 * the plan is read-only input and the result is identical row by row.
 */
export function evaluateEtfRowWithCompiledPlan(
  row: EtfScanRow,
  plan: CompiledFilterPlan,
  adjustment: 'none' | 'qfq',
): EtfStrategyEvaluation {
  const enabled = plan.enabledPeriods;
  const selectedStrategyIds = plan.strategies;
  const { macdResult, evaluation } = evaluateEnabledMacdFilter(row, plan, adjustment);

  const selectedStrategyResults: StrategyResult[] = selectedStrategyIds.map((strategyId) => {
    const stored = row.strategyResults?.find((result) => result.strategyId === strategyId);
    if (!stored) {
      return {
        strategyId,
        assetType: 'etf',
        status: 'UNKNOWN',
        reason: `STRATEGY_RESULT_MISSING:${strategyId}`,
      };
    }
    if (stored.assetType !== 'etf') {
      return {
        strategyId,
        assetType: 'etf',
        status: 'UNKNOWN',
        reason: 'STRATEGY_RESULT_ASSET_MISMATCH',
      };
    }
    return stored;
  });

  const applicableResults: StrategyResult[] = [];
  if (enabled.length > 0) applicableResults.push(macdResult);
  applicableResults.push(...selectedStrategyResults);
  if (applicableResults.length === 0) {
    return {
      overall: 'invalid_config',
      periods: { monthly: 'disabled', weekly: 'disabled', daily: 'disabled' },
      reason: 'INVALID_FILTER_CONFIG',
    };
  }

  const aggregate = aggregateStrategyResults('etf', applicableResults, 'AND');
  const overall: OverallVerdict = aggregate.status === 'MATCH'
    ? 'match'
    : aggregate.status === 'NO_MATCH'
      ? 'no_match'
      : 'unjudgeable';
  const periodVerdicts: Record<PeriodKey, PeriodVerdict> = evaluation?.periods ?? {
    monthly: plan.periods.monthly.condition.enabled ? 'null' : 'disabled',
    weekly: plan.periods.weekly.condition.enabled ? 'null' : 'disabled',
    daily: plan.periods.daily.condition.enabled ? 'null' : 'disabled',
  };
  const insufficientPeriods = enabled.filter((period) =>
    row.periods[period].status === 'insufficient_history' ||
    (row.periods[period].status === 'ready' && row.periods[period].barCount < plan.periods[period].condition.minBars),
  );
  const allEnabledPeriodsInsufficient = enabled.length > 0 && insufficientPeriods.length === enabled.length;
  let reason: string | undefined;
  if (aggregate.status === 'UNKNOWN') {
    reason = aggregate.reason ?? macdResult.reason ?? selectedStrategyResults.find((result) => result.status === 'UNKNOWN')?.reason ?? 'STRATEGY_RESULT_UNKNOWN';
    if (selectedStrategyIds.length === 0 && evaluation?.overall === 'unjudgeable' && allEnabledPeriodsInsufficient) {
      reason = `INSUFFICIENT_HISTORY:${insufficientPeriods.map((period) => `${period}=${row.periods[period].barCount}/${plan.periods[period].condition.minBars}`).join(',')}`;
    }
  }

  return {
    overall,
    periods: periodVerdicts,
    ...(reason ? { reason } : {}),
    strategyResults: selectedStrategyResults,
  };
}
