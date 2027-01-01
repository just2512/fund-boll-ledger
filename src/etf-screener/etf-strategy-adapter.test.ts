import { describe, expect, it } from 'vitest';
import { emptyFilterConfig } from './presets';
import { compileFilterConfig } from './filter';
import { evaluateEtfRowWithCompiledPlan, evaluateEtfRowWithStrategyPipeline } from './etf-strategy-adapter';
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

  it('evaluates ETF MACD rules when official-universe status is unknown without rewriting the status', () => {
    const unverified: EtfScanRow = { ...row, instrumentStatus: 'unknown' };
    const result = evaluateEtfRowWithStrategyPipeline(unverified, readyConfig(), 'none');
    expect(result.overall).toBe('match');
    expect(result.periods).toMatchObject({ monthly: 'true', weekly: 'true', daily: 'true' });
    expect(unverified.instrumentStatus).toBe('unknown');
  });

  it.each([
    ['suspended', 'INSTRUMENT_SUSPENDED'],
    ['delisted', 'INSTRUMENT_DELISTED'],
    ['stale', 'STALE_DATA'],
  ] as const)('continues to block ETF MACD evaluation for %s instruments', (instrumentStatus, reason) => {
    const blocked: EtfScanRow = { ...row, instrumentStatus };
    const result = evaluateEtfRowWithStrategyPipeline(blocked, readyConfig(), 'none');
    expect(result.overall).toBe('unjudgeable');
    expect(result.reason).toBe(reason);
    expect(result.periods).toMatchObject({ monthly: 'null', weekly: 'null', daily: 'null' });
  });

  it('blocks qfq ETF snapshots before the filter executor runs', () => {
    const result = evaluateEtfRowWithStrategyPipeline(row, readyConfig(), 'qfq');
    expect(result.overall).toBe('unjudgeable');
    expect(result.reason).toBe('ETF_ADJUSTMENT_MUST_REMAIN_UNADJUSTED');
    expect(result.periods).toMatchObject({ monthly: 'null', weekly: 'null', daily: 'null' });
  });

  it('keeps one insufficient period null while evaluating the other ready periods', () => {
    const partial: EtfScanRow = {
      ...row,
      periods: {
        ...row.periods,
        monthly: { ...period('monthly', 'insufficient_history'), barCount: 10 },
      },
    };
    const result = evaluateEtfRowWithStrategyPipeline(partial, readyConfig(), 'none');
    expect(result.overall).toBe('unjudgeable');
    expect(result.reason).toBe('FILTER_DATA_UNJUDGEABLE');
    expect(result.periods).toMatchObject({ monthly: 'null', weekly: 'true', daily: 'true' });
  });

  it('AND composition lets a definite false override another period null', () => {
    const config = readyConfig();
    config.monthly.minBars = 100;
    config.weekly.minBars = 160;
    config.daily.minBars = 160;
    config.periodCombine = 'and';
    const mixed: EtfScanRow = {
      ...row,
      periods: {
        ...row.periods,
        monthly: { ...period('monthly', 'insufficient_history'), barCount: 10 },
        weekly: {
          ...period('weekly'),
          barCount: 160,
          dif: -0.2,
          historyTail: period('weekly').historyTail.map((point) => ({ ...point, dif: -0.2 })),
        },
        daily: { ...period('daily'), barCount: 160 },
      },
    };
    const result = evaluateEtfRowWithStrategyPipeline(mixed, config, 'none');
    expect(result.periods).toMatchObject({ monthly: 'null', weekly: 'false', daily: 'true' });
    expect(result.overall).toBe('no_match');
  });

  it('OR composition lets a definite true override another period null', () => {
    const config = readyConfig();
    config.monthly.minBars = 100;
    config.weekly.minBars = 160;
    config.daily.minBars = 160;
    config.periodCombine = 'or';
    const mixed: EtfScanRow = {
      ...row,
      periods: {
        ...row.periods,
        monthly: { ...period('monthly', 'insufficient_history'), barCount: 10 },
        weekly: {
          ...period('weekly'),
          barCount: 160,
          dif: -0.2,
          historyTail: period('weekly').historyTail.map((point) => ({ ...point, dif: -0.2 })),
        },
        daily: { ...period('daily'), barCount: 160 },
      },
    };
    const result = evaluateEtfRowWithStrategyPipeline(mixed, config, 'none');
    expect(result.periods).toMatchObject({ monthly: 'null', weekly: 'false', daily: 'true' });
    expect(result.overall).toBe('match');
  });

  it('does not let a missing weekly-only histogram field block a valid monthly DIF rule', () => {
    const config = readyConfig();
    config.weekly.rules = [{
      kind: 'compare',
      left: { kind: 'metric', metric: 'histogram', lagBars: 0 },
      op: 'gt',
      right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' },
    }];
    config.daily.enabled = false;
    config.periodCombine = 'or';
    const withoutHistogram = (source: PeriodMetricSnapshot): PeriodMetricSnapshot => ({
      ...source,
      historyTail: source.historyTail.map((point) => ({ ...point, histogram: Number.NaN })),
    });
    const partial: EtfScanRow = {
      ...row,
      periods: {
        monthly: withoutHistogram(period('monthly')),
        weekly: withoutHistogram(period('weekly')),
        daily: period('daily'),
      },
    };

    const result = evaluateEtfRowWithStrategyPipeline(partial, config, 'none');
    expect(result.periods).toMatchObject({ monthly: 'true', weekly: 'null', daily: 'disabled' });
    expect(result.overall).toBe('match');
  });

  it('uses each period rule history requirement independently', () => {
    const config = readyConfig();
    config.weekly.rules = [{ kind: 'cross', metric: 'histogram', direction: 'up', withinBars: 5 }];
    config.daily.enabled = false;
    config.periodCombine = 'or';
    const monthly = period('monthly');
    const weekly = period('weekly');
    const partial: EtfScanRow = {
      ...row,
      periods: {
        monthly: { ...monthly, historyTail: [monthly.historyTail[monthly.historyTail.length - 1]] },
        weekly: { ...weekly, historyTail: weekly.historyTail.slice(-5) },
        daily: period('daily'),
      },
    };

    const result = evaluateEtfRowWithStrategyPipeline(partial, config, 'none');
    expect(result.periods).toMatchObject({ monthly: 'true', weekly: 'null', daily: 'disabled' });
    expect(result.overall).toBe('match');
  });

  it('keeps the configured minimum history gate when every ready period is below its threshold', () => {
    const config = readyConfig();
    config.monthly.minBars = 100;
    config.weekly.minBars = 160;
    config.daily.minBars = 160;
    const result = evaluateEtfRowWithStrategyPipeline(row, config, 'none');
    expect(result.overall).toBe('unjudgeable');
    expect(result.reason).toContain('INSUFFICIENT_HISTORY');
  });

  it('keeps the shared readiness gate when every enabled period lacks usable data', () => {
    const unavailable: EtfScanRow = {
      ...row,
      periods: {
        monthly: { ...period('monthly', 'insufficient_history'), barCount: 10 },
        weekly: { ...period('weekly', 'insufficient_history'), barCount: 20 },
        daily: { ...period('daily', 'insufficient_history'), barCount: 30 },
      },
    };
    const result = evaluateEtfRowWithStrategyPipeline(unavailable, readyConfig(), 'none');
    expect(result.overall).toBe('unjudgeable');
    expect(result.reason).toContain('MISSING_FIELD');
    expect(result.periods).toMatchObject({ monthly: 'null', weekly: 'null', daily: 'null' });
  });

  it('preserves invalid filter configuration as invalid_config', () => {
    const config = readyConfig();
    config.daily.rules = [];
    const result = evaluateEtfRowWithStrategyPipeline(row, config, 'none');
    expect(result.overall).toBe('invalid_config');
    expect(result.reason).toBe('INVALID_FILTER_CONFIG');
  });
});

