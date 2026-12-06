import type { AssetType, StrategyCombine, StrategyDefinition, StrategyResult } from './types';
import { aggregateStrategyResults, type StrategyAggregation } from './strategy-results';
import { executeReadyStrategy, type StrategyReadinessEvidence } from './strategy-readiness';

export interface StrategyPipelineInput {
  assetType: AssetType;
  definitions: readonly StrategyDefinition[];
  evidence: StrategyReadinessEvidence;
  combine: StrategyCombine;
  execute: (definition: StrategyDefinition, assetType: AssetType) => StrategyResult;
}

export interface StrategyPipelineOutput {
  assetType: AssetType;
  results: StrategyResult[];
  aggregate: StrategyAggregation;
}

/**
 * Canonical strategy execution entry point for a single security.
 * Every strategy passes readiness (including asset-specific adjustment evidence)
 * before its executor can run. N/A is retained in the result list but excluded
 * from AND/OR aggregation by aggregateStrategyResults.
 */
export function runStrategyPipeline(input: StrategyPipelineInput): StrategyPipelineOutput {
  const results = input.definitions.map((definition) =>
    executeReadyStrategy(definition, input.assetType, input.evidence, input.execute),
  );
  return {
    assetType: input.assetType,
    results,
    aggregate: aggregateStrategyResults(input.assetType, results, input.combine),
  };
}
