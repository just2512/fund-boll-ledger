import type { AssetType, StrategyDefinition, StrategyResult } from './types';
import { executeStrategyForAsset } from './strategy-results';

export interface StrategyReadinessEvidence {
  availableFields: readonly string[];
  availableIndicators: readonly string[];
  availableBars: number;
  stale?: boolean;
  instrumentStatus?: 'active' | 'suspended' | 'delisted' | 'stale' | 'unknown';
  sourceMismatch?: boolean;
  /** ETF 当前契约固定不复权；股票必须显式提供已验证的复权口径。 */
  adjustment?: 'none' | 'qfq' | 'hfq';
  adjustmentVerification?:
    | { status: 'verified'; adjustment: 'none' | 'qfq' | 'hfq'; evidenceRefsByAdjustment: Readonly<Record<'none' | 'qfq' | 'hfq', readonly string[]>> }
    | { status: 'unknown'; reason: string };
}

export type StrategyReadiness =
  | { status: 'READY' }
  | { status: 'N/A'; reason: string }
  | { status: 'UNKNOWN'; reason: string };

/**
 * Validate the v1.2 strategy execution prerequisites in order:
 * applicability -> adjustment -> asset-specific parameters -> source/freshness -> fields/indicators -> history.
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

  if (assetType === 'etf') {
    if (evidence.adjustment === undefined) {
      return { status: 'UNKNOWN', reason: 'ETF_ADJUSTMENT_UNVERIFIED' };
    }
    if (evidence.adjustment !== 'none') {
      return { status: 'UNKNOWN', reason: 'ETF_ADJUSTMENT_MUST_REMAIN_UNADJUSTED' };
    }
  } else {
    const verification = evidence.adjustmentVerification;
    if (
      !verification ||
      verification.status !== 'verified' ||
      evidence.adjustment === undefined ||
      verification.adjustment !== evidence.adjustment ||
      (['none', 'qfq', 'hfq'] as const).some((method) =>
        verification.evidenceRefsByAdjustment[method].length === 0 ||
        verification.evidenceRefsByAdjustment[method].some((ref) => ref.trim().length === 0)
      )
    ) {
      return {
        status: 'UNKNOWN',
        reason: verification?.status === 'unknown'
          ? `STOCK_ADJUSTMENT_UNVERIFIED:${verification.reason}`
          : 'STOCK_ADJUSTMENT_UNVERIFIED',
      };
    }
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

  if (evidence.instrumentStatus === undefined || (evidence.instrumentStatus === 'unknown' && assetType !== 'etf')) {
    return { status: 'UNKNOWN', reason: 'INSTRUMENT_STATUS_UNKNOWN' };
  }
  if (evidence.instrumentStatus === 'stale' || evidence.stale) {
    return { status: 'UNKNOWN', reason: 'STALE_DATA' };
  }
  if (evidence.instrumentStatus === 'suspended') {
    return { status: 'UNKNOWN', reason: 'INSTRUMENT_SUSPENDED' };
  }
  if (evidence.instrumentStatus === 'delisted') {
    return { status: 'UNKNOWN', reason: 'INSTRUMENT_DELISTED' };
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
