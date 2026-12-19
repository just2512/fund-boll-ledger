import type {
  EtfScanRow,
  FilterConfig,
  PeriodKey,
  PeriodMetricSnapshot,
  StrategyDefinition,
  StrategyResult,
} from './types';
import { PERIOD_KEYS, evaluateRow, validateFilterConfig, type OverallVerdict, type PeriodVerdict } from './filter';
import { runStrategyPipeline } from './strategy-pipeline';
import { aggregateStrategyResults } from './strategy-results';

export interface EtfStrategyEvaluation {
  overall: OverallVerdict;
  periods: Record<PeriodKey, PeriodVerdict>;
  reason?: string;
  /** Results for the selected approved ETF strategies (UNKNOWN when scan result is missing). */
  strategyResults?: StrategyResult[];
}

function requiredRuleHistory(condition: FilterConfig[PeriodKey]): number {
  let required = 1;
  for (const rule of condition.rules) {
    if (rule.kind === 'cross') required = Math.max(required, rule.withinBars + 1);
    else {
      if (rule.left.kind === 'metric') required = Math.max(required, rule.left.lagBars + 1);
      if (rule.right.kind === 'metric') required = Math.max(required, rule.right.lagBars + 1);
    }
  }
  return required;
}

function requiredIndicators(condition: FilterConfig[PeriodKey]): string[] {
  const indicators = new Set<string>();
  for (const rule of condition.rules) {
    if (rule.kind === 'cross') indicators.add(rule.metric);
    else {
      if (rule.left.kind === 'metric') indicators.add(rule.left.metric);
      if (rule.right.kind === 'metric') indicators.add(rule.right.metric);
    }
  }
  return [...indicators];
}

function hasIndicator(period: PeriodMetricSnapshot, indicator: string, historyBars: number): boolean {
  if (period.status !== 'ready' || period.historyTail.length < historyBars) return false;
  return period.historyTail.every((point) => Number.isFinite(point[indicator as 'dif' | 'dea' | 'histogram']));
}

function strategyDefinition(config: FilterConfig, required: string[]): StrategyDefinition {
  return {
    id: 'etf-user-filter',
    name: 'ETF 用户筛选条件',
    algorithmVersion: config.tolerance.version,
    supportedAssets: ['etf'],
    requiredFields: ['close', 'historyTail'],
    requiredIndicators: required,
    // This generic gate only verifies that at least one enabled period has usable
    // indicator evidence. The configured minBars checks belong to evaluateRow(),
    // which evaluates each enabled period independently before three-valued AND/OR.
    requiredBars: 1,
    parametersByAsset: { etf: { filterConfig: config } },
  };
}

function evaluateEnabledMacdFilter(
  row: EtfScanRow,
  config: FilterConfig,
  adjustment: 'none' | 'qfq',
  enabled: PeriodKey[],
): { macdResult: StrategyResult; evaluation: ReturnType<typeof evaluateRow> | undefined } {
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
    requiredTailBars: requiredRuleHistory(config[key]),
    indicators: requiredIndicators(config[key]),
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

  let evaluation: ReturnType<typeof evaluateRow> | undefined;
  const output = runStrategyPipeline({
    assetType: 'etf',
    definitions: [strategyDefinition(config, availableIndicators)],
    evidence,
    combine: 'AND',
    execute: (definition, assetType): StrategyResult => {
      evaluation = evaluateRow(row, config);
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
  if (validateFilterConfig(config).length > 0) {
    return {
      overall: 'invalid_config',
      periods: { monthly: 'disabled', weekly: 'disabled', daily: 'disabled' },
      reason: 'INVALID_FILTER_CONFIG',
    };
  }

  const enabled = PERIOD_KEYS.filter((period) => config[period].enabled);
  const selectedStrategyIds = config.strategies ?? [];
  const { macdResult, evaluation } = evaluateEnabledMacdFilter(row, config, adjustment, enabled);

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
  const periodVerdicts = evaluation?.periods ?? Object.fromEntries(
    PERIOD_KEYS.map((period) => [period, config[period].enabled ? 'null' : 'disabled']),
  ) as Record<PeriodKey, PeriodVerdict>;
  const insufficientPeriods = enabled.filter((period) =>
    row.periods[period].status === 'insufficient_history' ||
    (row.periods[period].status === 'ready' && row.periods[period].barCount < config[period].minBars),
  );
  const allEnabledPeriodsInsufficient = enabled.length > 0 && insufficientPeriods.length === enabled.length;
  let reason: string | undefined;
  if (aggregate.status === 'UNKNOWN') {
    reason = aggregate.reason ?? macdResult.reason ?? selectedStrategyResults.find((result) => result.status === 'UNKNOWN')?.reason ?? 'STRATEGY_RESULT_UNKNOWN';
    if (selectedStrategyIds.length === 0 && evaluation?.overall === 'unjudgeable' && allEnabledPeriodsInsufficient) {
      reason = `INSUFFICIENT_HISTORY:${insufficientPeriods.map((period) => `${period}=${row.periods[period].barCount}/${config[period].minBars}`).join(',')}`;
    }
  }

  return {
    overall,
    periods: periodVerdicts,
    ...(reason ? { reason } : {}),
    strategyResults: selectedStrategyResults,
  };
}
