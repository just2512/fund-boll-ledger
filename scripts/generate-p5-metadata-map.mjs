#!/usr/bin/env node
/**
 * Deterministically extract the P5 fields the scanner row actually needs from
 * the canonical evidence files, and emit a slim TypeScript map.
 *
 * Accepted values only:
 * - indexProvider / currency: non-null canonical values with source evidence.
 * - indexMethodologyVersion: version backed by methodology or methodologyFallback
 *   URL + SHA256 + page + excerpt.
 * - returnType: structured evidence only (returnTypeEvidence.explicitType equals
 *   the value, with a marker and excerpt). Legacy "official index full name: ..."
 *   strings are rejected, because a missing "全收益/净收益" marker does not prove
 *   a price-return index.
 * - fxHedged: only an explicit boolean; never inferred from fund names.
 * - strategyType / replicationMethod: non-null, no conflict, and a document with
 *   URL + SHA256 + page + verbatim excerpt that matches the value.
 *
 * Usage:
 *   node scripts/generate-p5-metadata-map.mjs [--check]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INDEX_SOURCE = 'docs/evidence/p5-index-provider/field-completion/coverage_completion.json';
const FUND_SOURCE = 'docs/evidence/p5-fund-documents/field-extraction/field_extraction.json';
const OUTPUT = 'src/etf-screener/p5-metadata-map.generated.ts';

const RETURN_TYPES = new Set(['price_return', 'total_return', 'net_total_return', 'unknown']);
const STRATEGY_TYPES = new Set(['passive', 'enhanced', 'leveraged', 'inverse', 'other', 'unknown']);
const REPLICATION_METHODS = new Set(['full', 'sampling', 'synthetic', 'other', 'unknown']);

function readJson(relativePath) {
  return JSON.parse(readFileSync(path.join(ROOT, relativePath), 'utf8'));
}

function normalizeVersion(value) {
  return String(value || '').replace(/版本号/g, '').replace(/\s+/g, '').toUpperCase();
}

function versionEvidenceValid(entry) {
  const version = entry.methodologyVersion;
  if (typeof version !== 'string' || !version.trim()) return false;
  const candidates = [entry.methodology, entry.methodologyFallback];
  return candidates.some((candidate) => {
    if (!candidate || typeof candidate !== 'object' || candidate.error) return false;
    if (!candidate.url || !candidate.sha256 || !candidate.page || !candidate.excerpt) return false;
    if (typeof candidate.version !== 'string' || !candidate.version.trim()) return false;
    return normalizeVersion(candidate.version) === normalizeVersion(version);
  });
}

function explicitReturnTypeValid(entry) {
  const value = entry.returnType;
  const evidence = entry.returnTypeEvidence;
  if (!RETURN_TYPES.has(value)) return false;
  if (!evidence || typeof evidence !== 'object') return false;
  if (evidence.explicitType !== value) return false;
  return Boolean(evidence.marker && evidence.excerpt && evidence.sourceUrl);
}

const FUND_FIELDS = [
  { field: 'strategyType', conflict: 'strategyConflict', evidence: 'strategyEvidence', allowed: STRATEGY_TYPES },
  { field: 'replicationMethod', conflict: 'replicationConflict', evidence: 'replicationEvidence', allowed: REPLICATION_METHODS },
];

function fundFieldEvidence(entry, { field, conflict, evidence, allowed }) {
  const value = entry[field];
  if (!allowed.has(value)) return null;
  if (entry[conflict]) return null;
  const documents = Array.isArray(entry.documents) ? entry.documents : [];
  for (const document of documents) {
    if (!document || document.error || !document.url || !document.sha256) continue;
    if (document[field] !== value) continue;
    const proof = document[evidence];
    if (!proof || proof.value !== value) continue;
    if (!proof.page || !proof.match || !proof.excerpt) continue;
    return value;
  }
  return null;
}

function buildIndexMap(canonical) {
  const map = {};
  const codes = canonical.codes || {};
  for (const code of Object.keys(codes).sort()) {
    const entry = codes[code];
    const metadata = {};
    if (typeof entry.indexProvider === 'string' && entry.indexProvider) {
      metadata.indexProvider = entry.indexProvider;
    }
    if (typeof entry.currency === 'string' && entry.currency && entry.currencyEvidence) {
      metadata.currency = entry.currency;
    }
    if (versionEvidenceValid(entry)) {
      metadata.indexMethodologyVersion = entry.methodologyVersion;
    }
    if (explicitReturnTypeValid(entry)) {
      metadata.returnType = entry.returnType;
    }
    if (typeof entry.fxHedged === 'boolean') {
      metadata.fxHedged = entry.fxHedged;
    }
    if (Object.keys(metadata).length > 0) map[code] = metadata;
  }
  return map;
}

function buildFundMap(extraction) {
  const map = {};
  const codes = extraction.codes || {};
  for (const code of Object.keys(codes).sort()) {
    const entry = codes[code];
    const metadata = {};
    for (const config of FUND_FIELDS) {
      const value = fundFieldEvidence(entry, config);
      if (value) metadata[config.field] = value;
    }
    if (Object.keys(metadata).length > 0) map[code] = metadata;
  }
  return map;
}

function render(indexMap, fundMap) {
  const lines = [
    '// @generated by scripts/generate-p5-metadata-map.mjs — do not edit by hand.',
    `// Index source: ${INDEX_SOURCE}`,
    `// Fund source: ${FUND_SOURCE}`,
    "import type { EtfBenchmarkMetadata } from './types';",
    '',
    "export type P5IndexMetadata = Pick<",
    "  EtfBenchmarkMetadata,",
    "  'indexProvider' | 'indexMethodologyVersion' | 'returnType' | 'currency' | 'fxHedged'",
    '>;',
    "export type P5FundMetadata = Pick<EtfBenchmarkMetadata, 'strategyType' | 'replicationMethod'>;",
    '',
    'export const P5_INDEX_METADATA: Readonly<Record<string, P5IndexMetadata>> =',
    JSON.stringify(indexMap, null, 2) + ';',
    '',
    'export const P5_FUND_METADATA: Readonly<Record<string, P5FundMetadata>> =',
    JSON.stringify(fundMap, null, 2) + ';',
    '',
  ];
  return lines.join('\n');
}

function main() {
  const check = process.argv.includes('--check');
  const canonical = readJson(INDEX_SOURCE);
  const extraction = readJson(FUND_SOURCE);
  if (canonical.summary?.denominator_unique_index_codes !== 498) {
    throw new Error('canonical denominator changed; refuse to generate');
  }
  if (extraction.denominator !== 1719) {
    throw new Error('fund extraction denominator changed; refuse to generate');
  }
  const indexMap = buildIndexMap(canonical);
  const fundMap = buildFundMap(extraction);
  const expected = render(indexMap, fundMap);
  const target = path.join(ROOT, OUTPUT);
  const stats = {
    indexCodes: Object.keys(indexMap).length,
    fundCodes: Object.keys(fundMap).length,
    returnTypes: Object.values(indexMap).filter((item) => item.returnType).length,
    fxHedged: Object.values(indexMap).filter((item) => typeof item.fxHedged === 'boolean').length,
  };
  if (check) {
    // Checkout on Windows may convert LF to CRLF; compare normalized text.
    const actual = readFileSync(target, 'utf8').replace(/\r\n?/g, '\n');
    if (actual !== expected) {
      console.error(`REJECT: ${OUTPUT} is stale; run without --check`, JSON.stringify(stats));
      process.exit(1);
    }
    console.log('PASS', OUTPUT, JSON.stringify(stats));
    return;
  }
  writeFileSync(target, expected, 'utf8');
  console.log('WROTE', OUTPUT, JSON.stringify(stats));
}

main();
