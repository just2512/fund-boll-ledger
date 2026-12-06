import { describe, expect, it } from 'vitest';
import type { EtfScanRow, FilterConfig, PeriodMetricSnapshot, PeriodKey } from './types';
import { evaluateRegisteredEtfStrategy, ETF_MACD_FILTER_STRATEGY } from './strategy-registry';

function period(period: PeriodKey, overrides: Partial<PeriodMetricSnapshot> = {}): PeriodMetricSnapshot {
  return {
    period,
    status: 'ready',
    dif: 1,
    dea: 0.5,
    difMinusDea: 0.5,
    histogram: 1,
    close: 10,
    barCount: 80,
    provisional: false,
    historyTail: Array.from({ length: 10 }, (_, index) => ({
      date: `2026-11-${String(index + 1).padStart(2, '0')}`,
      close: 10,
      dif: 1,
      dea: 0.5,
      histogram: 1,
      provisional: false,
    })),
    ...overrides,
  };
}

function row(overrides: Partial<EtfScanRow> = {}): EtfScanRow {
  return {
    code: '510300',
    name: '沪深300ETF',
    exchange: 'SH',
    assetClass: 'stock',
    marketScope: 'domestic',
    instrumentStatus: 'active',
    periods: {
      monthly: period('monthly'),
      weekly: period('weekly'),
      daily: period('daily'),
    },
    fetchedAt: '2026-12-06T00:00:00.000Z',
    issues: [],
    ...overrides,
  };
}

function config(): FilterConfig {
  return {
    schemaVersion: 2,
    monthly: { enabled: false, minBars: 100, combine: 'and', rules: [] },
    weekly: { enabled: false, minBars: 160, combine: 'and', rules: [] },
    daily: {
      enabled: true,
      minBars: 35,
      combine: 'and',
      rules: [{
        kind: 'compare',
        left: { kind: 'metric', metric: 'dif', lagBars: 0 },
        op: 'gt',
        right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' },
      }],
    },
    periodCombine: 'and',
    tolerance: { version: 'v1', mode: 'relative-to-close', value: 1e-4 },
  };
}

describe('production ETF strategy registry adapter', () => {
  it('registers the current MACD filter for ETF only', () => {
    expect(ETF_MACD_FILTER_STRATEGY.supportedAssets).toEqual(['etf']);
    expect(ETF_MACD_FILTER_STRATEGY.requiredBars).toBe(35);
  });

  it('routes an eligible unadjusted ETF through readiness and into the existing filter evaluator', () => {
    const result = evaluateRegisteredEtfStrategy(row(), 'none', config());
    expect(result.result).toMatchObject({ strategyId: 'etf-macd-filter', assetType: 'etf', status: 'MATCH' });
    expect(result.evaluation).toMatchObject({ overall: 'match', periods: { daily: 'true' } });
  });

  it('blocks adjusted ETF data before evaluating the filter', () => {
    const result = evaluateRegisteredEtfStrategy(row(), 'qfq', config());
    expect(result.result).toMatchObject({
      status: 'UNKNOWN',
      reason: 'ETF_ADJUSTMENT_MUST_REMAIN_UNADJUSTED',
    });
    expect(result.evaluation.overall).toBe('unjudgeable');
  });

  it('blocks insufficient indicator history as UNKNOWN, not NO_MATCH', () => {
    const insufficient = row({
      periods: {
        monthly: period('monthly'),
        weekly: period('weekly'),
        daily: period('daily', { barCount: 34 }),
      },
    });
    const result = evaluateRegisteredEtfStrategy(insufficient, 'none', config());
    expect(result.result).toMatchObject({ status: 'UNKNOWN', reason: 'INSUFFICIENT_HISTORY:required=35,available=34' });
    expect(result.evaluation.overall).toBe('unjudgeable');
  });

  it('blocks stale rows before invoking the strategy evaluator', () => {
    const result = evaluateRegisteredEtfStrategy(row({ instrumentStatus: 'stale' }), 'none', config());
    expect(result.result).toMatchObject({ status: 'UNKNOWN', reason: 'STALE_DATA' });
    expect(result.evaluation.overall).toBe('unjudgeable');
  });

  it('preserves invalid configuration instead of treating it as a strategy match', () => {
    const invalid = config();
    invalid.daily.rules = [];
    const result = evaluateRegisteredEtfStrategy(row(), 'none', invalid);
    expect(result.result).toMatchObject({ status: 'UNKNOWN', reason: 'INVALID_FILTER_CONFIG' });
    expect(result.evaluation.overall).toBe('invalid_config');
  });
});
