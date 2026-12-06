import type { AssetType, StrategyDefinition, StrategyResult } from './types';
import { executeStrategyForAsset } from './strategy-results';

export interface StrategyReadinessEvidence {
  availableFields: readonly string[];
  availableIndicators: readonly string[];
  availableBars: number;
  stale?: boolean;
  sourceMismatch?: boolean;
}

export type StrategyReadiness =
  | { status: 'READY' }
  | { status: 'N/A'; reason: string }
  | { status: 'UNKNOWN'; reason: string };

/**
 * Validate the v1.2 strategy execution prerequisites in order:
 * applicability -> asset-specific parameters -> source/freshness -> fields/indicators -> history.
 * This function does not fetch data and never converts missing evidence into NO_MATCH.
 */
export function resolveStrategyReadiness(
  definition: StrategyDefinition,
  assetType: AssetType,
  evidence: StrategyReadinessEvidence,
): StrategyReadiness {
  if (!definition.supportedAssets.includes(assetType)) {
    return { status: 'N/A', reason: 'STRATEGY_NOT_SUPPORTED_FOR_ASSET' };
  }

  if (!Number.isInteger(definition.requiredBars) || definition.requiredBars < 1) {
    return { status: 'UNKNOWN', reason: 'INVALID_REQUIRED_HISTORY' };
  }

  if (!definition.parametersByAsset[assetType]) {
    return { status: 'UNKNOWN', reason: 'MISSING_ASSET_PARAMETERS' };
  }

  if (evidence.sourceMismatch) {
    return { status: 'UNKNOWN', reason: 'SOURCE_MISMATCH' };
  }

  if (evidence.stale) {
    return { status: 'UNKNOWN', reason: 'STALE_DATA' };
  }

  const availableFields = new Set(evidence.availableFields);
  const availableIndicators = new Set(evidence.availableIndicators);
  const missing = [
    ...definition.requiredFields.filter((field) => !availableFields.has(field)),
    ...definition.requiredIndicators.filter((indicator) => !availableIndicators.has(indicator)),
  ];
  if (missing.length > 0) {
    return { status: 'UNKNOWN', reason: `MISSING_FIELD:${missing.join(',')}` };
  }

  if (!Number.isInteger(evidence.availableBars) || evidence.availableBars < definition.requiredBars) {
    return {
      status: 'UNKNOWN',
      reason: `INSUFFICIENT_HISTORY:required=${definition.requiredBars},available=${evidence.availableBars}`,
    };
  }

  return { status: 'READY' };
}

/** The only helper that combines readiness validation with strategy execution. */
export function executeReadyStrategy(
  definition: StrategyDefinition,
  assetType: AssetType,
  evidence: StrategyReadinessEvidence,
  execute: (definition: StrategyDefinition, assetType: AssetType) => StrategyResult,
): StrategyResult {
  const readiness = resolveStrategyReadiness(definition, assetType, evidence);
  if (readiness.status === 'N/A') {
    return { strategyId: definition.id, assetType, status: 'N/A', reason: readiness.reason };
  }
  if (readiness.status === 'UNKNOWN') {
    return { strategyId: definition.id, assetType, status: 'UNKNOWN', reason: readiness.reason };
  }
  return executeStrategyForAsset(definition, assetType, execute);
}
