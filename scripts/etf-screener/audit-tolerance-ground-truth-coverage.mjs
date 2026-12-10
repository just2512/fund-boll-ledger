import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PERIODS = ['monthly', 'weekly', 'daily'];

function summarize(samples) {
  const groups = new Map();
  for (const sample of samples) {
    if (!sample || typeof sample !== 'object'
      || typeof sample.id !== 'string' || !sample.id.trim()
      || typeof sample.source !== 'string' || !sample.source.trim()
      || !PERIODS.includes(sample.period)
      || typeof sample.close !== 'number' || !Number.isFinite(sample.close) || sample.close <= 0
      || typeof sample.difference !== 'number' || !Number.isFinite(sample.difference)
      || !(sample.expectedEqual === true || sample.expectedEqual === false || sample.expectedEqual === null)) {
      throw new Error('every sample must contain id, source, period, positive close, canonical difference, and boolean/null expectedEqual');
    }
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

/** Audit annotation coverage only; does not score or select a tolerance. */
export function auditToleranceGroundTruthCoverage(samples) {
  if (!Array.isArray(samples) || samples.length === 0) {
    throw new Error('samples must be a non-empty array');
  }
  const ids = new Set();
  for (const sample of samples) {
    const id = typeof sample?.id === 'string' ? sample.id.trim() : '';
    if (!id) throw new Error('every sample requires a stable id');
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
    groups,
  };
}

async function main() {
  const [inputPath] = process.argv.slice(2);
  if (!inputPath) throw new Error('usage: node scripts/etf-screener/audit-tolerance-ground-truth-coverage.mjs <samples.json>');
  const parsed = JSON.parse(await readFile(resolve(inputPath), 'utf8'));
  const samples = Array.isArray(parsed) ? parsed : parsed.samples;
  process.stdout.write(JSON.stringify(auditToleranceGroundTruthCoverage(samples), null, 2) + '\\n');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + '\\n');
    process.exitCode = 1;
  });
}
