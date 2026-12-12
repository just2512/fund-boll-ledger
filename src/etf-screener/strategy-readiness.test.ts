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
  adjustment: 'none',
  instrumentStatus: 'active',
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

  it('blocks stock strategy execution until adjustment evidence is verified', () => {
    expect(resolveStrategyReadiness(definition, 'stock', readyEvidence)).toEqual({
      status: 'UNKNOWN',
      reason: 'STOCK_ADJUSTMENT_UNVERIFIED',
    });
  });

  it('requires the verified stock adjustment to match the selected adjustment and cite evidence', () => {
    const mismatch = {
      ...readyEvidence,
      adjustment: 'qfq' as const,
      adjustmentVerification: { status: 'verified' as const, adjustment: 'hfq' as const, evidenceRefsByAdjustment: { none: ['none-sample'], qfq: ['qfq-sample'], hfq: ['hfq-sample'] } },
    };
    expect(resolveStrategyReadiness(definition, 'stock', mismatch)).toMatchObject({
      status: 'UNKNOWN',
      reason: 'STOCK_ADJUSTMENT_UNVERIFIED',
    });

    const noEvidence = {
      ...readyEvidence,
      adjustment: 'qfq' as const,
      adjustmentVerification: { status: 'verified' as const, adjustment: 'qfq' as const, evidenceRefsByAdjustment: { none: ['none-sample'], qfq: ['  '], hfq: ['hfq-sample'] } },
    };
    expect(resolveStrategyReadiness(definition, 'stock', noEvidence)).toMatchObject({
      status: 'UNKNOWN',
      reason: 'STOCK_ADJUSTMENT_UNVERIFIED',
    });
  });

  it('allows stock strategy readiness only with matching, non-empty adjustment evidence', () => {
    const evidence: StrategyReadinessEvidence = {
      ...readyEvidence,
      adjustment: 'qfq',
      adjustmentVerification: { status: 'verified', adjustment: 'qfq', evidenceRefsByAdjustment: { none: ['sample-none-600000'], qfq: ['sample-qfq-600000'], hfq: ['sample-hfq-600000'] } },
    };
    expect(resolveStrategyReadiness(definition, 'stock', evidence)).toEqual({ status: 'READY' });
  });

  it('blocks strategy readiness when instrument status evidence is missing', () => {
    expect(resolveStrategyReadiness(definition, 'etf', {
      ...readyEvidence,
      instrumentStatus: undefined,
    })).toEqual({ status: 'UNKNOWN', reason: 'INSTRUMENT_STATUS_UNKNOWN' });
  });

  it('blocks suspended, delisted, and stale ETFs before strategy execution', () => {
    const execute = vi.fn(() => match('etf'));
    for (const [instrumentStatus, reason] of [
      ['suspended', 'INSTRUMENT_SUSPENDED'],
      ['delisted', 'INSTRUMENT_DELISTED'],
      ['stale', 'STALE_DATA'],
    ] as const) {
      const result = executeReadyStrategy(
        definition,
        'etf',
        { ...readyEvidence, instrumentStatus },
        execute,
      );
      expect(result).toMatchObject({ status: 'UNKNOWN', reason });
    }
    expect(execute).not.toHaveBeenCalled();
    expect(resolveStrategyReadiness(definition, 'etf', {
      ...readyEvidence,
      instrumentStatus: 'active',
    })).toEqual({ status: 'READY' });
  });

  it('allows an official ETF with unverified status to undergo technical evaluation without treating it as active', () => {
    const execute = vi.fn(() => match('etf'));
    const result = executeReadyStrategy(
      definition,
      'etf',
      { ...readyEvidence, instrumentStatus: 'unknown' },
      execute,
    );
    expect(result).toMatchObject({ status: 'MATCH', assetType: 'etf' });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('continues to block stock strategy execution when instrument status is unknown', () => {
    const stockEvidence: StrategyReadinessEvidence = {
      ...readyEvidence,
      adjustment: 'qfq',
      adjustmentVerification: {
        status: 'verified',
        adjustment: 'qfq',
        evidenceRefsByAdjustment: {
          none: ['sample-none'],
          qfq: ['sample-qfq'],
          hfq: ['sample-hfq'],
        },
      },
      instrumentStatus: 'unknown',
    };
    expect(resolveStrategyReadiness(definition, 'stock', stockEvidence)).toEqual({
      status: 'UNKNOWN',
      reason: 'INSTRUMENT_STATUS_UNKNOWN',
    });
  });

  it('blocks ETF strategy execution when adjustment evidence is missing', () => {
    const execute = vi.fn(() => match('etf'));
    const result = executeReadyStrategy(
      definition,
      'etf',
      { ...readyEvidence, adjustment: undefined },
      execute,
    );
    expect(result).toMatchObject({ status: 'UNKNOWN', reason: 'ETF_ADJUSTMENT_UNVERIFIED' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('keeps ETF price history unadjusted', () => {
    expect(resolveStrategyReadiness(definition, 'etf', {
      ...readyEvidence,
      adjustment: 'qfq',
    })).toMatchObject({ status: 'UNKNOWN', reason: 'ETF_ADJUSTMENT_MUST_REMAIN_UNADJUSTED' });
  });
});
