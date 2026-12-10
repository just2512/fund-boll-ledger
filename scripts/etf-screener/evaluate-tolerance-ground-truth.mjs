import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PERIODS = new Set(['monthly', 'weekly', 'daily']);
const INPUT_METRICS = new Set(['canonical-dif-minus-dea', 'histogram-divided-by-2']);

function validTimestamp(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return false;
  try {
    return new Date(value).toISOString() === value;
  } catch {
    return false;
  }
}

function validateSample(sample, index) {
  if (!sample || typeof sample !== 'object' || Array.isArray(sample)) {
    throw new Error(`sample ${index} must be an object`);
  }
  const id = typeof sample.id === 'string' ? sample.id.trim() : '';
  if (!id || id !== sample.id) throw new Error(`sample ${index} requires a trimmed stable id`);
  if (typeof sample.source !== 'string' || !sample.source.trim()) {
    throw new Error(`sample ${id} requires source provenance`);
  }
  if (!PERIODS.has(sample.period)) throw new Error(`sample ${id} has an unsupported period`);
  if (typeof sample.close !== 'number' || !Number.isFinite(sample.close) || sample.close <= 0) {
    throw new Error(`sample ${id} requires a positive finite close`);
  }
  if (typeof sample.difference !== 'number' || !Number.isFinite(sample.difference)) {
    throw new Error(`sample ${id} requires a finite canonical difference`);
  }
  if (typeof sample.expectedEqual !== 'boolean') {
    throw new Error(`sample ${id} requires an independently adjudicated boolean expectedEqual label`);
  }

  const evidence = sample.evidence;
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
    throw new Error(`sample ${id} requires raw evidence metadata`);
  }
  if (typeof evidence.instrumentCode !== 'string' || !/^\\d{6}$/.test(evidence.instrumentCode)) {
    throw new Error(`sample ${id} requires a six-digit evidence.instrumentCode`);
  }
  if (!validTimestamp(evidence.observedAt)) {
    throw new Error(`sample ${id} requires an ISO-8601 evidence.observedAt timestamp`);
  }
  if (!INPUT_METRICS.has(evidence.inputMetric)) {
    throw new Error(`sample ${id} has an unsupported evidence.inputMetric`);
  }
  if (typeof evidence.inputValue !== 'number' || !Number.isFinite(evidence.inputValue)) {
    throw new Error(`sample ${id} requires a finite evidence.inputValue`);
  }
  const normalizedInput = evidence.inputMetric === 'histogram-divided-by-2'
    ? evidence.inputValue / 2
    : evidence.inputValue;
  if (sample.difference !== normalizedInput) {
    throw new Error(`sample ${id} canonical difference does not match its preserved raw evidence`);
  }
  return id;
}

/**
 * Evaluate independently adjudicated real-market samples against candidate
 * relative-to-close tolerances. Every row must retain the raw evidence emitted
 * by prepare-tolerance-annotation-template; malformed rows fail closed.
 * This function never fetches market data or manufactures labels.
 */
export function evaluateToleranceGroundTruth(samples, toleranceValues = [1e-4]) {
  if (!Array.isArray(samples) || samples.length === 0) {
    throw new Error('samples must be a non-empty array');
  }
  if (!Array.isArray(toleranceValues) || toleranceValues.length === 0) {
    throw new Error('toleranceValues must be a non-empty array');
  }
  const toleranceSet = new Set();
  for (const tolerance of toleranceValues) {
    if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance < 0) {
      throw new Error('each tolerance must be a finite non-negative number');
    }
    if (toleranceSet.has(tolerance)) throw new Error(`duplicate tolerance candidate: ${tolerance}`);
    toleranceSet.add(tolerance);
  }

  const ids = new Set();
  for (let index = 0; index < samples.length; index += 1) {
    const id = validateSample(samples[index], index);
    if (ids.has(id)) throw new Error(`duplicate ground-truth sample id: ${id}`);
    ids.add(id);
  }

  const byTolerance = toleranceValues.map((tolerance) => {
    const counts = {
      truePositive: 0,
      falsePositive: 0,
      trueNegative: 0,
      falseNegative: 0,
    };
    const byPeriod = Object.fromEntries([...PERIODS].map((period) => [period, {
      truePositive: 0, falsePositive: 0, trueNegative: 0, falseNegative: 0,
    }]));

    for (const sample of samples) {
      const predictedEqual = Math.abs(sample.difference) <= tolerance * Math.abs(sample.close);
      const bucket = predictedEqual
        ? (sample.expectedEqual ? 'truePositive' : 'falsePositive')
        : (sample.expectedEqual ? 'falseNegative' : 'trueNegative');
      counts[bucket] += 1;
      byPeriod[sample.period][bucket] += 1;
    }

    const precisionDenominator = counts.truePositive + counts.falsePositive;
    const recallDenominator = counts.truePositive + counts.falseNegative;
    const falsePositiveDenominator = counts.falsePositive + counts.trueNegative;
    const falseNegativeDenominator = counts.falseNegative + counts.truePositive;
    return {
      tolerance,
      sampleCount: samples.length,
      invalidSamples: 0,
      ...counts,
      precision: precisionDenominator ? counts.truePositive / precisionDenominator : null,
      recall: recallDenominator ? counts.truePositive / recallDenominator : null,
      falsePositiveRate: falsePositiveDenominator ? counts.falsePositive / falsePositiveDenominator : null,
      falseNegativeRate: falseNegativeDenominator ? counts.falseNegative / falseNegativeDenominator : null,
      byPeriod,
    };
  });

  return {
    schemaVersion: 1,
    comparison: 'abs(difference) <= tolerance * abs(close)',
    differenceUnit: 'canonical-price-difference (DIF - DEA; histogram / 2)',
    labelSource: 'independently-adjudicated-input',
    inputCount: samples.length,
    validSampleCount: samples.length,
    invalidSamples: 0,
    results: byTolerance,
  };
}

async function main() {
  const [inputPath, toleranceArg] = process.argv.slice(2);
  if (!inputPath) {
    throw new Error('usage: node scripts/etf-screener/evaluate-tolerance-ground-truth.mjs <samples.json> [tolerance,...]');
  }
  const parsed = JSON.parse(await readFile(resolve(inputPath), 'utf8'));
  const samples = Array.isArray(parsed) ? parsed : parsed.samples;
  const tolerances = toleranceArg
    ? toleranceArg.split(',').map((value) => Number(value.trim()))
    : [1e-4, 5e-5, 2e-4];
  process.stdout.write(JSON.stringify(evaluateToleranceGroundTruth(samples, tolerances), null, 2) + '\n');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n');
    process.exitCode = 1;
  });
}
