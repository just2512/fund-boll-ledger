import { describe, it, expect } from 'vitest';
import { migrateFilterConfig } from './migration';
import type { FilterConfig } from './types';

const V1 = {
  schemaVersion: 1,
  monthly: { enabled: true, minBars: 100, rules: [{ left: 'dif', op: 'gt', right: { kind: 'zero' } }, { left: 'dif', op: 'eq', right: { kind: 'metric', metric: 'dea' } }] },
  weekly: { enabled: true, minBars: 160, rules: [{ left: 'dea', op: 'lt', right: { kind: 'zero' } }] },
  daily: { enabled: false, minBars: 160, rules: [] },
  combine: 'and',
  tolerance: { version: 'tolerance-v1', mode: 'relative-to-close', value: 1e-4 },
};

describe('FilterConfig v1 → v2 迁移（§3.4）', () => {
  it('正常迁移：schema/periodCombine/每周期 combine/规则左值/右值', () => {
    const result = migrateFilterConfig(V1);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const c = result.config as FilterConfig;
    expect(c.schemaVersion).toBe(2);
    expect(c.periodCombine).toBe('and');
    expect(c.monthly.combine).toBe('and');
    expect(c.monthly.rules[0]).toEqual({
      kind: 'compare',
      left: { kind: 'metric', metric: 'dif', lagBars: 0 },
      op: 'gt',
      right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' },
    });
    const secondRule = c.monthly.rules[1];
    expect(secondRule.kind).toBe('compare');
    if (secondRule.kind === 'compare') expect(secondRule.right).toEqual({ kind: 'metric', metric: 'dea', lagBars: 0 });
    expect(c.daily.enabled).toBe(false);
    // 容差原样保留
    expect(c.tolerance.value).toBe(1e-4);
  });

  it('幂等：v2 输入原样返回', () => {
    const first = migrateFilterConfig(V1);
    if (!first.ok) throw new Error('first migration failed');
    const second = migrateFilterConfig(first.config);
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.config).toEqual(first.config);
  });

  it('迁移前后规则语义一致：DIF>0 在 v2 下仍为 DIF>常数0', () => {
    const result = migrateFilterConfig(V1);
    if (!result.ok) throw new Error('migration failed');
    const migratedRule = result.config.monthly.rules[0];
    expect(migratedRule).toEqual({
      kind: 'compare',
      left: { kind: 'metric', metric: 'dif', lagBars: 0 },
      op: 'gt',
      right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' },
    });
  });

  it('损坏：未知 schemaVersion 拒绝', () => {
    expect(migrateFilterConfig({ ...V1, schemaVersion: 3 })).toMatchObject({ ok: false });
  });

  it('损坏：非对象拒绝', () => {
    expect(migrateFilterConfig('nope')).toMatchObject({ ok: false });
  });

  it('损坏：右值未知拒绝', () => {
    expect(migrateFilterConfig({
      ...V1,
      monthly: { ...V1.monthly, rules: [{ left: 'dif', op: 'gt', right: { kind: 'wat' } }] },
    })).toMatchObject({ ok: false });
  });

  it('损坏：旧 tolerance 版本和数值无效时拒绝迁移', () => {
    for (const version of [undefined, '', '   ', 1]) {
      expect(migrateFilterConfig({
        ...V1,
        tolerance: { ...V1.tolerance, version },
      })).toMatchObject({ ok: false });
    }
    for (const value of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(migrateFilterConfig({
        ...V1,
        tolerance: { ...V1.tolerance, value },
      })).toMatchObject({ ok: false });
    }
  });
});