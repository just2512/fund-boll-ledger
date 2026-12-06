import { describe, it, expect } from 'vitest';
import type {
  CompareRule,
  FilterConfig,
  PeriodKey,
  PeriodMetricSnapshot,
  EtfScanRow,
} from './types';
import {
  compareValues,
  computeEpsilon,
  evaluatePeriod,
  evaluateRow,
  evaluateRule,
  validateFilterConfig,
  PERIOD_KEYS,
} from './filter';
import {
  DEFAULT_MIN_BARS,
  LOOSE_MONTHLY_MIN_BARS,
  MIN_BARS_LOWER_BOUND,
  emptyFilterConfig,
  defaultFilterConfig,
  TOLERANCE_VALUE,
} from './presets';
import { MIN_MACD_BARS } from '../macd';

function ps(period: PeriodKey, overrides: Partial<PeriodMetricSnapshot> = {}): PeriodMetricSnapshot {
  return {
    period,
    status: 'ready',
    dif: 0.01,
    dea: 0.005,
    difMinusDea: 0.005,
    histogram: 0.01,
    close: 1.0,
    barCount: 200,
    lastBarDate: '2026-12-05',
    provisional: false,
    source: '东财',
    ...overrides,
  };
}

function row(periodOverrides: Partial<Record<PeriodKey, Partial<PeriodMetricSnapshot>>> = {}): EtfScanRow {
  const periods = {
    monthly: ps('monthly', periodOverrides.monthly),
    weekly: ps('weekly', periodOverrides.weekly),
    daily: ps('daily', periodOverrides.daily),
  };
  return {
    code: '510300',
    name: '沪深300ETF',
    exchange: 'SH',
    assetClass: 'stock',
    marketScope: 'domestic',
    instrumentStatus: 'active',
    periods,
    fetchedAt: '2026-12-06T00:00:00Z',
    issues: [],
  };
}

function rule(left: CompareRule['left'], op: CompareRule['op'], right: CompareRule['right']): CompareRule {
  return { left, op, right };
}

function cfg(overrides: Partial<FilterConfig> = {}): FilterConfig {
  return {
    schemaVersion: 1,
    monthly: { enabled: true, minBars: DEFAULT_MIN_BARS.monthly, rules: [rule('dif', 'gt', { kind: 'zero' })] },
    weekly: { enabled: true, minBars: DEFAULT_MIN_BARS.weekly, rules: [rule('dif', 'gt', { kind: 'zero' })] },
    daily: { enabled: true, minBars: DEFAULT_MIN_BARS.daily, rules: [rule('dif', 'gt', { kind: 'zero' })] },
    combine: 'and',
    tolerance: { version: 'tolerance-v1', mode: 'relative-to-close', value: TOLERANCE_VALUE },
    ...overrides,
  };
}

describe('容差比较（§3.3 五比较符 + eps 边界）', () => {
  const eps = 1e-4;

  it('gt：严格大于 eps', () => {
    expect(compareValues(2e-4, 0, 'gt', eps)).toBe(true);
    expect(compareValues(1e-4, 0, 'gt', eps)).toBe(false); // d == eps 不算 gt
    expect(compareValues(5e-5, 0, 'gt', eps)).toBe(false);
  });

  it('gte：d >= -eps（容差内到正无穷全真）', () => {
    expect(compareValues(-1e-4, 0, 'gte', eps)).toBe(true);
    expect(compareValues(-1.5e-4, 0, 'gte', eps)).toBe(false);
    expect(compareValues(0, 0, 'gte', eps)).toBe(true);
  });

  it('eq：|d| <= eps', () => {
    expect(compareValues(5e-5, 0, 'eq', eps)).toBe(true);
    expect(compareValues(1e-4, 0, 'eq', eps)).toBe(true);
    expect(compareValues(2e-4, 0, 'eq', eps)).toBe(false);
  });

  it('lte：d <= eps', () => {
    expect(compareValues(1e-4, 0, 'lte', eps)).toBe(true);
    expect(compareValues(2e-4, 0, 'lte', eps)).toBe(false);
  });

  it('lt：严格小于 -eps', () => {
    expect(compareValues(-2e-4, 0, 'lt', eps)).toBe(true);
    expect(compareValues(-1e-4, 0, 'lt', eps)).toBe(false);
  });

  it('gt 与 lte 在边界互补；gte 与 lt 互补', () => {
    // 任意 d，gt(d) === !lte(d)
    for (const d of [-3e-4, -1e-4, 0, 1e-4, 3e-4]) {
      expect(compareValues(d, 0, 'gt', eps)).toBe(!compareValues(d, 0, 'lte', eps));
      expect(compareValues(d, 0, 'gte', eps)).toBe(!compareValues(d, 0, 'lt', eps));
    }
  });

  it('computeEpsilon：eps = value × |close|，缺 close 返回 undefined', () => {
    expect(computeEpsilon(1e-4, 2.0)).toBeCloseTo(2e-4, 12);
    expect(computeEpsilon(1e-4, undefined)).toBeUndefined();
    expect(computeEpsilon(1e-4, 0)).toBeUndefined();
    expect(computeEpsilon(1e-4, -1)).toBeUndefined();
  });
});

