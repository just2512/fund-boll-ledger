import type { CompareOp, Rule } from './types';

export type HistogramChangeKind =
  | 'value-rising'
  | 'value-falling'
  | 'value-unchanged'
  | 'length-expanding'
  | 'length-contracting'
  | 'length-unchanged';

export type ConsecutiveCount = 1 | 2 | 3 | 4 | 5;

interface ChangeSpec {
  op: CompareOp;
  absolute: boolean;
}

const SPECS: Record<HistogramChangeKind, ChangeSpec> = {
  'value-rising': { op: 'gt', absolute: false },
  'value-falling': { op: 'lt', absolute: false },
  'value-unchanged': { op: 'eq', absolute: false },
  'length-expanding': { op: 'gt', absolute: true },
  'length-contracting': { op: 'lt', absolute: true },
  'length-unchanged': { op: 'eq', absolute: true },
};

function isConsecutiveCount(value: number): value is ConsecutiveCount {
  return Number.isInteger(value) && value >= 1 && value <= 5;
}

/**
 * Compile a user-facing histogram change into adjacent-bar comparisons.
 * A count of N always emits N rules and therefore requires N+1 valid bars.
 * Histogram normalization and epsilon remain owned by the existing evaluator.
 */
export function compileHistogramChange(kind: HistogramChangeKind, count: number = 1): Rule[] {
  if (!isConsecutiveCount(count)) {
    throw new RangeError('连续变化次数必须为 1 到 5');
  }
  const spec = SPECS[kind];
  return Array.from({ length: count }, (_, index): Rule => ({
    kind: 'compare',
    left: {
      kind: 'metric',
      metric: 'histogram',
      lagBars: index as 0 | 1 | 2 | 3 | 4,
      ...(spec.absolute ? { transform: 'abs' as const } : {}),
    },
    op: spec.op,
    right: {
      kind: 'metric',
      metric: 'histogram',
      lagBars: (index + 1) as 1 | 2 | 3 | 4 | 5,
      ...(spec.absolute ? { transform: 'abs' as const } : {}),
    },
  }));
}

/**
 * Reconstruct one consecutive condition from the flat, AND-combined Rule list.
 * Only a contiguous 0→1→… lag chain with identical operator/transform is grouped.
 */
export function identifyHistogramChange(
  rules: readonly Rule[],
  startIndex: number,
): { kind: HistogramChangeKind; count: ConsecutiveCount } | undefined {
  const first = rules[startIndex];
  if (!first || first.kind !== 'compare'
    || first.left.kind !== 'metric' || first.right.kind !== 'metric'
    || first.left.metric !== 'histogram' || first.right.metric !== 'histogram'
    || first.left.lagBars !== 0 || first.right.lagBars !== 1) return undefined;

  const firstTransform = first.left.transform;
  if ((firstTransform !== undefined && firstTransform !== 'abs') || first.right.transform !== firstTransform) return undefined;
  const absolute = firstTransform === 'abs';
  const kind = (Object.entries(SPECS) as [HistogramChangeKind, ChangeSpec][])
    .find(([, spec]) => spec.op === first.op && spec.absolute === absolute)?.[0];
  if (!kind) return undefined;

  let count = 1;
  while (count < 5) {
    const next = rules[startIndex + count];
    if (!next || next.kind !== 'compare'
      || next.left.kind !== 'metric' || next.right.kind !== 'metric'
      || next.left.metric !== 'histogram' || next.right.metric !== 'histogram'
      || next.left.lagBars !== count || next.right.lagBars !== count + 1
      || next.op !== first.op
      || next.left.transform !== firstTransform
      || next.right.transform !== firstTransform) break;
    count += 1;
  }
  return { kind, count: count as ConsecutiveCount };
}
