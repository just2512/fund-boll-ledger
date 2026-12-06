import type {
  AssetType,
  StrategyCombine,
  StrategyDefinition,
  StrategyResult,
} from './types';

export type StrategyApplicability = 'APPLICABLE' | 'N/A';

export type StrategyAggregation =
  | {
      status: 'MATCH' | 'NO_MATCH';
      includedStrategyIds: string[];
      excludedStrategyIds: string[];
      reason?: string;
    }
  | {
      status: 'UNKNOWN';
      includedStrategyIds: string[];
      excludedStrategyIds: string[];
      reason: string;
    };

/** Applicability is resolved before strategy execution; unsupported strategies are N/A. */
export function resolveStrategyApplicability(
  definition: StrategyDefinition,
  assetType: AssetType,
): StrategyApplicability {
  return definition.supportedAssets.includes(assetType) ? 'APPLICABLE' : 'N/A';
}

/** Build an explicit N/A result without invoking the strategy implementation. */
export function notApplicableResult(
  strategyId: string,
  assetType: AssetType,
  reason = 'STRATEGY_NOT_SUPPORTED_FOR_ASSET',
): StrategyResult {
  return { strategyId, assetType, status: 'N/A', reason };
}

/** Enforce applicability at the execution boundary: unsupported strategies never invoke the callback. */
export function executeStrategyForAsset(
  definition: StrategyDefinition,
  assetType: AssetType,
  execute: (definition: StrategyDefinition, assetType: AssetType) => StrategyResult,
): StrategyResult {
  if (resolveStrategyApplicability(definition, assetType) === 'N/A') {
    return notApplicableResult(definition.id, assetType);
  }

  if (!definition.parametersByAsset[assetType]) {
    return {
      strategyId: definition.id,
      assetType,
      status: 'UNKNOWN',
      reason: 'MISSING_ASSET_PARAMETERS',
    };
  }

  const result = execute(definition, assetType);
  if (result.status === 'N/A') {
    return {
      strategyId: definition.id,
      assetType,
      status: 'UNKNOWN',
      reason: 'APPLICABLE_STRATEGY_RETURNED_NA',
    };
  }
  if (result.strategyId !== definition.id || result.assetType !== assetType) {
    return {
      strategyId: definition.id,
      assetType,
      status: 'UNKNOWN',
      reason: 'STRATEGY_RESULT_ID_OR_ASSET_MISMATCH',
    };
  }
  return result;
}

/**
 * Three-valued strategy composition. N/A is excluded before AND/OR.
 * A result tagged for another asset type is a contract error and yields UNKNOWN.
 */
export function aggregateStrategyResults(
  assetType: AssetType,
  results: readonly StrategyResult[],
  combine: StrategyCombine,
): StrategyAggregation {
  const mismatched = results.filter((result) => result.assetType !== assetType);
  if (mismatched.length > 0) {
    return {
      status: 'UNKNOWN',
      includedStrategyIds: [],
      excludedStrategyIds: results.map((result) => result.strategyId),
      reason: 'ASSET_TYPE_MISMATCH',
    };
  }

  const excludedStrategyIds = results
    .filter((result) => result.status === 'N/A')
    .map((result) => result.strategyId);
  const applicable = results.filter((result) => result.status !== 'N/A');
  const includedStrategyIds = applicable.map((result) => result.strategyId);

  if (applicable.length === 0) {
    return {
      status: 'UNKNOWN',
      includedStrategyIds,
      excludedStrategyIds,
      reason: 'NO_APPLICABLE_STRATEGY',
    };
  }

  const missingUnknownReason = applicable.find(
    (result) => result.status === 'UNKNOWN' && !result.reason?.trim(),
  );
  if (missingUnknownReason) {
    return {
      status: 'UNKNOWN',
      includedStrategyIds,
      excludedStrategyIds,
      reason: `UNKNOWN_REASON_MISSING:${missingUnknownReason.strategyId}`,
    };
  }

  const statuses = applicable.map((result) => result.status);
  const unknownResult = applicable.find((result) => result.status === 'UNKNOWN');
  if (combine === 'AND') {
    if (statuses.includes('NO_MATCH')) {
      return { status: 'NO_MATCH', includedStrategyIds, excludedStrategyIds };
    }
    if (statuses.includes('UNKNOWN')) {
      return {
        status: 'UNKNOWN',
        includedStrategyIds,
        excludedStrategyIds,
        reason: unknownResult?.status === 'UNKNOWN' ? unknownResult.reason : 'STRATEGY_RESULT_UNKNOWN',
      };
    }
    return { status: 'MATCH', includedStrategyIds, excludedStrategyIds };
  }

  if (statuses.includes('MATCH')) {
    return { status: 'MATCH', includedStrategyIds, excludedStrategyIds };
  }
  if (statuses.includes('UNKNOWN')) {
    return {
      status: 'UNKNOWN',
      includedStrategyIds,
      excludedStrategyIds,
      reason: unknownResult?.status === 'UNKNOWN' ? unknownResult.reason : 'STRATEGY_RESULT_UNKNOWN',
    };
  }
  return { status: 'NO_MATCH', includedStrategyIds, excludedStrategyIds };
}
