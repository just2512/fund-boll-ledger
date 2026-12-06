import { describe, expect, it, vi } from 'vitest';
import type { StrategyDefinition, StrategyResult } from './types';
import {
  aggregateStrategyResults,
  executeStrategyForAsset,
  notApplicableResult,
  resolveStrategyApplicability,
} from './strategy-results';

const stockOnly: StrategyDefinition = {
  id: 'stock-limit-up-reversal',
  name: 'Stock limit-up reversal',
  algorithmVersion: '1',
  supportedAssets: ['stock'],
  requiredFields: ['daily.close', 'daily.volume'],
  requiredIndicators: ['daily.close', 'daily.volume'],
  requiredBars: 20,
  parametersByAsset: { stock: { lookbackBars: 20, minTurnover: 1_000_000 } },
};

const result = (strategyId: string, status: StrategyResult['status']): StrategyResult =>
  status === 'UNKNOWN'
    ? { strategyId, assetType: 'etf', status, reason: 'TEST_UNKNOWN_REASON' }
    : { strategyId, assetType: 'etf', status };

describe('asset-aware strategy applicability', () => {
  it('returns N/A for an ETF when the strategy supports stocks only', () => {
    expect(resolveStrategyApplicability(stockOnly, 'etf')).toBe('N/A');
  });

  it('marks a stock-only strategy applicable to stocks', () => {
    expect(resolveStrategyApplicability(stockOnly, 'stock')).toBe('APPLICABLE');
  });

  it('does not call the strategy executor for an unsupported asset', () => {
    const execute = vi.fn(() => result('stock-limit-up-reversal', 'MATCH'));

    const outcome = executeStrategyForAsset(stockOnly, 'etf', execute);

    expect(outcome).toMatchObject({
      strategyId: stockOnly.id,
      assetType: 'etf',
      status: 'N/A',
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it('does not execute when the supported asset has no explicit parameter set', () => {
    const definition: StrategyDefinition = {
      ...stockOnly,
      parametersByAsset: {},
    };
    const execute = vi.fn(() => ({
      strategyId: definition.id,
      assetType: 'stock' as const,
      status: 'MATCH' as const,
    }));

    const outcome = executeStrategyForAsset(definition, 'stock', execute);

    expect(outcome).toMatchObject({ status: 'UNKNOWN', reason: 'MISSING_ASSET_PARAMETERS' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('converts N/A returned by an applicable strategy into UNKNOWN', () => {
    const execute = vi.fn(() => ({
      strategyId: stockOnly.id,
      assetType: 'stock' as const,
      status: 'N/A' as const,
    }));

    const outcome = executeStrategyForAsset(stockOnly, 'stock', execute);

    expect(outcome).toMatchObject({
      status: 'UNKNOWN',
      reason: 'APPLICABLE_STRATEGY_RETURNED_NA',
    });
  });

  it('calls the strategy executor only for a supported asset', () => {
    const execute = vi.fn(() => ({
      strategyId: stockOnly.id,
      assetType: 'stock' as const,
      status: 'MATCH' as const,
    }));

    const outcome = executeStrategyForAsset(stockOnly, 'stock', execute);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ status: 'MATCH', assetType: 'stock' });
  });

  it('creates N/A without executing a strategy', () => {
    expect(notApplicableResult('stock-only', 'etf')).toEqual({
      strategyId: 'stock-only',
      assetType: 'etf',
      status: 'N/A',
      reason: 'STRATEGY_NOT_SUPPORTED_FOR_ASSET',
    });
  });
});

describe('N/A exclusion and three-valued aggregation', () => {
  it('excludes N/A from AND and OR instead of treating it as false', () => {
    const values = [result('a', 'MATCH'), result('stock-only', 'N/A')];
    expect(aggregateStrategyResults('etf', values, 'AND').status).toBe('MATCH');
    expect(aggregateStrategyResults('etf', values, 'OR').status).toBe('MATCH');
    expect(aggregateStrategyResults('etf', values, 'AND').excludedStrategyIds).toEqual(['stock-only']);
  });

  it('returns UNKNOWN when every strategy is N/A', () => {
    const outcome = aggregateStrategyResults('etf', [result('stock-only', 'N/A')], 'AND');
    expect(outcome).toMatchObject({ status: 'UNKNOWN', reason: 'NO_APPLICABLE_STRATEGY' });
  });

  it('AND: NO_MATCH dominates UNKNOWN', () => {
    expect(aggregateStrategyResults('etf', [
      result('a', 'NO_MATCH'),
      result('b', 'UNKNOWN'),
    ], 'AND').status).toBe('NO_MATCH');
  });

  it('OR: MATCH dominates UNKNOWN', () => {
    expect(aggregateStrategyResults('etf', [
      result('a', 'MATCH'),
      result('b', 'UNKNOWN'),
    ], 'OR').status).toBe('MATCH');
  });

  it('preserves the concrete reason attached to UNKNOWN', () => {
    const outcome = aggregateStrategyResults('etf', [
      { strategyId: 'stale-feed', assetType: 'etf', status: 'UNKNOWN', reason: 'STALE_DATA' },
    ], 'AND');
    expect(outcome).toMatchObject({ status: 'UNKNOWN', reason: 'STALE_DATA' });
  });

  it('does not accept a runtime UNKNOWN result without a reason', () => {
    const invalid = {
      strategyId: 'missing-reason',
      assetType: 'etf',
      status: 'UNKNOWN',
    } as unknown as StrategyResult;
    expect(aggregateStrategyResults('etf', [invalid], 'OR')).toMatchObject({
      status: 'UNKNOWN',
      reason: 'UNKNOWN_REASON_MISSING:missing-reason',
    });
  });

  it('preserves UNKNOWN when no decisive result exists', () => {
    expect(aggregateStrategyResults('etf', [
      result('a', 'NO_MATCH'),
      result('b', 'UNKNOWN'),
    ], 'OR').status).toBe('UNKNOWN');
    expect(aggregateStrategyResults('etf', [
      result('a', 'MATCH'),
      result('b', 'UNKNOWN'),
    ], 'AND').status).toBe('UNKNOWN');
  });

  it('rejects mixed asset-type results as UNKNOWN', () => {
    const mixed: StrategyResult[] = [
      result('etf-rule', 'MATCH'),
      { strategyId: 'stock-rule', assetType: 'stock', status: 'NO_MATCH' },
    ];
    expect(aggregateStrategyResults('etf', mixed, 'OR')).toMatchObject({
      status: 'UNKNOWN',
      reason: 'ASSET_TYPE_MISMATCH',
    });
  });
});
