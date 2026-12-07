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

export interface EtfStrategyEvaluation {
  overall: OverallVerdict;
  periods: Record<PeriodKey, PeriodVerdict>;
  reason?: string;
}

function requiredRuleHistory(config: FilterConfig): number {
  let required = 1;
  for (const period of PERIOD_KEYS) {
    if (!config[period].enabled) continue;
    for (const rule of config[period].rules) {
      if (rule.kind === 'cross') required = Math.max(required, rule.withinBars + 1);
      else {
        if (rule.left.kind === 'metric') required = Math.max(required, rule.left.lagBars + 1);
        if (rule.right.kind === 'metric') required = Math.max(required, rule.right.lagBars + 1);
      }
    }
  }
  return required;
}

function requiredIndicators(config: FilterConfig): string[] {
  const indicators = new Set<string>();
  for (const period of PERIOD_KEYS) {
    if (!config[period].enabled) continue;
    for (const rule of config[period].rules) {
      if (rule.kind === 'cross') indicators.add(rule.metric);
      else {
        if (rule.left.kind === 'metric') indicators.add(rule.left.metric);
        if (rule.right.kind === 'metric') indicators.add(rule.right.metric);
      }
    }
  }
  return [...indicators];
}

function hasIndicator(period: PeriodMetricSnapshot, indicator: string, historyBars: number): boolean {
  if (period.status !== 'ready' || period.historyTail.length < historyBars) return false;
  return period.historyTail.every((point) => Number.isFinite(point[indicator as 'dif' | 'dea' | 'histogram']));
}

function strategyDefinition(config: FilterConfig, required: string[]): StrategyDefinition {
  const enabled = PERIOD_KEYS.filter((period) => config[period].enabled);
  const requiredBars = Math.min(...enabled.map((period) => config[period].minBars));
  return {
    id: 'etf-user-filter',
    name: 'ETF 用户筛选条件',
    algorithmVersion: config.tolerance.version,
    supportedAssets: ['etf'],
    requiredFields: ['close', 'historyTail'],
    requiredIndicators: required,
    // Per-period minBars remains authoritative in evaluateRow; this is the minimum
    // common readiness floor because monthly/weekly/daily histories have different lengths.
    requiredBars,
    parametersByAsset: { etf: { filterConfig: config } },
  };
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
  const periods = enabled.map((period) => row.periods[period]);
  const requiredTailBars = requiredRuleHistory(config);
  const indicators = requiredIndicators(config);
  // Strategy readiness is a shared execution gate, but period history is evaluated
  // independently by evaluateRow(). At least one usable period is enough to enter the
  // executor; missing periods must remain null so another period can still determine
  // an AND/OR result (for example, false AND null => false).
  const usablePeriods = periods.filter((period) =>
    period.status === 'ready' &&
    Number.isFinite(period.close) &&
    period.historyTail.length >= requiredTailBars &&
    indicators.every((indicator) => hasIndicator(period, indicator, requiredTailBars)),
  );
  const hasUsablePeriod = usablePeriods.length > 0;
  const availableFields = hasUsablePeriod ? ['close', 'historyTail'] : [];
  const availableIndicators = hasUsablePeriod ? indicators : [];
  const evidence = {
    availableFields,
    availableIndicators,
    availableBars: usablePeriods.reduce((max, period) => Math.max(max, period.barCount), 0),
    stale: row.instrumentStatus === 'stale',
    sourceMismatch: periods.some((period) =>
      Boolean(row.historySource && period.source && row.historySource !== period.source),
    ),
    adjustment,
  };

  let evaluation: ReturnType<typeof evaluateRow> | undefined;
  const output = runStrategyPipeline({
    assetType: 'etf',
    definitions: [strategyDefinition(config, indicators)],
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

  const result = output.results[0];
  const overall: OverallVerdict = result.status === 'MATCH'
    ? 'match'
    : result.status === 'NO_MATCH'
      ? 'no_match'
      : 'unjudgeable';
  const periodVerdicts = evaluation?.periods ?? Object.fromEntries(
    PERIOD_KEYS.map((period) => [period, config[period].enabled ? 'null' : 'disabled']),
  ) as Record<PeriodKey, PeriodVerdict>;

  return { overall, periods: periodVerdicts, ...(result.reason ? { reason: result.reason } : {}) };
}
