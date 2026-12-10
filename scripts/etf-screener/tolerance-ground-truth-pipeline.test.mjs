import { describe, expect, it } from 'vitest';
import { prepareToleranceAnnotationTemplate } from './prepare-tolerance-annotation-template.mjs';
import { auditToleranceGroundTruthCoverage } from './audit-tolerance-ground-truth-coverage.mjs';
import { evaluateToleranceGroundTruth } from './evaluate-tolerance-ground-truth.mjs';

describe('P0 tolerance ground-truth workflow', () => {
  it('keeps captured observations unlabeled until review, then audits and evaluates the same evidence', () => {
    const observations = [
      { id: 'm-equal', source: 'eastmoney-push2his-fqt0', instrumentCode: '510300', observedAt: '2026-01-30T00:00:00.000Z', period: 'monthly', close: 4, difference: 0.0004 },
      { id: 'm-not-equal', source: 'eastmoney-push2his-fqt0', instrumentCode: '159915', observedAt: '2026-01-30T00:00:00.000Z', period: 'monthly', close: 4, histogram: 0.000802 },
      { id: 'w-equal', source: 'eastmoney-push2his-fqt0', instrumentCode: '510300', observedAt: '2026-01-09T00:00:00.000Z', period: 'weekly', close: 4, difference: 0.0004 },
      { id: 'w-not-equal', source: 'eastmoney-push2his-fqt0', instrumentCode: '159915', observedAt: '2026-01-09T00:00:00.000Z', period: 'weekly', close: 4, difference: 0.000401 },
      { id: 'd-equal', source: 'eastmoney-push2his-fqt0', instrumentCode: '510300', observedAt: '2026-01-06T00:00:00.000Z', period: 'daily', close: 2, difference: 0.0001 },
      { id: 'd-not-equal', source: 'eastmoney-push2his-fqt0', instrumentCode: '159915', observedAt: '2026-01-06T00:00:00.000Z', period: 'daily', close: 2, difference: 0.000201 },
    ];
    const template = prepareToleranceAnnotationTemplate(observations);
    expect(template.samples.every(sample => sample.expectedEqual === null)).toBe(true);

    // These fixture labels stand in for a human review step; production tooling never assigns them.
    const reviewed = template.samples.map(sample => ({
      ...sample,
      expectedEqual: !sample.id.endsWith('not-equal'),
    }));
    const coverage = auditToleranceGroundTruthCoverage(reviewed);
    expect(coverage).toMatchObject({
      sampleCount: 6,
      labeledCount: 6,
      unlabeledCount: 0,
      toleranceSelection: 'not-performed',
    });

    const evaluated = evaluateToleranceGroundTruth(reviewed, [1e-4]).results[0];
    expect(evaluated).toMatchObject({
      sampleCount: 6,
      truePositive: 3,
      falsePositive: 0,
      trueNegative: 3,
      falseNegative: 0,
    });
    expect(evaluated.byPeriod.monthly.truePositive).toBe(1);
    expect(evaluated.byPeriod.weekly.trueNegative).toBe(1);
    expect(evaluated.byPeriod.daily.truePositive).toBe(1);
  });
});
