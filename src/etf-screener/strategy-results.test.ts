import { describe, expect, it } from 'vitest';
import type { StrategyDefinition, StrategyResult } from './types';
import {
  aggregateStrategyResults,
  notApplicableResult,
  resolveStrategyApplicability,
} from './strategy-results';

const stockOnly: StrategyDefinition = {
  id: 'stock-limit-up-reversal',
  supportedAssets: ['stock'],
  requiredIndicators: ['daily.close', 'daily.volume'],
  minimumHistoryBars: 20,
  parameterSchema: {},
  algorithmVersion: '1',
};

const result = (strategyId: string, status: StrategyResult['status']): StrategyResult => ({
  strategyId,
  assetType: 'etf',
  status,
});

describe('asset-aware strategy applicability', () => {
  it('returns N/A for an ETF when the strategy supports stocks only', () => {
    expect(resolveStrategyApplicability(stockOnly, 'etf')).toBe('N/A');
  });

  it('marks a stock-only strategy applicable to stocks', () => {
    expect(resolveStrategyApplicability(stockOnly, 'stock')).toBe('APPLICABLE');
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