describe('ETF 行求值计划复用（Batch40）', () => {
  it('无效配置编译失败且公共入口仍返回 INVALID_FILTER_CONFIG', () => {
    const config = readyConfig();
    config.daily.rules = [];
    const compiled = compileFilterConfig(config);
    expect(compiled.plan).toBeNull();
    expect(compiled.errors).toContain('daily 已启用但没有有效规则');
    const result = evaluateEtfRowWithStrategyPipeline(row, config, 'none');
    expect(result).toEqual({
      overall: 'invalid_config',
      periods: { monthly: 'disabled', weekly: 'disabled', daily: 'disabled' },
      reason: 'INVALID_FILTER_CONFIG',
    });
  });

  it('全周期禁用且未选策略（空配置）保持 invalid_config', () => {
    const config = emptyFilterConfig();
    expect(compileFilterConfig(config).plan).toBeNull();
    const result = evaluateEtfRowWithStrategyPipeline(row, config, 'none');
    expect(result.overall).toBe('invalid_config');
    expect(result.reason).toBe('INVALID_FILTER_CONFIG');
  });

  it.each([
    ['就绪匹配', () => ({ rowData: row, config: readyConfig(), adjustment: 'none' as const })],
    ['stale 仪器', () => ({ rowData: { ...row, instrumentStatus: 'stale' as const }, config: readyConfig(), adjustment: 'none' as const })],
    ['suspended 仪器', () => ({ rowData: { ...row, instrumentStatus: 'suspended' as const }, config: readyConfig(), adjustment: 'none' as const })],
    ['qfq 复权', () => ({ rowData: row, config: readyConfig(), adjustment: 'qfq' as const })],
    ['跨周期 AND 含 null', () => {
      const config = readyConfig();
      config.monthly.minBars = 100;
      return {
        rowData: { ...row, periods: { ...row.periods, monthly: { ...period('monthly', 'insufficient_history'), barCount: 10 } } },
        config,
        adjustment: 'none' as const,
      };
    }],
    ['跨周期 OR', () => {
      const config = readyConfig();
      config.periodCombine = 'or';
      config.daily.enabled = false;
      return { rowData: row, config, adjustment: 'none' as const };
    }],
    ['lag + cross 规则', () => {
      const config = readyConfig();
      config.weekly.rules = [
        { kind: 'compare', left: { kind: 'metric', metric: 'dif', lagBars: 5, transform: 'abs' }, op: 'gt', right: { kind: 'constant', value: 0.01, unit: 'canonical-price-difference' } },
        { kind: 'cross', metric: 'dif', direction: 'up', withinBars: 3 },
      ];
      return { rowData: row, config, adjustment: 'none' as const };
    }],
    ['历史尾部不足（readiness 未通过）', () => {
      const config = readyConfig();
      config.weekly.rules = [{ kind: 'cross', metric: 'histogram', direction: 'up', withinBars: 5 }];
      const weekly = period('weekly');
      return {
        rowData: { ...row, periods: { ...row.periods, weekly: { ...weekly, historyTail: weekly.historyTail.slice(-3) } } },
        config,
        adjustment: 'none' as const,
      };
    }],
    ['策略缺省结果 → STRATEGY_RESULT_MISSING', () => {
      const config = readyConfig();
      config.strategies = ['sequoia-ma-volume', 'ma-alignment'];
      return { rowData: row, config, adjustment: 'none' as const };
    }],
    ['策略资产类型不匹配 → STRATEGY_RESULT_ASSET_MISMATCH', () => {
      const config = readyConfig();
      config.strategies = ['sequoia-ma-volume', 'ma-alignment'];
      const rowData: EtfScanRow = {
        ...row,
        strategyResults: [
          { strategyId: 'sequoia-ma-volume', assetType: 'stock', status: 'MATCH' },
          { strategyId: 'ma-alignment', assetType: 'etf', status: 'MATCH' },
        ],
      };
      return { rowData, config, adjustment: 'none' as const };
    }],
    ['仅策略（周期全禁用）', () => {
      const config = readyConfig();
      config.monthly.enabled = config.weekly.enabled = config.daily.enabled = false;
      config.strategies = ['ma-alignment'];
      const rowData: EtfScanRow = {
        ...row,
        strategyResults: [{ strategyId: 'ma-alignment', assetType: 'etf', status: 'MATCH' }],
      };
      return { rowData, config, adjustment: 'none' as const };
    }],
  ])('计划复用求值与公共入口逐行一致：%s', (_label, build) => {
    const { rowData, config, adjustment } = build();
    const compiled = compileFilterConfig(config);
    const expected = evaluateEtfRowWithStrategyPipeline(rowData, config, adjustment);
    if (compiled.plan === null) {
      expect(expected.reason).toBe('INVALID_FILTER_CONFIG');
      return;
    }
    const first = evaluateEtfRowWithCompiledPlan(rowData, compiled.plan, adjustment);
    const second = evaluateEtfRowWithCompiledPlan(rowData, compiled.plan, adjustment);
    expect(first).toEqual(expected);
    expect(second).toEqual(expected);
    // 每次调用的结果对象与 periods 互相独立。
    first.periods.daily = 'false';
    expect(evaluateEtfRowWithCompiledPlan(rowData, compiled.plan, adjustment).periods.daily).toBe(expected.periods.daily);
  });

  it('同一计划对多行重复求值不改变配置/行数据，且结果与逐行公共入口一致', () => {
    const config = readyConfig();
    config.strategies = ['ma-alignment'];
    const rows: EtfScanRow[] = [
      row,
      { ...row, code: '510500', instrumentStatus: 'stale' },
      { ...row, code: '159915', periods: { ...row.periods, daily: { ...period('daily'), barCount: 20 } } },
      { ...row, code: '588000', strategyResults: [{ strategyId: 'ma-alignment', assetType: 'etf', status: 'NO_MATCH' }] },
      {
        ...row,
        code: '588001',
        strategyResults: [{ strategyId: 'ma-alignment', assetType: 'etf', status: 'MATCH' }],
      },
    ];
    const configSnapshot = JSON.stringify(config);
    const rowsSnapshot = JSON.stringify(rows);
    const compiled = compileFilterConfig(config);
    expect(compiled.plan).not.toBeNull();
    const planned = rows.map((candidate) => evaluateEtfRowWithCompiledPlan(candidate, compiled.plan!, 'none'));
    const publicResults = rows.map((candidate) => evaluateEtfRowWithStrategyPipeline(candidate, config, 'none'));
    expect(planned).toEqual(publicResults);
    expect(JSON.stringify(config)).toBe(configSnapshot);
    expect(JSON.stringify(rows)).toBe(rowsSnapshot);
  });

  it('计划复用时配置中的策略参数与算法版本仍与公共入口一致', () => {
    const config = readyConfig();
    const compiled = compileFilterConfig(config);
    expect(compiled.plan?.config).toBe(config);
    expect(compiled.plan?.periods.weekly.condition).toBe(config.weekly);
  });
});