describe('单规则三值判定（DIF/DEA 与零轴、互比）', () => {
  const eps = 1e-4;

  it('DIF 接近零落在容差内：eq zero 为 true，gt zero 为 false', () => {
    const p = ps('daily', { dif: 5e-5, close: 1.0 });
    expect(evaluateRule(p, rule('dif', 'eq', { kind: 'zero' }), eps)).toBe('true');
    expect(evaluateRule(p, rule('dif', 'gt', { kind: 'zero' }), eps)).toBe('false');
  });

  it('DIF == DEA：dif eq dea 为 true', () => {
    const p = ps('daily', { dif: 0.3, dea: 0.3, difMinusDea: 0, histogram: 0, close: 1.0 });
    expect(evaluateRule(p, rule('dif', 'eq', { kind: 'metric', metric: 'dea' }), eps)).toBe('true');
  });

  it('缺指标值 → null（无法判断）', () => {
    const p = ps('daily', { dif: undefined, close: 1.0 });
    expect(evaluateRule(p, rule('dif', 'gt', { kind: 'zero' }), eps)).toBe('null');
  });

  it('缺 close 容差无法计算 → evaluatePeriod 返回 null', () => {
    const p = ps('daily', { close: undefined });
    expect(evaluatePeriod(p, { enabled: true, minBars: 160, rules: [rule('dif', 'gt', { kind: 'zero' })] }, 1e-4)).toBe('null');
  });
});

describe('单周期判定（§3.6）', () => {
  it('status 非 ready → null', () => {
    const p = ps('daily', { status: 'insufficient_history', barCount: 10 });
    expect(evaluatePeriod(p, { enabled: true, minBars: 160, rules: [rule('dif', 'gt', { kind: 'zero' })] }, 1e-4)).toBe('null');
  });

  it('provisional 进行中周期 → null', () => {
    const p = ps('daily', { provisional: true });
    expect(evaluatePeriod(p, { enabled: true, minBars: 160, rules: [rule('dif', 'gt', { kind: 'zero' })] }, 1e-4)).toBe('null');
  });

  it('barCount < minBars → null（历史不足）', () => {
    const p = ps('daily', { barCount: 50 });
    expect(evaluatePeriod(p, { enabled: true, minBars: 160, rules: [rule('dif', 'gt', { kind: 'zero' })] }, 1e-4)).toBe('null');
  });

  it('false 优先于 null：某规则缺值、某规则为 false → false', () => {
    const p = ps('daily', { dif: -1, dea: undefined, close: 1.0 }); // dea 缺，dif<0
    const cond = { enabled: true, minBars: 160, rules: [
      rule('dif', 'eq', { kind: 'metric', metric: 'dea' }), // null（dea 缺）
      rule('dif', 'gt', { kind: 'zero' }),                   // false（-1 < 0）
    ] };
    expect(evaluatePeriod(p, cond, 1e-4)).toBe('false');
  });

  it('禁用周期 → disabled', () => {
    const p = ps('daily');
    expect(evaluatePeriod(p, { enabled: false, minBars: 160, rules: [] }, 1e-4)).toBe('disabled');
  });
});

describe('整体判定真值表（§3.6）', () => {
  it('所有启用周期 true → match', () => {
    const r = evaluateRow(row(), cfg());
    expect(r.overall).toBe('match');
  });

  it('任一周期 false → no_match，即使其他周期 true', () => {
    const r = evaluateRow(row({ weekly: { dif: -0.5 } }), cfg());
    expect(r.overall).toBe('no_match');
    expect(r.periods.weekly).toBe('false');
    expect(r.periods.monthly).toBe('true');
  });

  it('无 false 且一个 null → unjudgeable', () => {
    const r = evaluateRow(row({ monthly: { status: 'insufficient_history', barCount: 10 } }), cfg());
    expect(r.overall).toBe('unjudgeable');
    expect(r.periods.monthly).toBe('null');
  });

  it('全禁用 → invalid_config', () => {
    const r = evaluateRow(row(), emptyFilterConfig());
    expect(r.overall).toBe('invalid_config');
  });

  it('false 优先判定 overall=no_match，同时保留其他周期 null 审计信息', () => {
    const r = evaluateRow(row({ daily: { dif: -0.5 }, monthly: { status: 'data_error' } }), cfg());
    expect(r.overall).toBe('no_match');
    expect(r.periods.monthly).toBe('null');
    expect(r.periods.daily).toBe('false');
  });
});

