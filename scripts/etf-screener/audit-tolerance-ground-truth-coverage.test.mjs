import { describe, expect, it } from 'vitest';
import { auditToleranceGroundTruthCoverage } from './audit-tolerance-ground-truth-coverage.mjs';

const sample = (id, period, source, expectedEqual, close = 4, difference = 0.0002) => ({
  id, period, source, expectedEqual, close, difference,
  evidence: {
    instrumentCode: '510300',
    observedAt: '2026-01-06T00:00:00.000Z',
    inputMetric: 'canonical-dif-minus-dea',
    inputValue: difference,
  },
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
      evidenceVerifiedCount: 3,
      toleranceSelection: 'not-performed',
    });
    expect(result.groups).toContainEqual(expect.objectContaining({
      period: 'monthly', source: 'sse', total: 2, labeled: 1, unlabeled: 1,
      independentlyEqual: 1, independentlyNotEqual: 0,
    }));
  });

  it('rejects duplicate IDs and malformed sample rows', () => {
    expect(() => auditToleranceGroundTruthCoverage([
      sample('same', 'daily', 'sse', true),
      sample('same', 'weekly', 'szse', false),
    ])).toThrow('duplicate sample id: same');
    expect(() => auditToleranceGroundTruthCoverage([
      { ...sample('bad-id', 'daily', 'sse', true), id: ' bad-id ' },
    ])).toThrow('trimmed stable id');
    expect(() => auditToleranceGroundTruthCoverage([
      { ...sample('bad', 'daily', 'sse', null), close: 0 },
    ])).toThrow('positive finite close');
  });

  it('requires source-linked evidence and checks canonical values against raw input', () => {
    const { evidence: _evidence, ...withoutEvidence } = sample('missing', 'daily', 'sse', null);
    expect(() => auditToleranceGroundTruthCoverage([withoutEvidence]))
      .toThrow('requires raw evidence metadata');
    expect(() => auditToleranceGroundTruthCoverage([{
      ...sample('mismatch', 'daily', 'sse', true),
      difference: 0.0003,
    }])).toThrow('does not match its preserved raw evidence');
    expect(() => auditToleranceGroundTruthCoverage([{
      ...sample('bad-code', 'daily', 'sse', true),
      evidence: { ...sample('bad-code', 'daily', 'sse', true).evidence, instrumentCode: '51030' },
    }])).toThrow('six-digit evidence.instrumentCode');
  });
});
