#!/usr/bin/env node
/**
 * Deterministically merge the archived SSE ZSLB per-code price-index flags
 * into P5 canonical evidence. No name inference and no network access.
 *
 * Run: node scripts/merge-p5-sse-returntype-evidence.mjs [--check]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CANONICAL = 'docs/evidence/p5-index-provider/field-completion/coverage_completion.json';
const AUDIT = 'docs/evidence/p5-index-provider/returntype-gap-audit-20261218/audit.json';
const RAW = 'docs/evidence/p5-index-provider/returntype-gap-audit-20261218/raw/sse_zslb_full_20261218.json';
const SOURCE_URL = 'https://query.sse.com.cn/commonSoaQuery.do?sqlId=DB_SZZSLB_ZSLB&isPagination=false';
const EXPECTED_SHA256 = '6d9ff9d99770aa551ae886308e96c29b9f58d8bb203f8ca2c3cf97a670ec56b6';

function readJson(file) { return JSON.parse(readFileSync(path.join(ROOT, file), 'utf8')); }
function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

function build(canonical, audit, raw) {
  const rawBytes = readFileSync(path.join(ROOT, RAW));
  const actualSha = sha256(rawBytes);
  if (actualSha !== EXPECTED_SHA256 || actualSha !== audit.source.sha256) {
    throw new Error('SSE raw source SHA256 mismatch: ' + actualSha);
  }
  if (rawBytes.length !== audit.source.bytes) throw new Error('SSE raw source byte length mismatch');
  const rows = raw.result;
  if (!Array.isArray(rows) || rows.length !== 560 || raw.pageHelp?.total !== 560) {
    throw new Error('Unexpected SSE ZSLB row count');
  }
  if (Object.keys(canonical.codes || {}).length !== 498 ||
      canonical.summary?.denominator_unique_index_codes !== 498) {
    throw new Error('Canonical denominator changed; refuse to merge');
  }
  const byCode = new Map();
  for (const row of rows) {
    if (!row.indexCode) continue;
    if (byCode.has(row.indexCode)) throw new Error('Duplicate SSE indexCode: ' + row.indexCode);
    byCode.set(row.indexCode, row);
  }
  const candidateRows = audit.candidates?.perCode;
  if (!Array.isArray(candidateRows) || candidateRows.length !== 54 ||
      audit.canonicalOverlap?.exactFullNameMatches !== 54 ||
      audit.canonicalOverlap?.isPriceIndex1 !== 54) {
    throw new Error('Audit candidate count/invariants changed');
  }

  const next = structuredClone(canonical);
  let merged = 0;
  for (const candidate of candidateRows) {
    const code = candidate.code;
    const current = next.codes[code];
    const row = byCode.get(code);
    if (!current || !row) throw new Error('Missing canonical/raw code: ' + code);
    if (current.indexFullName !== candidate.canonicalIndexFullName ||
        current.indexProvider !== candidate.indexProvider ||
        row.indexFullName !== current.indexFullName) {
      throw new Error('Exact code/name/provider mismatch: ' + code);
    }
    if (row.isPriceIndex !== 1 || candidate.rawFields?.isPriceIndex !== 1 ||
        candidate.rawFields?.indexCode !== code) {
      throw new Error('Official isPriceIndex flag mismatch: ' + code);
    }
    if (current.returnType !== null) {
      if (current.returnType !== 'price_return' ||
          current.returnTypeEvidence?.sourceSha256 !== EXPECTED_SHA256) {
        throw new Error('Refuse to overwrite existing returnType: ' + code);
      }
      continue;
    }
    const excerpt = candidate.excerpt;
    if (!excerpt || !excerpt.includes('isPriceIndex=1')) throw new Error('Missing explicit flag excerpt: ' + code);
    next.codes[code] = {
      ...current,
      returnType: 'price_return',
      returnTypeEvidence: {
        sourceUrl: SOURCE_URL,
        explicitType: 'price_return',
        marker: 'isPriceIndex == 1',
        excerpt,
        reviewedAt: '2026-12-18',
        sourceReviewPath: AUDIT,
        sourceSha256: EXPECTED_SHA256,
        evidenceRef: candidate.evidenceRef
      }
    };
    merged++;
  }

  // The 498-code denominator must not be mapped as total/net variant codes.
  const variantCodes = new Set();
  for (const row of rows) {
    if (row.tIndexCode) variantCodes.add(row.tIndexCode.toUpperCase());
    if (row.nIndexCode) variantCodes.add(row.nIndexCode.toUpperCase());
  }
  for (const code of Object.keys(next.codes)) {
    if (variantCodes.has(code.toUpperCase())) {
      const value = next.codes[code].returnType;
      if (value === 'total_return' || value === 'net_total_return') continue;
      // Base index codes may themselves be price_return; only variant-code equality is forbidden
      // when the same code is not an SSE base index row.
      if (!byCode.has(code)) throw new Error('Canonical code collides with variant code: ' + code);
    }
  }
  const resolved = Object.values(next.codes).filter(x => x.returnType !== null).length;
  if (resolved !== 60) throw new Error('Expected 60 explicit returnType values after merge, got ' + resolved);
  next.summary = { ...next.summary, returnType: resolved };
  return { next, merged, resolved };
}

function main() {
  const check = process.argv.includes('--check');
  const canonical = readJson(CANONICAL);
  const audit = readJson(AUDIT);
  const raw = readJson(RAW);
  const { next, merged, resolved } = build(canonical, audit, raw);
  const expected = JSON.stringify(next, null, 2) + '\n';
  const target = path.join(ROOT, CANONICAL);
  if (check) {
    const actual = readFileSync(target, 'utf8').replace(/\r\n?/g, '\n');
    if (actual !== expected) {
      console.error('REJECT: canonical SSE returnType evidence is stale', JSON.stringify({ merged, resolved }));
      process.exit(1);
    }
    console.log('PASS', JSON.stringify({ merged, resolved, denominator: 498 }));
    return;
  }
  writeFileSync(target, expected, 'utf8');
  console.log('WROTE', JSON.stringify({ merged, resolved, denominator: 498 }));
}
main();
