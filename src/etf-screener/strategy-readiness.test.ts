import { describe, expect, it, vi } from 'vitest';
import type { StrategyDefinition, StrategyResult } from './types';
import { executeReadyStrategy, resolveStrategyReadiness, type StrategyReadinessEvidence } from './strategy-readiness';

const definition: StrategyDefinition = {
  id: 'ma-cross',
  name: 'MA cross',
  algorithmVersion: '1',
  supportedAssets: ['stock', 'etf'],
  requiredFields: ['daily.close'],
  requiredIndicators: ['daily.ma20'],
  requiredBars: 20,
  parametersByAsset: {
    stock: { window: 20 },
    etf: { window: 20 },
  },
};

const readyEvidence: StrategyReadinessEvidence = {
  availableFields: ['daily.close'],
  availableIndicators: ['daily.ma20'],
  availableBars: 20,
};

const match = (assetType: 'stock' | 'etf'): StrategyResult => ({
  strategyId: definition.id,
  assetType,
  status: 'MATCH',
});

describe('strategy readiness gate', () => {
  it('returns N/A before checking data when the asset is unsupported', () => {
    const stockOnly = { ...definition, supportedAssets: ['stock'] as const };
    expect(resolveStrategyReadiness(stockOnly, 'etf', readyEvidence)).toEqual({
      status: 'N/A',
      reason: 'STRATEGY_NOT_SUPPORTED_FOR_ASSET',
    });
  });

  it('returns UNKNOWN when the strategy declares an invalid required history count', () => {
    const invalidHistory = { ...definition, requiredBars: 19.5 };
    expect(resolveStrategyReadiness(invalidHistory, 'etf', readyEvidence)).toEqual({
      status: 'UNKNOWN',
      reason: 'INVALID_REQUIRED_HISTORY',
    });
  });

  it('returns UNKNOWN when the asset-specific parameter set is absent', () => {
    const noEtfParams = { ...definition, parametersByAsset: { stock: { window: 20 } } };
    expect(resolveStrategyReadiness(noEtfParams, 'etf', readyEvidence)).toEqual({
      status: 'UNKNOWN',
      reason: 'MISSING_ASSET_PARAMETERS',
    });
  });

  it('does not execute when a required field is missing', () => {
    const evidence = { ...readyEvidence, availableFields: [] };
    expect(resolveStrategyReadiness(definition, 'etf', evidence)).toMatchObject({
      status: 'UNKNOWN',
      reason: 'MISSING_FIELD:daily.close',
    });
  });

  it('does not execute when a required indicator is missing', () => {
    const evidence = { ...readyEvidence, availableIndicators: [] };
    expect(resolveStrategyReadiness(definition, 'etf', evidence)).toMatchObject({
      status: 'UNKNOWN',
      reason: 'MISSING_FIELD:daily.ma20',
    });
  });

  it('returns UNKNOWN rather than NO_MATCH when history is insufficient', () => {
    const evidence = { ...readyEvidence, availableBars: 19 };
    expect(resolveStrategyReadiness(definition, 'etf', evidence)).toMatchObject({
      status: 'UNKNOWN',
      reason: 'INSUFFICIENT_HISTORY:required=20,available=19',
    });
  });

  it('rejects stale or source-mismatched evidence', () => {
    expect(resolveStrategyReadiness(definition, 'etf', { ...readyEvidence, stale: true })).toMatchObject({
      status: 'UNKNOWN',
      reason: 'STALE_DATA',
    });
    expect(resolveStrategyReadiness(definition, 'etf', { ...readyEvidence, sourceMismatch: true })).toMatchObject({
      status: 'UNKNOWN',
      reason: 'SOURCE_MISMATCH',
    });
  });

  it('never calls the executor for an unready strategy', () => {
    const execute = vi.fn(() => match('etf'));
    const result = executeReadyStrategy(
      definition,
      'etf',
      { ...readyEvidence, availableBars: 2 },
      execute,
    );
    expect(result).toMatchObject({ status: 'UNKNOWN', reason: 'INSUFFICIENT_HISTORY:required=20,available=2' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('executes exactly once when all prerequisites are satisfied', () => {
    const execute = vi.fn(() => match('etf'));
    expect(executeReadyStrategy(definition, 'etf', readyEvidence, execute)).toMatchObject({
      status: 'MATCH',
      assetType: 'etf',
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('rejects non-integer history counts as UNKNOWN', () => {
    expect(resolveStrategyReadiness(definition, 'etf', {
      ...readyEvidence,
      availableBars: 19.5,
    })).toMatchObject({ status: 'UNKNOWN', reason: 'INSUFFICIENT_HISTORY:required=20,available=19.5' });
  });
});
