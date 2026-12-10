import { describe, expect, it } from 'vitest';
import { auditToleranceGroundTruthCoverage } from './audit-tolerance-ground-truth-coverage.mjs';

const sample = (id, period, source, expectedEqual, close = 4, difference = 0.0002) => ({
  id, period, source, expectedEqual, close, difference,
});

describe('P0 tolerance ground-truth coverage audit', () => {
  it('reports labeled and unlabeled coverage by period and source without choosing tolerance', () => {
    const result = auditToleranceGroundTruthCoverage([
      sample('m1', 'monthly', 'sse', true),
      sample('m2', 'monthly', 'sse', null),
      sample('d1', 'daily', 'szse', false, 2, 0.0001),
    ]);
    expect(result).toMatchObject({
      sampleCount: 3,
      labeledCount: 2,
      unlabeledCount: 1,
      toleranceSelection: 'not-performed',
    });
    expect(result.groups).toContainEqual(expect.objectContaining({
      period: 'monthly', source: 'sse', total: 2, labeled: 1, unlabeled: 1,
      independentlyEqual: 1, independentlyNotEqual: 0,
    }));
  });

  it('rejects duplicate IDs and malformed annotation rows', () => {
    expect(() => auditToleranceGroundTruthCoverage([
      sample('same', 'daily', 'sse', true),
      sample(' same ', 'weekly', 'szse', false),
    ])).toThrow('duplicate sample id: same');
    expect(() => auditToleranceGroundTruthCoverage([
      { ...sample('bad', 'daily', 'sse', null), close: 0 },
    ])).toThrow('positive close');
  });
});
