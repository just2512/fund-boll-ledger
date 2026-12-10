import { describe, expect, it } from 'vitest';
import { prepareToleranceAnnotationTemplate } from './prepare-tolerance-annotation-template.mjs';

const provenance = {
  source: 'eastmoney-clist',
  instrumentCode: '510300',
  observedAt: '2026-12-10T08:00:00.000Z',
  period: 'monthly',
  close: 4,
};

describe('P0 tolerance annotation template preparation', () => {
  it('keeps canonical DIF-DEA values and leaves labels explicitly unassigned', () => {
    const result = prepareToleranceAnnotationTemplate([
      { ...provenance, id: 'sample-1', difference: 0.0002 },
    ]);
    expect(result.annotationStatus).toBe('requires-independent-review');
    expect(result.samples[0]).toMatchObject({
      id: 'sample-1',
      difference: 0.0002,
      expectedEqual: null,
      evidence: { inputMetric: 'canonical-dif-minus-dea' },
    });
  });

  it('normalizes raw histogram by two without changing the raw evidence', () => {
    const result = prepareToleranceAnnotationTemplate([
      { ...provenance, id: 'sample-2', histogram: 0.0004 },
    ]);
    expect(result.samples[0].difference).toBe(0.0002);
    expect(result.samples[0].evidence.inputValue).toBe(0.0004);
    expect(result.samples[0].expectedEqual).toBeNull();
  });

  it('rejects missing provenance, invalid values, and duplicate IDs', () => {
    expect(() => prepareToleranceAnnotationTemplate([
      { ...provenance, id: 'x', difference: 0 },
      { ...provenance, id: ' x ', difference: 0 },
    ])).toThrow('duplicate observation id: x');
    expect(() => prepareToleranceAnnotationTemplate([
      { ...provenance, id: 'x', difference: 0, histogram: 0 },
    ])).toThrow('exactly one');
    expect(() => prepareToleranceAnnotationTemplate([
      { ...provenance, id: 'x', close: 0, difference: 0 },
    ])).toThrow('positive finite close');
  });
});
