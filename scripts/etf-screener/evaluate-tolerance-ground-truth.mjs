import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PERIODS = new Set(['monthly', 'weekly', 'daily']);

function isValidSample(sample) {
  return sample !== null
    && typeof sample === 'object'
    && typeof sample.id === 'string' && sample.id.trim().length > 0
    && typeof sample.source === 'string' && sample.source.trim().length > 0
    && PERIODS.has(sample.period)
    && typeof sample.close === 'number' && Number.isFinite(sample.close) && sample.close > 0
    && typeof sample.difference === 'number' && Number.isFinite(sample.difference)
    && typeof sample.expectedEqual === 'boolean';
}

/**
 * Evaluate a manually adjudicated real-market sample set against candidate
 * relative-to-close tolerances. difference must already be normalized to
 * DIF - DEA price-difference units (raw histogram must be divided by 2).
 *
 * The expectedEqual labels must be independently reviewed; this function
 * deliberately does not manufacture labels or fetch market data.
 */
export function evaluateToleranceGroundTruth(samples, toleranceValues = [1e-4]) {
  if (!Array.isArray(samples) || samples.length === 0) {
    throw new Error('samples must be a non-empty array');
  }
  if (!Array.isArray(toleranceValues) || toleranceValues.length === 0) {
    throw new Error('toleranceValues must be a non-empty array');
  }
  for (const tolerance of toleranceValues) {
    if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance < 0) {
      throw new Error('each tolerance must be a finite non-negative number');
    }
  }

  const valid = samples.filter(isValidSample);
  const ids = new Set();
  for (const sample of valid) {
    const id = sample.id.trim();
    if (ids.has(id)) {
      throw new Error(`duplicate ground-truth sample id: ${id}`);
    }
    ids.add(id);
  }

  const invalidSamples = samples.length - valid.length;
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

    for (const sample of valid) {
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
      sampleCount: valid.length,
      invalidSamples,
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
    validSampleCount: valid.length,
    invalidSamples,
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
  process.stdout.write(JSON.stringify(evaluateToleranceGroundTruth(samples, tolerances), null, 2) + '\\n');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + '\\n');
    process.exitCode = 1;
  });
}
