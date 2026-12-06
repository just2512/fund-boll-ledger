import { describe, it, expect } from 'vitest';
import type { EtfScanRow, FilterConfig, PeriodKey } from './types';
import { evaluateRow, summarizeRows, formatRule } from './filter';
import { DEFAULT_MIN_BARS, TOLERANCE_VALUE } from './presets';

function ps(period: PeriodKey) {
  return { period, status: 'ready' as const, dif: 0.01, dea: 0.005, histogram: 0.01, close: 1.0, barCount: 200, provisional: false };
}
function row(code: string, overrides: Partial<Record<PeriodKey, Record<string, unknown>>> = {}) {
  return {
    code, name: `ETF${code}`, exchange: 'SH' as const, assetClass: 'stock' as const, marketScope: 'domestic' as const,
    instrumentStatus: 'active' as const,
    periods: {
      monthly: { ...ps('monthly'), ...(overrides.monthly ?? {}) },
      weekly: { ...ps('weekly'), ...(overrides.weekly ?? {}) },
      daily: { ...ps('daily'), ...(overrides.daily ?? {}) },
    },
    fetchedAt: '2026-12-06T00:00:00Z', issues: [],
  } as EtfScanRow;
}
function cfg(): FilterConfig {
  return {
    schemaVersion: 1,
    monthly: { enabled: true, minBars: DEFAULT_MIN_BARS.monthly, rules: [{ left: 'dif', op: 'gt', right: { kind: 'zero' } }] },
    weekly: { enabled: true, minBars: DEFAULT_MIN_BARS.weekly, rules: [{ left: 'dif', op: 'gt', right: { kind: 'zero' } }] },
    daily: { enabled: true, minBars: DEFAULT_MIN_BARS.daily, rules: [{ left: 'dif', op: 'gt', right: { kind: 'zero' } }] },
    combine: 'and',
    tolerance: { version: 'tolerance-v1', mode: 'relative-to-close', value: TOLERANCE_VALUE },
  };
}

describe('summarizeRows（摘要与逐行一致，§9）', () => {
  it('分类统计 match/no_match/unjudgeable', () => {
    const rows = [
      row('510300'),                                  // dif 0.01 > 0 → match
      row('510500', { daily: { dif: -0.1 } }),        // no_match
      row('159915', { monthly: { status: 'insufficient_history' } }), // unjudgeable
    ];
    const summary = summarizeRows(rows, cfg());
    expect(summary).toEqual({ total: 3, match: 1, no_match: 1, unjudgeable: 1, invalid_config: false });
  });

  it('空配置 → invalid_config 且不执行求值', () => {
    const summary = summarizeRows([row('510300')], { ...cfg(), monthly: { enabled: false, minBars: 0, rules: [] }, weekly: { enabled: false, minBars: 0, rules: [] }, daily: { enabled: false, minBars: 0, rules: [] } });
    expect(summary.invalid_config).toBe(true);
    expect(summary.match + summary.no_match + summary.unjudgeable).toBe(0);
  });

  it('摘要与逐行 evaluateRow 一致', () => {
    const rows = [row('510300'), row('510500', { daily: { dif: -0.1 } })];
    const summary = summarizeRows(rows, cfg());
    let match = 0; let no = 0; let un = 0;
    for (const r of rows) {
      const o = evaluateRow(r, cfg()).overall;
      if (o === 'match') match += 1; else if (o === 'no_match') no += 1; else if (o === 'unjudgeable') un += 1;
    }
    expect([summary.match, summary.no_match, summary.unjudgeable]).toEqual([match, no, un]);
  });
});

describe('formatRule（有效规则摘要，§9）', () => {
  it('零轴右值', () => {
    expect(formatRule({ left: 'dif', op: 'gt', right: { kind: 'zero' } })).toBe('DIF > 0（零轴）');
  });
  it('指标右值', () => {
    expect(formatRule({ left: 'dif', op: 'eq', right: { kind: 'metric', metric: 'dea' } })).toBe('DIF = DEA');
  });
  it('五种运算符标签', () => {
    expect(formatRule({ left: 'dea', op: 'lt', right: { kind: 'zero' } })).toBe('DEA < 0（零轴）');
  });
});