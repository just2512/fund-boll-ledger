import { describe, expect, it } from 'vitest';
import { emptyFilterConfig } from './presets';
import { evaluateEtfRowWithStrategyPipeline } from './etf-strategy-adapter';
import type { EtfScanRow, PeriodMetricSnapshot } from './types';

const point = (date: string) => ({
  date, close: 1, dif: 0.2, dea: 0.1, histogram: 0.2, provisional: false,
});

function period(periodKey: 'monthly' | 'weekly' | 'daily', status: PeriodMetricSnapshot['status'] = 'ready'): PeriodMetricSnapshot {
  return {
    period: periodKey, status, dif: 0.2, dea: 0.1, difMinusDea: 0.1, histogram: 0.2,
    close: 1, barCount: 80, lastBarDate: '2026-12-04', provisional: false,
    historyTail: Array.from({ length: 10 }, (_, index) => point(`2026-11-${String(index + 1).padStart(2, '0')}`)),
    source: 'eastmoney-push2his',
  };
}

const row: EtfScanRow = {
  code: '510300', name: '沪深300ETF', exchange: 'SH', assetClass: 'stock',
  marketScope: 'domestic', instrumentStatus: 'active', historySource: 'eastmoney-push2his',
  periods: { monthly: period('monthly'), weekly: period('weekly'), daily: period('daily') },
  fetchedAt: '2026-12-06T00:00:00.000Z', issues: [],
};

function readyConfig() {
  const config = emptyFilterConfig();
  for (const key of ['monthly', 'weekly', 'daily'] as const) {
    config[key] = {
      enabled: true,
      minBars: 35,
      combine: 'and',
      rules: [{
        kind: 'compare',
        left: { kind: 'metric', metric: 'dif', lagBars: 0 },
        op: 'gt',
        right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' },
      }],
    };
  }
  return config;
}

describe('ETF production strategy adapter', () => {
  it('routes the existing ETF filter through readiness and returns its match', () => {
    const result = evaluateEtfRowWithStrategyPipeline(row, readyConfig(), 'none');
    expect(result.overall).toBe('match');
    expect(result.periods).toMatchObject({ monthly: 'true', weekly: 'true', daily: 'true' });
  });

  it('blocks qfq ETF snapshots before the filter executor runs', () => {
    const result = evaluateEtfRowWithStrategyPipeline(row, readyConfig(), 'qfq');
    expect(result.overall).toBe('unjudgeable');
    expect(result.reason).toBe('ETF_ADJUSTMENT_MUST_REMAIN_UNADJUSTED');
    expect(result.periods).toMatchObject({ monthly: 'null', weekly: 'null', daily: 'null' });
  });

  it('does not turn an insufficient period into a match', () => {
    const insufficient: EtfScanRow = {
      ...row,
      periods: { ...row.periods, monthly: period('monthly', 'insufficient_history') },
    };
    const result = evaluateEtfRowWithStrategyPipeline(insufficient, readyConfig(), 'none');
    expect(result.overall).toBe('unjudgeable');
    expect(result.reason).toContain('MISSING_FIELD');
  });

  it('preserves invalid filter configuration as invalid_config', () => {
    const config = readyConfig();
    config.daily.rules = [];
    const result = evaluateEtfRowWithStrategyPipeline(row, config, 'none');
    expect(result.overall).toBe('invalid_config');
    expect(result.reason).toBe('INVALID_FILTER_CONFIG');
  });
});
