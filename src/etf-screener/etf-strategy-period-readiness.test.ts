import { describe, expect, it } from 'vitest';
import { emptyFilterConfig } from './presets';
import { compileFilterConfig } from './filter';
import { evaluateEtfRowWithCompiledPlan, evaluateEtfRowWithStrategyPipeline } from './etf-strategy-adapter';
import type { EtfScanRow, PeriodMetricSnapshot } from './types';

const daily: PeriodMetricSnapshot = {
  period: 'daily',
  status: 'ready',
  dif: 0.2,
  dea: 0.1,
  difMinusDea: 0.1,
  histogram: 0.2,
  close: 1,
  barCount: 159,
  lastBarDate: '2026-12-11',
  provisional: false,
  historyTail: [{
    date: '2026-12-11',
    close: 1,
    dif: 0.2,
    dea: 0.1,
    histogram: 0.2,
    provisional: false,
  }],
  source: 'tencent',
};

const unavailable = (period: 'monthly' | 'weekly'): PeriodMetricSnapshot => ({
  period,
  status: 'unavailable',
  barCount: 0,
  provisional: false,
  historyTail: [],
  reason: 'DISABLED_IN_TEST',
});

const row: EtfScanRow = {
  code: '510300',
  name: '沪深300ETF',
  exchange: 'SH',
  assetClass: 'stock',
  marketScope: 'domestic',
  instrumentStatus: 'active',
  historySource: 'tencent',
  periods: {
    monthly: unavailable('monthly'),
    weekly: unavailable('weekly'),
    daily,
  },
  fetchedAt: '2026-12-12T00:00:00.000Z',
  issues: [],
};

describe('ETF per-period history qualification', () => {
  it('lets the period evaluator classify history below minBars instead of applying a global readiness threshold', () => {
    const config = emptyFilterConfig();
    config.daily = {
      enabled: true,
      minBars: 160,
      combine: 'and',
      rules: [{
        kind: 'compare',
        left: { kind: 'metric', metric: 'dif', lagBars: 0 },
        op: 'gt',
        right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' },
      }],
    };

    const result = evaluateEtfRowWithStrategyPipeline(row, config, 'none');

    expect(result.overall).toBe('unjudgeable');
    expect(result.reason).toBe('INSUFFICIENT_HISTORY:daily=159/160');
    expect(result.periods).toMatchObject({
      monthly: 'disabled',
      weekly: 'disabled',
      daily: 'null',
    });
  });
});

describe('ETF period readiness with compiled plan reuse (Batch40)', () => {
  it('复用计划时保持 period readiness 判定与 INSUFFICIENT_HISTORY 原因完全一致', () => {
    const config = emptyFilterConfig();
    config.daily = {
      enabled: true,
      minBars: 160,
      combine: 'and',
      rules: [{
        kind: 'compare',
        left: { kind: 'metric', metric: 'dif', lagBars: 0 },
        op: 'gt',
        right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' },
      }],
    };
    const compiled = compileFilterConfig(config);
    expect(compiled.plan).not.toBeNull();
    expect(compiled.plan!.periods.daily.requiredHistory).toBe(1);
    expect(compiled.plan!.periods.daily.indicators).toEqual(['dif']);

    const publicResult = evaluateEtfRowWithStrategyPipeline(row, config, 'none');
    const plannedResult = evaluateEtfRowWithCompiledPlan(row, compiled.plan!, 'none');
    expect(plannedResult).toEqual(publicResult);
    expect(plannedResult.reason).toBe('INSUFFICIENT_HISTORY:daily=159/160');
    expect(plannedResult.periods).toMatchObject({ monthly: 'disabled', weekly: 'disabled', daily: 'null' });
  });

  it('计划按规则派生 requiredHistory 供 readiness 使用（cross withinBars+1）', () => {
    const config = emptyFilterConfig();
    config.weekly = {
      enabled: true,
      minBars: 35,
      combine: 'and',
      rules: [{ kind: 'cross', metric: 'histogram', direction: 'up', withinBars: 3 }],
    };
    const compiled = compileFilterConfig(config);
    expect(compiled.plan).not.toBeNull();
    expect(compiled.plan!.periods.weekly.requiredHistory).toBe(4);
    expect(compiled.plan!.periods.weekly.indicators).toEqual(['histogram']);

    const shortWeekly: EtfScanRow = {
      ...row,
      periods: {
        ...row.periods,
        weekly: { ...row.periods.daily, period: 'weekly', historyTail: row.periods.daily.historyTail.slice(-3), barCount: 200 },
      },
    };
    const publicResult = evaluateEtfRowWithStrategyPipeline(shortWeekly, config, 'none');
    const plannedResult = evaluateEtfRowWithCompiledPlan(shortWeekly, compiled.plan!, 'none');
    expect(plannedResult).toEqual(publicResult);
    expect(plannedResult.overall).toBe('unjudgeable');
    expect(plannedResult.reason).toContain('MISSING_FIELD');
    expect(plannedResult.periods).toMatchObject({ monthly: 'disabled', weekly: 'null', daily: 'disabled' });
  });
});
