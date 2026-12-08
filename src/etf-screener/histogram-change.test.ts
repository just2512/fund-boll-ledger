import { describe, expect, it } from 'vitest';
import { evaluateRule } from './filter';
import { compileHistogramChange, identifyHistogramChange, type HistogramChangeKind } from './histogram-change';
import type { MacdHistorySnapshotPoint, Rule } from './types';

function tail(values: number[]): MacdHistorySnapshotPoint[] {
  return values.map((histogram, index) => ({
    date: `2026-12-${String(index + 1).padStart(2, '0')}`,
    close: 10,
    dif: histogram / 2,
    dea: 0,
    histogram,
    provisional: false,
  }));
}

function allTrue(rules: Rule[], values: number[], eps = 1e-4): boolean {
  const points = tail(values);
  return rules.every((rule) => evaluateRule(points, rule, eps) === 'true');
}

describe('histogram simple-condition compiler', () => {
  const kinds: HistogramChangeKind[] = [
    'value-rising', 'value-falling', 'value-unchanged',
    'length-expanding', 'length-contracting', 'length-unchanged',
  ];

  it.each(kinds)('%s expands every adjacent pair for N=1..5 and round-trips', (kind) => {
    for (let count = 1; count <= 5; count += 1) {
      const rules = compileHistogramChange(kind, count);
      expect(rules).toHaveLength(count);
      expect(identifyHistogramChange(rules, 0)).toEqual({ kind, count });
      for (let index = 0; index < count; index += 1) {
        const rule = rules[index];
        expect(rule).toBeDefined();
        if (rule?.kind === 'compare') {
          expect(rule.left.kind === 'metric' ? rule.left.lagBars : -1).toBe(index);
          expect(rule.right.kind === 'metric' ? rule.right.lagBars : -1).toBe(index + 1);
        }
      }
    }
  });

  it('keeps signed value direction separate from absolute-length direction', () => {
    expect(allTrue(compileHistogramChange('value-rising'), [-0.8, -0.5])).toBe(true);
    expect(allTrue(compileHistogramChange('length-contracting'), [-0.8, -0.5])).toBe(true);
    expect(allTrue(compileHistogramChange('value-falling'), [-0.5, -0.8])).toBe(true);
    expect(allTrue(compileHistogramChange('length-expanding'), [-0.5, -0.8])).toBe(true);
  });

  it('basic unchanged uses the existing normalized epsilon equality', () => {
    expect(allTrue(compileHistogramChange('value-unchanged'), [0.2, 0.2001])).toBe(true);
    expect(allTrue(compileHistogramChange('value-unchanged'), [0.2, 0.201])).toBe(false);
    expect(allTrue(compileHistogramChange('length-unchanged'), [-0.2, 0.2001])).toBe(true);
  });

  it('continuous N requires every adjacent comparison, not only matching endpoints', () => {
    const risingTwice = compileHistogramChange('value-rising', 2);
    expect(allTrue(risingTwice, [0.1, 0.3, 0.2])).toBe(false);
    expect(allTrue(risingTwice, [0.1, 0.2, 0.3])).toBe(true);
    const secondRule = risingTwice[1];
    expect(secondRule).toBeDefined();
    if (secondRule) expect(evaluateRule(tail([0.1, 0.2]), secondRule, 1e-4)).toBe('null');
  });

  it('rejects counts outside the v1 range', () => {
    expect(() => compileHistogramChange('value-rising', 0)).toThrow(RangeError);
    expect(() => compileHistogramChange('value-rising', 6)).toThrow(RangeError);
    expect(() => compileHistogramChange('value-rising', 1.5)).toThrow(RangeError);
  });

  it('does not group unrelated rules, a broken lag chain, or identity transforms', () => {
    const rules = compileHistogramChange('value-rising', 2);
    const broken = [rules[0], compileHistogramChange('value-falling')[0]];
    expect(identifyHistogramChange(broken, 0)).toEqual({ kind: 'value-rising', count: 1 });
    expect(identifyHistogramChange([compileHistogramChange('length-expanding')[0]], 0))
      .toEqual({ kind: 'length-expanding', count: 1 });
    const identityRule: Rule = {
      kind: 'compare',
      left: { kind: 'metric', metric: 'histogram', lagBars: 0, transform: 'identity' },
      op: 'gt',
      right: { kind: 'metric', metric: 'histogram', lagBars: 1 },
    };
    expect(identifyHistogramChange([identityRule], 0)).toBeUndefined();
  });
});