describe('配置校验（§3.4 / §3.5）', () => {
  it('minBars 低于公式最低 35 → 报错', () => {
    const c = cfg({ daily: { enabled: true, minBars: 34, rules: [rule('dif', 'gt', { kind: 'zero' })] } });
    expect(validateFilterConfig(c)).toContain(`daily 的 minBars 不得低于公式最低 ${MIN_MACD_BARS} 根`);
  });

  it('minBars == 35 → 合法', () => {
    const c = cfg({ daily: { enabled: true, minBars: 35, rules: [rule('dif', 'gt', { kind: 'zero' })] } });
    expect(validateFilterConfig(c).filter((e) => e.includes('minBars'))).toHaveLength(0);
  });

  it('启用周期无规则 → 报错', () => {
    const c = cfg({ daily: { enabled: true, minBars: 160, rules: [] } });
    expect(validateFilterConfig(c)).toContain('daily 已启用但没有有效规则');
  });

  it('全部周期禁用 → 报错（禁止默认匹配全部）', () => {
    expect(validateFilterConfig(emptyFilterConfig())).toContain('至少启用一个周期，禁止默认匹配全部 ETF');
  });

  it('schemaVersion 非 1 → 报错', () => {
    const c = cfg();
    const bad = { ...c, schemaVersion: 2 as 1 };
    expect(validateFilterConfig(bad)).toContain('schemaVersion 必须为 1');
  });
});

describe('历史门槛预设（§3.5）', () => {
  it('默认 100/160/160', () => {
    expect(DEFAULT_MIN_BARS).toEqual({ monthly: 100, weekly: 160, daily: 160 });
  });

  it('月线宽松预设 60', () => {
    expect(LOOSE_MONTHLY_MIN_BARS).toBe(60);
  });

  it('下限常量等于 35', () => {
    expect(MIN_BARS_LOWER_BOUND).toBe(35);
    expect(MIN_BARS_LOWER_BOUND).toBe(MIN_MACD_BARS);
  });

  it('defaultFilterConfig 三周期已启用且门槛正确', () => {
    const c = defaultFilterConfig();
    expect(c.monthly.enabled).toBe(true);
    expect(c.monthly.minBars).toBe(100);
    expect(c.weekly.minBars).toBe(160);
    expect(c.daily.minBars).toBe(160);
  });
});

describe('容差价格量级敏感性（§3.3）', () => {
  it('同一 DIF 在不同价格量级下判定不同（相对容差随 close 缩放）', () => {
    const dif = 0.005;
    const eps05 = computeEpsilon(1e-4, 0.5) as number; // ≈5e-5
    const eps100 = computeEpsilon(1e-4, 100) as number; // ≈1e-2
    // close=0.5：dif=0.005 明显大于 eps05
    expect(evaluateRule(ps('daily', { dif, close: 0.5 }), rule('dif', 'gt', { kind: 'zero' }), eps05)).toBe('true');
    // close=100：dif=0.005 落在 eps100 容差带内 → 不再 gt，但 eq zero
    expect(evaluateRule(ps('daily', { dif, close: 100 }), rule('dif', 'gt', { kind: 'zero' }), eps100)).toBe('false');
    expect(evaluateRule(ps('daily', { dif, close: 100 }), rule('dif', 'eq', { kind: 'zero' }), eps100)).toBe('true');
  });
});

describe('快照 / 配置隔离与 schema 版本', () => {
  it('PERIOD_KEYS 为月周日固定顺序', () => {
    expect(PERIOD_KEYS).toEqual(['monthly', 'weekly', 'daily']);
  });

  it('FilterConfig 独立类型，未将过滤规则写入快照类型', () => {
    // EtfScanRow 不包含 FilterConfig 字段 —— 这里仅做类型层面声明检查
    const r = row();
    expect('tolerance' in r).toBe(false);
    expect('rules' in r).toBe(false);
  });
});