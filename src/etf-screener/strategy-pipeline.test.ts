import { describe, expect, it, vi } from 'vitest';
import { runStrategyPipeline } from './strategy-pipeline';
import type { StrategyDefinition, StrategyResult } from './types';
import type { StrategyReadinessEvidence } from './strategy-readiness';

const stockDefinition: StrategyDefinition = {
  id: 'stock-ma-cross',
  name: 'MA cross',
  algorithmVersion: '1',
  supportedAssets: ['stock'],
  requiredFields: ['close'],
  requiredIndicators: ['ma20'],
  requiredBars: 20,
  parametersByAsset: { stock: { period: 20 } },
};

const etfOnlyDefinition: StrategyDefinition = {
  ...stockDefinition,
  id: 'etf-only',
  supportedAssets: ['etf'],
  parametersByAsset: { etf: { period: 20 } },
};

const readyEvidence: StrategyReadinessEvidence = {
  availableFields: ['close'],
  availableIndicators: ['ma20'],
  availableBars: 30,
  instrumentStatus: 'active',
  adjustment: 'qfq',
  adjustmentVerification: {
    status: 'verified',
    adjustment: 'qfq',
    evidenceRefsByAdjustment: {
      none: ['unit-test:none'],
      qfq: ['unit-test:qfq'],
      hfq: ['unit-test:hfq'],
    },
  },
};

describe('production strategy pipeline', () => {
  it('routes every definition through readiness before calling the executor', () => {
    const execute = vi.fn((definition: StrategyDefinition, assetType): StrategyResult => ({
      strategyId: definition.id,
      assetType,
      status: 'MATCH',
    }));

    const output = runStrategyPipeline({
      assetType: 'stock',
      definitions: [stockDefinition],
      evidence: { ...readyEvidence, adjustmentVerification: { status: 'unknown', reason: 'sample missing' } },
      combine: 'AND',
      execute,
    });

    expect(execute).not.toHaveBeenCalled();
    expect(output.results).toEqual([{
      strategyId: 'stock-ma-cross',
      assetType: 'stock',
      status: 'UNKNOWN',
      reason: 'STOCK_ADJUSTMENT_UNVERIFIED:sample missing',
    }]);
    expect(output.aggregate).toMatchObject({ status: 'UNKNOWN', reason: 'STOCK_ADJUSTMENT_UNVERIFIED:sample missing' });
  });

  it('executes verified stock strategy and aggregates its real result', () => {
    const execute = vi.fn((definition: StrategyDefinition, assetType): StrategyResult => ({
      strategyId: definition.id,
      assetType,
      status: 'MATCH',
    }));

    const output = runStrategyPipeline({
      assetType: 'stock',
      definitions: [stockDefinition],
      evidence: readyEvidence,
      combine: 'AND',
      execute,
    });

    expect(execute).toHaveBeenCalledTimes(1);
    expect(output.aggregate.status).toBe('MATCH');
  });

  it('keeps N/A out of the AND/OR combination without invoking its executor', () => {
    const execute = vi.fn((definition: StrategyDefinition, assetType): StrategyResult => ({
      strategyId: definition.id,
      assetType,
      status: 'MATCH',
    }));

    const output = runStrategyPipeline({
      assetType: 'stock',
      definitions: [etfOnlyDefinition],
      evidence: readyEvidence,
      combine: 'OR',
      execute,
    });

    expect(execute).not.toHaveBeenCalled();
    expect(output.results[0]).toMatchObject({ status: 'N/A' });
    expect(output.aggregate).toMatchObject({ status: 'UNKNOWN', reason: 'NO_APPLICABLE_STRATEGY' });
  });
});
