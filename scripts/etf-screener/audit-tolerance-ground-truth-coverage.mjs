import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PERIODS = ['monthly', 'weekly', 'daily'];
const INPUT_METRICS = new Set(['canonical-dif-minus-dea', 'histogram-divided-by-2']);

function summarize(samples) {
  const groups = new Map();
  for (const sample of samples) {
    const key = `${sample.period}::${sample.source.trim()}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(sample);
  }

  return [...groups.entries()].map(([key, rows]) => {
    const [period, source] = key.split('::');
    const closes = rows.map(row => row.close);
    const distances = rows.map(row => Math.abs(row.difference) / Math.abs(row.close));
    const labeled = rows.filter(row => typeof row.expectedEqual === 'boolean');
    return {
      period,
      source,
      total: rows.length,
      labeled: labeled.length,
      unlabeled: rows.length - labeled.length,
      independentlyEqual: labeled.filter(row => row.expectedEqual).length,
      independentlyNotEqual: labeled.filter(row => !row.expectedEqual).length,
      closeMin: Math.min(...closes),
      closeMax: Math.max(...closes),
      relativeDistanceMin: Math.min(...distances),
      relativeDistanceMax: Math.max(...distances),
    };
  }).sort((a, b) => a.period.localeCompare(b.period) || a.source.localeCompare(b.source));
}

function validateSample(sample, index) {
  if (!sample || typeof sample !== 'object' || Array.isArray(sample)) {
    throw new Error(`sample ${index} must be an object`);
  }
  const id = typeof sample.id === 'string' ? sample.id.trim() : '';
  if (!id || id !== sample.id) throw new Error(`sample ${index} requires a trimmed stable id`);
  if (typeof sample.source !== 'string' || !sample.source.trim()) throw new Error(`sample ${id} requires source provenance`);
  if (!PERIODS.includes(sample.period)) throw new Error(`sample ${id} has an unsupported period`);
  if (typeof sample.close !== 'number' || !Number.isFinite(sample.close) || sample.close <= 0) {
    throw new Error(`sample ${id} requires a positive finite close`);
  }
  if (typeof sample.difference !== 'number' || !Number.isFinite(sample.difference)) {
    throw new Error(`sample ${id} requires a finite canonical difference`);
  }
  if (!(sample.expectedEqual === true || sample.expectedEqual === false || sample.expectedEqual === null)) {
    throw new Error(`sample ${id} expectedEqual must be boolean or null`);
  }

  const evidence = sample.evidence;
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
    throw new Error(`sample ${id} requires raw evidence metadata`);
  }
  if (typeof evidence.instrumentCode !== 'string' || !/^\\d{6}$/.test(evidence.instrumentCode)) {
    throw new Error(`sample ${id} requires a six-digit evidence.instrumentCode`);
  }
  if (typeof evidence.observedAt !== 'string' || !Number.isFinite(Date.parse(evidence.observedAt))) {
    throw new Error(`sample ${id} requires a valid evidence.observedAt date`);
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
}

/** Audit annotation coverage only; verifies evidence but does not score or select a tolerance. */
export function auditToleranceGroundTruthCoverage(samples) {
  if (!Array.isArray(samples) || samples.length === 0) {
    throw new Error('samples must be a non-empty array');
  }
  const ids = new Set();
  for (let index = 0; index < samples.length; index += 1) {
    validateSample(samples[index], index);
    const id = samples[index].id;
    if (ids.has(id)) throw new Error(`duplicate sample id: ${id}`);
    ids.add(id);
  }
  const groups = summarize(samples);
  return {
    schemaVersion: 1,
    purpose: 'coverage-audit-only',
    toleranceSelection: 'not-performed',
    sampleCount: samples.length,
    labeledCount: samples.filter(sample => typeof sample.expectedEqual === 'boolean').length,
    unlabeledCount: samples.filter(sample => sample.expectedEqual === null).length,
    evidenceVerifiedCount: samples.length,
    groups,
  };
}

async function main() {
  const [inputPath] = process.argv.slice(2);
  if (!inputPath) throw new Error('usage: node scripts/etf-screener/audit-tolerance-ground-truth-coverage.mjs <samples.json>');
  const parsed = JSON.parse(await readFile(resolve(inputPath), 'utf8'));
  const samples = Array.isArray(parsed) ? parsed : parsed.samples;
  process.stdout.write(JSON.stringify(auditToleranceGroundTruthCoverage(samples), null, 2) + '\n');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n');
    process.exitCode = 1;
  });
}
