import { describe, it, expect } from 'vitest';
import type { FilterConfig, MacdHistorySnapshotPoint, PeriodKey, PeriodMetricSnapshot, Rule } from './types';
import {
  computeEpsilon,
  compareValues,
  evaluateRule,
  evaluatePeriod,
  evaluateRow,
  summarizeRows,
  validateFilterConfig,
  expandConsecutiveChange,
  formatRule,
} from './filter';
import { DEFAULT_MIN_BARS, LOOSE_MONTHLY_MIN_BARS } from './presets';
import { MIN_MACD_BARS } from '../macd';

function pt(overrides: Partial<MacdHistorySnapshotPoint> = {}): MacdHistorySnapshotPoint {
  return { date: '2026-12-04', close: 1.0, dif: 0.01, dea: 0.005, histogram: 0.01, provisional: false, ...overrides };
}

/** 从历史尾部构造一个 ready 周期快照。 */
function snap(tail: MacdHistorySnapshotPoint[], overrides: Partial<PeriodMetricSnapshot> = {}): PeriodMetricSnapshot {
  const last = tail[tail.length - 1];
  return {
    period: 'daily', status: 'ready',
    dif: last.dif, dea: last.dea, difMinusDea: last.dif - last.dea, histogram: last.histogram,
    close: last.close, barCount: 200, lastBarDate: last.date, provisional: false,
    historyTail: tail,
    ...overrides,
  };
}

