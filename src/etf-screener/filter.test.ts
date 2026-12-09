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
  it('五种比较符在 epsilon 精确边界遵循开闭区间定义', () => {
    expect(compareValues(eps, 0, 'gt', eps)).toBe(false);
    expect(compareValues(-eps, 0, 'gte', eps)).toBe(true);
    expect(compareValues(-eps, 0, 'lt', eps)).toBe(false);
    expect(compareValues(eps, 0, 'lte', eps)).toBe(true);
    expect(compareValues(eps, 0, 'eq', eps)).toBe(true);
  });
  it('eq 在容差带闭区间内为 true，刚越界即为 false', () => {
    expect(compareValues(eps, 0, 'eq', eps)).toBe(true);
    expect(compareValues(-eps, 0, 'eq', eps)).toBe(true);
    expect(compareValues(eps + 1e-9, 0, 'eq', eps)).toBe(false);
    expect(compareValues(-eps - 1e-9, 0, 'eq', eps)).toBe(false);
  });
  it('computeEpsilon：eps = value × |close|，缺 close 返回 undefined', () => {
    expect(computeEpsilon(1e-4, 2)).toBeCloseTo(2e-4, 12);
    expect(computeEpsilon(1e-4, undefined)).toBeUndefined();
    expect(computeEpsilon(1e-4, 0)).toBeUndefined();
  });
  it('computeEpsilon：拒绝负容差、非有限容差和非正/非有限收盘价', () => {
    for (const tolerance of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(computeEpsilon(tolerance, 2)).toBeUndefined();
    }
    for (const close of [-2, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(computeEpsilon(1e-4, close)).toBeUndefined();
    }
    expect(computeEpsilon(0, 2)).toBe(0);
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
  it.each([
    [0, 'true'],
    [1, 'false'],
    [2, 'true'],
    [3, 'true'],
    [4, 'false'],
    [5, 'false'],
  ] as const)('lagBars=%i 精确读取第 N 根历史', (lagBars, expected) => {
    const values = [-0.3, -0.2, 0.2, 0.1, -0.1, 0.3];
    const tail = values.map((dif, index) => pt({ date: `d${index}`, dif }));
    const rule: Rule = {
      kind: 'compare',
      left: { kind: 'metric', metric: 'dif', lagBars },
      op: 'gt',
      right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' },
    };
    expect(evaluateRule(tail, rule, 1e-6)).toBe(expected);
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
  it('cross up/down 在 ±epsilon 精确边界不算穿越，刚越界才算', () => {
    const upAtBoundary = [pt({ dif: -eps }), pt({ dif: eps })];
    const downAtBoundary = [pt({ dif: eps }), pt({ dif: -eps })];
    const upOutside = [pt({ dif: -eps - 1e-9 }), pt({ dif: eps + 1e-9 })];
    const downOutside = [pt({ dif: eps + 1e-9 }), pt({ dif: -eps - 1e-9 })];

    expect(evaluateRule(upAtBoundary, { kind: 'cross', metric: 'dif', direction: 'up', withinBars: 1 }, eps)).toBe('false');
    expect(evaluateRule(downAtBoundary, { kind: 'cross', metric: 'dif', direction: 'down', withinBars: 1 }, eps)).toBe('false');
    expect(evaluateRule(upOutside, { kind: 'cross', metric: 'dif', direction: 'up', withinBars: 1 }, eps)).toBe('true');
    expect(evaluateRule(downOutside, { kind: 'cross', metric: 'dif', direction: 'down', withinBars: 1 }, eps)).toBe('true');
  });
  it('在容差带内抖动不算穿越（前值 -5e-5 后值 5e-5 → 不穿，false）', () => {
    const tail = [pt({ dif: -5e-5 }), pt({ dif: 5e-5 })];
    const rule: Rule = { kind: 'cross', metric: 'dif', direction: 'up', withinBars: 1 };
    expect(evaluateRule(tail, rule, eps)).toBe('false');
  });
  it.each([1, 2, 3, 4, 5] as const)('withinBars=%i 覆盖最近 N 对且不越界', (withinBars) => {
    const up = Array.from({ length: withinBars + 1 }, (_, index) =>
      pt({ date: `u${index}`, dif: index === 0 ? -0.01 : 0.01 }),
    );
    const down = Array.from({ length: withinBars + 1 }, (_, index) =>
      pt({ date: `d${index}`, dif: index === 0 ? 0.01 : -0.01 }),
    );
    const outsideWindow = Array.from({ length: withinBars + 2 }, (_, index) =>
      pt({ date: `o${index}`, dif: index === 0 ? -0.01 : 0.01 }),
    );
    expect(evaluateRule(up, { kind: 'cross', metric: 'dif', direction: 'up', withinBars }, eps)).toBe('true');
    expect(evaluateRule(down, { kind: 'cross', metric: 'dif', direction: 'down', withinBars }, eps)).toBe('true');
    expect(evaluateRule(outsideWindow, { kind: 'cross', metric: 'dif', direction: 'up', withinBars }, eps)).toBe('false');
  });
  it('历史不足（少于 N+1 根）→ null', () => {
    const rule: Rule = { kind: 'cross', metric: 'dif', direction: 'up', withinBars: 3 };
    expect(evaluateRule([pt(), pt()], rule, eps)).toBe('null');
  });
});

describe('连续 N 次变化展开（§3.4）', () => {
  it.each([1, 2, 3, 4, 5] as const)('N=%i 展开为 N 个原子比较并需要 N+1 根', (count) => {
    const rules = expandConsecutiveChange({ metric: 'dif', direction: 'up', count });
    expect(rules).toHaveLength(count);
    const maxLag = Math.max(...rules.map((rule) => (
      rule.kind === 'compare'
        ? Math.max(
          rule.left.kind === 'metric' ? rule.left.lagBars : 0,
          rule.right.kind === 'metric' ? rule.right.lagBars : 0,
        )
        : 0
    )));
    expect(maxLag).toBe(count);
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

describe('周期内规则三值真值表（§3.4）', () => {
  const stateRule = (state: 'true' | 'false' | 'null'): Rule => {
    if (state === 'null') {
      return {
        kind: 'compare',
        left: { kind: 'metric', metric: 'dif', lagBars: 1 },
        op: 'gt',
        right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' },
      };
    }
    return {
      kind: 'compare',
      left: { kind: 'metric', metric: 'dif', lagBars: 0 },
      op: state === 'true' ? 'gt' : 'lt',
      right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' },
    };
  };
  const periodSnapshot = snap([pt({ dif: 0.01 })], { period: 'daily', barCount: 200 });
  const andCases = [
    ['true', 'true', 'true'],
    ['true', 'false', 'false'],
    ['true', 'null', 'null'],
    ['false', 'true', 'false'],
    ['false', 'false', 'false'],
    ['false', 'null', 'false'],
    ['null', 'true', 'null'],
    ['null', 'false', 'false'],
    ['null', 'null', 'null'],
  ] as const;
  const orCases = [
    ['true', 'true', 'true'],
    ['true', 'false', 'true'],
    ['true', 'null', 'true'],
    ['false', 'true', 'true'],
    ['false', 'false', 'false'],
    ['false', 'null', 'null'],
    ['null', 'true', 'true'],
    ['null', 'false', 'null'],
    ['null', 'null', 'null'],
  ] as const;

  it.each(andCases)('AND: %s + %s => %s', (left, right, expected) => {
    expect(evaluatePeriod(periodSnapshot, {
      enabled: true, minBars: 35, combine: 'and', rules: [stateRule(left), stateRule(right)],
    }, 1e-4)).toBe(expected);
  });

  it.each(orCases)('OR: %s + %s => %s', (left, right, expected) => {
    expect(evaluatePeriod(periodSnapshot, {
      enabled: true, minBars: 35, combine: 'or', rules: [stateRule(left), stateRule(right)],
    }, 1e-4)).toBe(expected);
  });
});

describe('周期间三值真值表（§3.6）', () => {
  const states = ['true', 'false', 'null'] as const;
  const makeRow = (monthly: typeof states[number], weekly: typeof states[number]) => {
    const makePeriod = (period: PeriodKey, state: typeof states[number]) => {
      const dif = state === 'false' ? -0.01 : 0.01;
      return snap([pt({ dif })], {
        period,
        status: state === 'null' ? 'insufficient_history' : 'ready',
        barCount: state === 'null' ? 10 : 200,
      });
    };
    return {
      code: '510300',
      name: '沪深300ETF',
      exchange: 'SH' as const,
      assetClass: 'stock' as const,
      marketScope: 'domestic' as const,
      instrumentStatus: 'active' as const,
      periods: {
        monthly: makePeriod('monthly', monthly),
        weekly: makePeriod('weekly', weekly),
        daily: snap([pt()], { period: 'daily', status: 'insufficient_history', barCount: 10 }),
      },
      fetchedAt: '2026-12-06T00:00:00Z',
      issues: [],
    };
  };
  const andCases = [
    ['true', 'true', 'match'],
    ['true', 'false', 'no_match'],
    ['true', 'null', 'unjudgeable'],
    ['false', 'true', 'no_match'],
    ['false', 'false', 'no_match'],
    ['false', 'null', 'no_match'],
    ['null', 'true', 'unjudgeable'],
    ['null', 'false', 'no_match'],
    ['null', 'null', 'unjudgeable'],
  ] as const;

  it.each(andCases)('AND: %s + %s => %s', (monthly, weekly, expected) => {
    const config = cfg();
    config.daily = { ...config.daily, enabled: false };
    config.periodCombine = 'and';
    expect(evaluateRow(makeRow(monthly, weekly), config).overall).toBe(expected);
  });

  const orCases = [
    ['true', 'true', 'match'],
    ['true', 'false', 'match'],
    ['true', 'null', 'match'],
    ['false', 'true', 'match'],
    ['false', 'false', 'no_match'],
    ['false', 'null', 'unjudgeable'],
    ['null', 'true', 'match'],
    ['null', 'false', 'unjudgeable'],
    ['null', 'null', 'unjudgeable'],
  ] as const;

  it.each(orCases)('OR: %s + %s => %s', (monthly, weekly, expected) => {
    const config = cfg();
    config.daily = { ...config.daily, enabled: false };
    config.periodCombine = 'or';
    expect(evaluateRow(makeRow(monthly, weekly), config).overall).toBe(expected);
  });
});

describe('配置校验（§3.5）', () => {
  it('周期已启用但规则为空时拒绝配置', () => {
    const config = cfg();
    config.daily.rules = [];
    expect(validateFilterConfig(config)).toContain('daily 已启用但没有有效规则');
  });
  it('minBars < 35 拒绝', () => {
    const c = cfg();
    c.daily.minBars = 34;
    expect(validateFilterConfig(c)).toContain(`daily 的 minBars 不得低于公式最低 ${MIN_MACD_BARS} 根`);
  });
  it('schemaVersion 非 2 拒绝', () => {
    const invalid = { ...cfg(), schemaVersion: 3 } as unknown as FilterConfig;
    expect(validateFilterConfig(invalid)).toContain('schemaVersion 必须为 2');
  });
  it('允许零容差，与 computeEpsilon 的既有契约一致', () => {
    const config = cfg();
    config.tolerance.value = 0;
    expect(validateFilterConfig(config)).toEqual([]);
  });

  it('损坏的根配置或周期对象返回校验错误，不抛异常', () => {
    expect(validateFilterConfig(null as unknown as FilterConfig)).toContain('配置必须为对象');
    const malformed = { ...cfg(), daily: null } as unknown as FilterConfig;
    expect(validateFilterConfig(malformed)).toContain('daily 必须为对象');
  });
  it('拒绝无效操作数、比较符和越界 cross 配置', () => {
    const malformed = cfg();
    malformed.daily.rules = [
      { kind: 'compare', left: { kind: 'metric', metric: 'dif', lagBars: 6 }, op: 'gt', right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' } },
      { kind: 'compare', left: { kind: 'constant', value: Number.NaN, unit: 'canonical-price-difference' }, op: 'gt', right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' } },
      { kind: 'cross', metric: 'dea', direction: 'sideways', withinBars: 6 },
      { kind: 'compare', left: { kind: 'metric', metric: 'dif', lagBars: 0 }, op: 'greater', right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' } },
    ] as unknown as Rule[];
    const errors = validateFilterConfig(malformed);
    expect(errors).toContain('daily 第 1 条规则无效：左操作数：lagBars 必须为 0 到 5 的整数');
    expect(errors).toContain('daily 第 2 条规则无效：左操作数：常量必须为有限数');
    expect(errors).toContain('daily 第 3 条规则无效：cross 指标必须为 dif 或 histogram');
    expect(errors).toContain('daily 第 4 条规则无效：比较符无效');
  });
  it('默认 100/160/160，月线宽松 60', () => {
    expect(DEFAULT_MIN_BARS).toEqual({ monthly: 100, weekly: 160, daily: 160 });
    expect(LOOSE_MONTHLY_MIN_BARS).toBe(60);
  });
});

describe('真实上市历史与策略 minBars 分离', () => {
  it('588000 月线 73 根可计算快照，但默认 100 根策略资格为 unjudgeable', () => {
    const candidate = row();
    candidate.periods.monthly = snap([pt()], { period: 'monthly', barCount: 73 });
    const defaultConfig = cfg();
    expect(evaluatePeriod(candidate.periods.monthly, defaultConfig.monthly, defaultConfig.tolerance.value)).toBe('null');
    expect(evaluateRow(candidate, defaultConfig).overall).toBe('unjudgeable');

    const looseConfig = cfg();
    looseConfig.monthly.minBars = LOOSE_MONTHLY_MIN_BARS;
    expect(evaluatePeriod(candidate.periods.monthly, looseConfig.monthly, looseConfig.tolerance.value)).toBe('true');
    expect(evaluateRow(candidate, looseConfig).overall).toBe('match');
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

describe('histogram cross 使用规范化 H/2 尺度', () => {
  const eps = 1e-4;
  const up = { kind: 'cross', metric: 'histogram', direction: 'up', withinBars: 1 } as const;

  it('原始柱体跨越 ±2ε 才对应规范化值跨越 ±ε', () => {
    const tail = [pt({ histogram: -0.0003 }), pt({ histogram: 0.0003 })];
    expect(evaluateRule(tail, up, eps)).toBe('true');
  });

  it('原始柱体恰在 ±2ε 边界时，规范化后不构成严格穿越', () => {
    const tail = [pt({ histogram: -0.0002 }), pt({ histogram: 0.0002 })];
    expect(evaluateRule(tail, up, eps)).toBe('false');
  });

  it('withinBars 只检查最近 N 对柱体，不把窗口外穿越计入结果', () => {
    const tail = [
      pt({ histogram: -0.01 }),
      pt({ histogram: 0.01 }),
      pt({ histogram: 0.02 }),
    ];
    expect(evaluateRule(tail, { ...up, withinBars: 1 }, eps)).toBe('false');
    expect(evaluateRule(tail, { ...up, withinBars: 2 }, eps)).toBe('true');
  });
});
