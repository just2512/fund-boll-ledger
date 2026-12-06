import type {
  AssetType,
  EtfScanRow,
  FilterConfig,
  PeriodKey,
  StrategyDefinition,
  StrategyResult,
} from './types';
import { evaluateRow, PERIOD_KEYS, validateFilterConfig, type PeriodEvaluation, type PeriodVerdict } from './filter';
import { executeReadyStrategy, type StrategyReadinessEvidence } from './strategy-readiness';

/** The first concrete registry entry: the existing ETF MACD filter path. */
export const ETF_MACD_FILTER_STRATEGY: StrategyDefinition = {
  id: 'etf-macd-filter',
  name: 'ETF MACD 条件筛选',
  algorithmVersion: 'filter-schema-v2',
  supportedAssets: ['etf'],
  requiredFields: [],
  requiredIndicators: [],
  requiredBars: 35,
  parametersByAsset: { etf: { filterSchemaVersion: 2 } },
};

export interface RegisteredStrategyEvaluation {
  result: StrategyResult;
  evaluation: PeriodEvaluation;
}

function periodField(period: PeriodKey, field: string): string {
  return `${period}.${field}`;
}

function readinessForEtf(
  row: EtfScanRow,
  adjustment: 'none' | 'qfq',
  config: FilterConfig,
): { definition: StrategyDefinition; evidence: StrategyReadinessEvidence } {
  const enabledPeriods = PERIOD_KEYS.filter((period) => config[period].enabled);
  const requiredFields = enabledPeriods.map((period) => periodField(period, 'close'));
  const requiredIndicators = enabledPeriods.flatMap((period) =>
    ['dif', 'dea', 'histogram'].map((field) => periodField(period, field)),
  );

  const availableFields: string[] = [];
  const availableIndicators: string[] = [];
  for (const period of PERIOD_KEYS) {
    const snapshot = row.periods[period];
    if (snapshot.status !== 'ready') continue;
    if (snapshot.close !== undefined && Number.isFinite(snapshot.close) && snapshot.close > 0) {
      availableFields.push(periodField(period, 'close'));
    }
    for (const field of ['dif', 'dea', 'histogram'] as const) {
      const value = snapshot[field];
      if (value !== undefined && Number.isFinite(value)) {
        availableIndicators.push(periodField(period, field));
      }
    }
  }

  const availableBars = enabledPeriods.length
    ? Math.min(...enabledPeriods.map((period) =>
      row.periods[period].status === 'ready' ? row.periods[period].barCount : 0,
    ))
    : 0;

  return {
    definition: {
      ...ETF_MACD_FILTER_STRATEGY,
      requiredFields,
      requiredIndicators,
      parametersByAsset: {
        etf: {
          filterSchemaVersion: config.schemaVersion,
          enabledPeriods,
          minBars: Object.fromEntries(enabledPeriods.map((period) => [period, config[period].minBars])),
        },
      },
    },
    evidence: {
      availableFields,
      availableIndicators,
      availableBars,
      stale: row.instrumentStatus === 'stale',
      adjustment,
    },
  };
}

function emptyEvaluation(config: FilterConfig): PeriodEvaluation {
  const periods = Object.fromEntries(
    PERIOD_KEYS.map((period) => [period, config[period].enabled ? 'null' : 'disabled']),
  ) as Record<PeriodKey, PeriodVerdict>;
  return { overall: 'unjudgeable', periods };
}

/**
 * Production adapter for the ETF scanner's current MACD filter.
 * Readiness is checked before evaluateRow is invoked; stock remains N/A until
 * its pool, adjustment evidence and asset-specific strategy are enabled.
 */
export function evaluateRegisteredEtfStrategy(
  row: EtfScanRow,
  adjustment: 'none' | 'qfq',
  config: FilterConfig,
): RegisteredStrategyEvaluation {
  if (validateFilterConfig(config).length > 0) {
    const validation: PeriodEvaluation = evaluateRow(row, config);
    return {
      result: {
        strategyId: ETF_MACD_FILTER_STRATEGY.id,
        assetType: 'etf',
        status: 'UNKNOWN',
        reason: 'INVALID_FILTER_CONFIG',
      },
      evaluation: validation,
    };
  }

  const { definition, evidence } = readinessForEtf(row, adjustment, config);
  let evaluation: PeriodEvaluation | undefined;
  const result = executeReadyStrategy(
    definition,
    'etf' satisfies AssetType,
    evidence,
    (registeredDefinition, assetType) => {
      evaluation = evaluateRow(row, config);
      if (evaluation.overall === 'match' || evaluation.overall === 'no_match') {
        return {
          strategyId: registeredDefinition.id,
          assetType,
          status: evaluation.overall === 'match' ? 'MATCH' : 'NO_MATCH',
        };
      }
      return {
        strategyId: registeredDefinition.id,
        assetType,
        status: 'UNKNOWN',
        reason: evaluation.overall === 'invalid_config'
          ? 'INVALID_FILTER_CONFIG'
          : `FILTER_UNJUDGEABLE:${PERIOD_KEYS.filter((period) => evaluation?.periods[period] === 'null').join(',')}`,
      };
    },
  );

  return {
    result,
    evaluation: evaluation ?? emptyEvaluation(config),
  };
}