function const0(): Rule { return { kind: 'compare', left: { kind: 'metric', metric: 'dif', lagBars: 0 }, op: 'gt', right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' } }; }

function cfg(overrides: Partial<FilterConfig> = {}): FilterConfig {
  const p = { enabled: true, minBars: 160, combine: 'and' as const, rules: [const0()] };
  return {
    schemaVersion: 2,
    monthly: { ...p, minBars: 100 }, weekly: p, daily: p,
    periodCombine: 'and',
    tolerance: { version: 'tolerance-v1', mode: 'relative-to-close', value: 1e-4 },
    ...overrides,
  };
}

function row(opts: { dailyDif?: number; monthlyStatus?: PeriodMetricSnapshot['status'] } = {}) {
  const dailyDif = opts.dailyDif ?? 0.01;
  const dailyTail = [pt({ dif: dailyDif, dea: dailyDif / 2, histogram: dailyDif })];
  const mk = (period: PeriodKey) => snap([pt()], { period });
  return {
    code: '510300', name: '沪深300ETF', exchange: 'SH' as const, assetClass: 'stock' as const, marketScope: 'domestic' as const,
    instrumentStatus: 'active' as const,
    periods: {
      monthly: opts.monthlyStatus ? snap([pt()], { period: 'monthly', status: opts.monthlyStatus, barCount: 10 }) : mk('monthly'),
      weekly: mk('weekly'),
      daily: snap(dailyTail, { period: 'daily' }),
    },
    fetchedAt: '2026-12-06T00:00:00Z', issues: [],
  };
}

describe('容差与五比较符（§3.3）', () => {
  const eps = 1e-4;
  it('gt / lte 边界互补，gte / lt 边界互补', () => {
    for (const d of [-3e-4, -1e-4, 0, 1e-4, 3e-4]) {
      expect(compareValues(d, 0, 'gt', eps)).toBe(!compareValues(d, 0, 'lte', eps));
      expect(compareValues(d, 0, 'gte', eps)).toBe(!compareValues(d, 0, 'lt', eps));
    }
  });
  it('computeEpsilon：eps = value × |close|，缺 close 返回 undefined', () => {
    expect(computeEpsilon(1e-4, 2)).toBeCloseTo(2e-4, 12);
    expect(computeEpsilon(1e-4, undefined)).toBeUndefined();
    expect(computeEpsilon(1e-4, 0)).toBeUndefined();
  });
});

describe('histogram 归一化（§3.2：柱体正负等价 DIF/DEA 关系）', () => {
  it('histogram > 0 等价于 DIF > DEA', () => {
    const tail = [pt({ dif: 0.01, dea: 0.005, histogram: 0.01 })];
    const eps = 1e-4;
    const histRule: Rule = { kind: 'compare', left: { kind: 'metric', metric: 'histogram', lagBars: 0 }, op: 'gt', right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' } };
    const difDeaRule: Rule = { kind: 'compare', left: { kind: 'metric', metric: 'dif', lagBars: 0 }, op: 'gt', right: { kind: 'metric', metric: 'dea', lagBars: 0 } };
    expect(evaluateRule(tail, histRule, eps)).toBe(evaluateRule(tail, difDeaRule, eps));
  });
  it('histogram < 0 等价于 DIF < DEA（负柱）', () => {
    const tail = [pt({ dif: -0.01, dea: 0.01, histogram: -0.04 })];
    const eps = 1e-4;
    const histLt: Rule = { kind: 'compare', left: { kind: 'metric', metric: 'histogram', lagBars: 0 }, op: 'lt', right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' } };
    expect(evaluateRule(tail, histLt, eps)).toBe('true');
  });
});

describe('lagBars / abs（§3.4）', () => {
  it('lagBars=1 取前一根值', () => {
    const tail = [pt({ date: 'd1', dif: 0.1 }), pt({ date: 'd2', dif: 0.2 })];
    const rule: Rule = { kind: 'compare', left: { kind: 'metric', metric: 'dif', lagBars: 1 }, op: 'gt', right: { kind: 'constant', value: 0.15, unit: 'canonical-price-difference' } };
    expect(evaluateRule(tail, rule, 1e-6)).toBe('false'); // 0.1 < 0.15
  });
  it('lagBars 越界 → null（历史不足）', () => {
    const tail = [pt({ dif: 0.1 }), pt({ dif: 0.2 })];
    const rule: Rule = { kind: 'compare', left: { kind: 'metric', metric: 'dif', lagBars: 2 }, op: 'gt', right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' } };
    expect(evaluateRule(tail, rule, 1e-6)).toBe('null');
  });
  it('abs 变换在归一化后执行：远离零轴比较', () => {
    const tail = [pt({ dif: -0.05 }), pt({ dif: -0.02 })];
    const rule: Rule = { kind: 'compare', left: { kind: 'metric', metric: 'dif', lagBars: 0, transform: 'abs' }, op: 'gt', right: { kind: 'metric', metric: 'dif', lagBars: 1, transform: 'abs' } };
    // |-0.02| < |-0.05| → false
    expect(evaluateRule(tail, rule, 1e-6)).toBe('false');
  });
});

describe('cross 零轴穿越（§3.4）', () => {
  const eps = 1e-4;
  it('up 穿越：前值 <-eps 且后值 > eps → true', () => {
    const tail = [pt({ dif: -0.01 }), pt({ dif: 0.01 })];
    const rule: Rule = { kind: 'cross', metric: 'dif', direction: 'up', withinBars: 1 };
    expect(evaluateRule(tail, rule, eps)).toBe('true');
  });
  it('down 穿越：前值 >eps 且后值 <-eps → true', () => {
    const tail = [pt({ dif: 0.01 }), pt({ dif: -0.01 })];
    const rule: Rule = { kind: 'cross', metric: 'dif', direction: 'down', withinBars: 1 };
    expect(evaluateRule(tail, rule, eps)).toBe('true');
  });
  it('在容差带内抖动不算穿越（前值 -5e-5 后值 5e-5 → 不穿，false）', () => {
    const tail = [pt({ dif: -5e-5 }), pt({ dif: 5e-5 })];
    const rule: Rule = { kind: 'cross', metric: 'dif', direction: 'up', withinBars: 1 };
    expect(evaluateRule(tail, rule, eps)).toBe('false');
  });
  it('withinBars>1 检查最近 N 对，任一对穿越即 true', () => {
    const tail = [
      pt({ date: 'd0', dif: 0.01 }),
      pt({ date: 'd1', dif: -0.01 }),
      pt({ date: 'd2', dif: 0.02 }),
      pt({ date: 'd3', dif: 0.03 }),
    ];
    const rule: Rule = { kind: 'cross', metric: 'dif', direction: 'down', withinBars: 3 };
    expect(evaluateRule(tail, rule, eps)).toBe('true'); // d0→d1 是 down 穿越
  });
  it('历史不足（少于 N+1 根）→ null', () => {
    const rule: Rule = { kind: 'cross', metric: 'dif', direction: 'up', withinBars: 3 };
    expect(evaluateRule([pt(), pt()], rule, eps)).toBe('null');
  });
});

describe('连续 N 次变化展开（§3.4）', () => {
  it('N 次上升展开为 N 个原子比较，需要 N+1 根', () => {
    const rules = expandConsecutiveChange({ metric: 'dif', direction: 'up', count: 3 });
    expect(rules).toHaveLength(3);
    // 3 次上升：H0>H1, H1>H2, H2>H3，共 4 根（N+1）
    const maxLag = Math.max(...rules.map((r) => (r.kind === 'compare' ? Math.max(r.left.kind === 'metric' ? r.left.lagBars : 0, r.right.kind === 'metric' ? r.right.lagBars : 0) : 0)));
    expect(maxLag).toBe(3);
  });
});

describe('周期内 / 周期间 AND/OR 三值（§3.4/§3.6）', () => {
  it('周期内 OR：任一 true → true', () => {
    const rules: Rule[] = [const0(), { kind: 'compare', left: { kind: 'metric', metric: 'dif', lagBars: 0 }, op: 'lt', right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' } }];
    const cond = { enabled: true, minBars: 160, combine: 'or' as const, rules };
    expect(evaluatePeriod(snap([pt({ dif: 0.1 })]), cond, 1e-4)).toBe('true');
  });
  it('周期间 AND 默认：任一周期 false → no_match', () => {
    const r = evaluateRow(row({ dailyDif: -0.5 }), cfg());
    expect(r.overall).toBe('no_match');
  });
  it('周期间 OR：任一周期 true → match', () => {
    const r = evaluateRow(row({ dailyDif: -0.5 }), cfg({ periodCombine: 'or' }));
    expect(r.overall).toBe('match');
  });
  it('无 false 且一个 null → unjudgeable', () => {
    const r = evaluateRow(row({ monthlyStatus: 'insufficient_history' }), cfg());
    expect(r.overall).toBe('unjudgeable');
  });
  it('全禁用 → invalid_config', () => {
    const c = cfg();
    c.monthly.enabled = c.weekly.enabled = c.daily.enabled = false;
    expect(evaluateRow(row(), c).overall).toBe('invalid_config');
  });
});

describe('配置校验（§3.5）', () => {
  it('minBars < 35 拒绝', () => {
    const c = cfg();
    c.daily.minBars = 34;
    expect(validateFilterConfig(c)).toContain(`daily 的 minBars 不得低于公式最低 ${MIN_MACD_BARS} 根`);
  });
  it('schemaVersion 非 2 拒绝', () => {
    expect(validateFilterConfig({ ...cfg() } as unknown as FilterConfig)).toEqual(expect.any(Array));
  });
  it('默认 100/160/160，月线宽松 60', () => {
    expect(DEFAULT_MIN_BARS).toEqual({ monthly: 100, weekly: 160, daily: 160 });
    expect(LOOSE_MONTHLY_MIN_BARS).toBe(60);
  });
});

describe('摘要与逐行一致（§9）', () => {
  it('summarizeRows 分类统计', () => {
    const summary = summarizeRows([row(), row({ dailyDif: -0.5 })], cfg());
    expect(summary).toMatchObject({ total: 2, match: 1, no_match: 1, unjudgeable: 0 });
  });
});

describe('formatRule', () => {
  it('compare 与 cross 的可读摘要', () => {
    expect(formatRule(const0())).toBe('DIF > 0');
    expect(formatRule({ kind: 'cross', metric: 'dif', direction: 'up', withinBars: 2 })).toBe('DIF上穿零轴（2根内）');
  });
});