import { describe, expect, it } from 'vitest';
import { evaluateToleranceGroundTruth } from './evaluate-tolerance-ground-truth.mjs';

const evidence = (instrumentCode, observedAt, inputValue) => ({
  instrumentCode,
  observedAt,
  inputMetric: 'canonical-dif-minus-dea',
  inputValue,
});
const samples = [
  { id: 'm-1', source: 'sse:510300', period: 'monthly', close: 4, difference: 0.0004, expectedEqual: true, evidence: evidence('510300', '2026-01-30T00:00:00.000Z', 0.0004) },
  { id: 'w-1', source: 'sse:510300', period: 'weekly', close: 4, difference: 0.000401, expectedEqual: false, evidence: evidence('510300', '2026-01-09T00:00:00.000Z', 0.000401) },
  { id: 'd-1', source: 'szse:159915', period: 'daily', close: 2, difference: 0.0002, expectedEqual: false, evidence: evidence('159915', '2026-01-05T00:00:00.000Z', 0.0002) },
  { id: 'd-2', source: 'szse:159915', period: 'daily', close: 2, difference: 0.0001, expectedEqual: true, evidence: evidence('159915', '2026-01-06T00:00:00.000Z', 0.0001) },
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

  it('rejects malformed rows instead of silently excluding them from metrics', () => {
    expect(() => evaluateToleranceGroundTruth([...samples, { id: 'bad', close: 0 }], [1e-4]))
      .toThrow('requires source provenance');
  });

  it('requires complete raw provenance and verifies normalized values', () => {
    const { evidence: _evidence, ...withoutEvidence } = samples[0];
    expect(() => evaluateToleranceGroundTruth([withoutEvidence], [1e-4]))
      .toThrow('requires raw evidence metadata');
    expect(() => evaluateToleranceGroundTruth([{
      ...samples[0],
      difference: 0.0003,
    }], [1e-4])).toThrow('does not match its preserved raw evidence');
    expect(() => evaluateToleranceGroundTruth([{
      ...samples[0],
      evidence: { ...samples[0].evidence, instrumentCode: '51030' },
    }], [1e-4])).toThrow('six-digit evidence.instrumentCode');
  });

  it('rejects duplicate valid sample IDs instead of double-weighting observations', () => {
    expect(() => evaluateToleranceGroundTruth([
      ...samples,
      { ...samples[0], expectedEqual: false },
    ], [1e-4])).toThrow('duplicate ground-truth sample id: m-1');
  });

  it('rejects duplicate tolerance candidates, empty datasets and invalid tolerances', () => {
    expect(() => evaluateToleranceGroundTruth([], [1e-4])).toThrow('non-empty array');
    expect(() => evaluateToleranceGroundTruth(samples, [1e-4, 1e-4])).toThrow('duplicate tolerance candidate');
    expect(() => evaluateToleranceGroundTruth(samples, [Number.NaN])).toThrow('finite non-negative');
  });
});
