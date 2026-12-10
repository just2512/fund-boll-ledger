import { describe, expect, it } from 'vitest';
import { evaluateToleranceGroundTruth } from './evaluate-tolerance-ground-truth.mjs';

const samples = [
  { id: 'm-1', source: 'sse:510300:2026-01', period: 'monthly', close: 4, difference: 0.0004, expectedEqual: true },
  { id: 'w-1', source: 'sse:510300:2026-W02', period: 'weekly', close: 4, difference: 0.000401, expectedEqual: false },
  { id: 'd-1', source: 'szse:159915:2026-01-05', period: 'daily', close: 2, difference: 0.0002, expectedEqual: false },
  { id: 'd-2', source: 'szse:159915:2026-01-06', period: 'daily', close: 2, difference: 0.0001, expectedEqual: true },
];

describe('P0 tolerance ground-truth evaluator', () => {
  it('computes false positives and false negatives against independent labels', () => {
    const result = evaluateToleranceGroundTruth(samples, [1e-4]).results[0];
    expect(result).toMatchObject({
      sampleCount: 4,
      truePositive: 2,
      falsePositive: 1,
      trueNegative: 1,
      falseNegative: 0,
    });
  });

  it('uses an inclusive epsilon boundary and reports per-period counts', () => {
    const result = evaluateToleranceGroundTruth(samples, [1e-4]).results[0];
    expect(result.byPeriod.monthly.truePositive).toBe(1);
    expect(result.byPeriod.weekly.trueNegative).toBe(1);
    expect(result.byPeriod.daily.falsePositive).toBe(1);
    expect(result.byPeriod.daily.truePositive).toBe(1);
  });

  it('exposes candidate tolerance trade-offs instead of selecting a winner', () => {
    const result = evaluateToleranceGroundTruth(samples, [5e-5, 1e-4, 2e-4]).results;
    expect(result.map((item) => item.tolerance)).toEqual([5e-5, 1e-4, 2e-4]);
    expect(result[0].falseNegative).toBe(1);
    expect(result[2].falsePositive).toBe(2);
    expect(result[2].falseNegative).toBe(0);
  });

  it('excludes malformed rows and reports their count', () => {
    const result = evaluateToleranceGroundTruth([...samples, { id: 'bad', close: 0 }], [1e-4]);
    expect(result.invalidSamples).toBe(1);
    expect(result.results[0].sampleCount).toBe(4);
  });

  it('rejects duplicate valid sample IDs instead of double-weighting observations', () => {
    expect(() => evaluateToleranceGroundTruth([
      ...samples,
      { ...samples[0], expectedEqual: false },
    ], [1e-4])).toThrow('duplicate ground-truth sample id: m-1');
  });

  it('rejects empty datasets and invalid tolerance candidates', () => {
    expect(() => evaluateToleranceGroundTruth([], [1e-4])).toThrow('non-empty array');
    expect(() => evaluateToleranceGroundTruth(samples, [Number.NaN])).toThrow('finite non-negative');
  });
});
