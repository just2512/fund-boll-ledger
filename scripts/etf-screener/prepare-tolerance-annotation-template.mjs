import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PERIODS = new Set(['monthly', 'weekly', 'daily']);

function validDate(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

/**
 * Convert captured real-market observations into an explicitly unlabeled
 * annotation template. No equality labels are inferred by this tool.
 *
 * Input observations require: id, source, instrumentCode, observedAt,
 * period, close, and exactly one of canonical difference (DIF - DEA) or
 * raw histogram (which is divided by 2).
 */
export function prepareToleranceAnnotationTemplate(observations) {
  if (!Array.isArray(observations) || observations.length === 0) {
    throw new Error('observations must be a non-empty array');
  }
  const ids = new Set();
  const samples = observations.map((item, index) => {
    if (!item || typeof item !== 'object') throw new Error(`observation ${index} must be an object`);
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id) throw new Error(`observation ${index} requires a stable id`);
    if (ids.has(id)) throw new Error(`duplicate observation id: ${id}`);
    ids.add(id);
    if (typeof item.source !== 'string' || !item.source.trim()) throw new Error(`observation ${id} requires source provenance`);
    if (typeof item.instrumentCode !== 'string' || !/^\\d{6}$/.test(item.instrumentCode)) {
      throw new Error(`observation ${id} requires a six-digit instrumentCode`);
    }
    if (!validDate(item.observedAt)) throw new Error(`observation ${id} requires a valid observedAt timestamp`);
    if (!PERIODS.has(item.period)) throw new Error(`observation ${id} has an unsupported period`);
    if (typeof item.close !== 'number' || !Number.isFinite(item.close) || item.close <= 0) {
      throw new Error(`observation ${id} requires a positive finite close`);
    }

    const hasDifference = Object.hasOwn(item, 'difference');
    const hasHistogram = Object.hasOwn(item, 'histogram');
    if (hasDifference === hasHistogram) {
      throw new Error(`observation ${id} must provide exactly one of difference or histogram`);
    }
    const rawValue = hasDifference ? item.difference : item.histogram;
    if (typeof rawValue !== 'number' || !Number.isFinite(rawValue)) {
      throw new Error(`observation ${id} metric must be finite`);
    }

    return {
      id,
      source: item.source.trim(),
      period: item.period,
      close: item.close,
      difference: hasHistogram ? rawValue / 2 : rawValue,
      expectedEqual: null,
      evidence: {
        instrumentCode: item.instrumentCode,
        observedAt: item.observedAt,
        inputMetric: hasHistogram ? 'histogram-divided-by-2' : 'canonical-dif-minus-dea',
        inputValue: rawValue,
      },
    };
  });

  return {
    schemaVersion: 1,
    annotationStatus: 'requires-independent-review',
    differenceUnit: 'canonical-price-difference (DIF - DEA; histogram / 2)',
    labelInstruction: 'Set expectedEqual to true or false only after independent review; this tool never assigns labels.',
    samples,
  };
}

async function main() {
  const [inputPath, outputPath] = process.argv.slice(2);
  if (!inputPath || !outputPath) {
    throw new Error('usage: node scripts/etf-screener/prepare-tolerance-annotation-template.mjs <observations.json> <annotation-template.json>');
  }
  const parsed = JSON.parse(await readFile(resolve(inputPath), 'utf8'));
  const observations = Array.isArray(parsed) ? parsed : parsed.observations;
  const result = prepareToleranceAnnotationTemplate(observations);
  await writeFile(resolve(outputPath), JSON.stringify(result, null, 2) + '\n', 'utf8');
  process.stdout.write(`Prepared ${result.samples.length} unlabeled observations for independent review.\\n`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + '\\n');
    process.exitCode = 1;
  });
}
