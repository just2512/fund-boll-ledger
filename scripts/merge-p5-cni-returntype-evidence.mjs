#!/usr/bin/env node
/**
 * Deterministically merge the 67 official CNI master-list 价格收益=价格指数
 * candidates from the PR #293 audit into P5 canonical evidence. No name
 * inference and no network access.
 *
 * Run: node scripts/merge-p5-cni-returntype-evidence.mjs [--check]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CANONICAL = 'docs/evidence/p5-index-provider/field-completion/coverage_completion.json';
const AUDIT = 'docs/evidence/p5-index-provider/returntype-official-name-audit-20261218b/audit.json';
const XLS = 'docs/evidence/p5-index-provider/raw/cnindex_index_master_list_20261204.xls';
const SOURCE_URL = 'https://www.cnindex.com.cn/';
const SOURCE_COLLECTION = 'CNI official website bulk download: index master list xls';
const EXPECTED_SHA256 = '5c967ee147a0e4e95e1d938f5d0e416c4ebb2f79d9b2b1e1267b1398256001bc';
const EXCLUDED_CODES = new Set(['399102', '921128', '921130']);
const RETURN_TYPE_RULE = 'official per-index structured return-type field or explicit official full-name marker; no suffix or absence inference; CNI master-list 价格收益=价格指数 accepted with source URL, raw SHA256, official code, full name, field and value';
const EXPECTED_RESOLVED = 127;

function readJson(file) { return JSON.parse(readFileSync(path.join(ROOT, file), 'utf8')); }
function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

/**
 * Pure deterministic merge used by the CLI and tests.
 * @param {object} canonical
 * @param {object} audit
 * @param {Buffer} xlsBytes
 */
export function mergeCniReturntypeEvidence(canonical, audit, xlsBytes) {
  const actualSha = sha256(xlsBytes);
  if (actualSha !== EXPECTED_SHA256) throw new Error('CNI official XLS SHA256 mismatch: ' + actualSha);
  if (audit.officialArtifacts?.cni_master?.sha256 !== EXPECTED_SHA256 ||
      audit.officialArtifacts?.cni_master?.bytes !== xlsBytes.length) {
    throw new Error('Audit CNI official artifact metadata mismatch');
  }
  if (!canonical.codes || Object.keys(canonical.codes).length !== 498 ||
      canonical.summary?.denominator_unique_index_codes !== 498) {
    throw new Error('Canonical denominator changed; refuse to merge');
  }
  if (!Array.isArray(audit.candidates) || audit.candidates.length !== 68 ||
      audit.summary?.candidatePriceReturn !== 67 ||
      audit.summary?.candidateTotalReturn !== 1 ||
      audit.summary?.missingReturnType !== 438) {
    throw new Error('PR #293 audit candidate count/invariants changed');
  }
  const priceCandidates = audit.candidates.filter((candidate) => candidate.returnType === 'price_return');
  if (priceCandidates.length !== 67) throw new Error('Expected exactly 67 price_return candidates');
  if (audit.candidates.some((candidate) => candidate.returnType === 'total_return' && candidate.indexCode !== '399102')) {
    throw new Error('Unexpected total_return candidate');
  }
  if (priceCandidates.some((candidate) => EXCLUDED_CODES.has(candidate.indexCode))) {
    throw new Error('Excluded candidate code present in price_return set');
  }
  const priceCodes = new Set();
  for (const candidate of priceCandidates) {
    if (!candidate.indexCode || priceCodes.has(candidate.indexCode)) {
      throw new Error('Duplicate or empty candidate code: ' + candidate.indexCode);
    }
    priceCodes.add(candidate.indexCode);
    if (candidate.indexProvider !== 'CNI' || candidate.returnType !== 'price_return') {
      throw new Error('Candidate provider/type mismatch: ' + candidate.indexCode);
    }
    const ev = candidate.evidence || {};
    if (ev.field !== '价格收益' || ev.fieldValue !== '价格指数' ||
        ev.sourceSha256 !== EXPECTED_SHA256 || ev.sourceArtifact !== XLS ||
        ev.officialCode !== candidate.indexCode || !ev.officialFullName || !ev.officialEnglishName) {
      throw new Error('Candidate official field evidence mismatch: ' + candidate.indexCode);
    }
  }
  const auditStatusPriceCodes = new Set(
    (audit.codes || [])
      .filter((row) => row.status === 'CANDIDATE_PRICE_RETURN')
      .map((row) => row.indexCode)
  );
  if (auditStatusPriceCodes.size !== 67 ||
      [...auditStatusPriceCodes].some((code) => !priceCodes.has(code))) {
    throw new Error('Audit per-code candidate status set does not match 67 candidates');
  }

  const next = structuredClone(canonical);
  const beforeKeys = Object.keys(next.codes).sort();
  let newlyMerged = 0;
  for (const candidate of priceCandidates) {
    const code = candidate.indexCode;
    const current = next.codes[code];
    const ev = candidate.evidence;
    if (!current) throw new Error('Candidate code outside canonical: ' + code);
    if (current.indexProvider !== 'CNI' || current.indexFullName !== ev.officialFullName) {
      throw new Error('Exact code/provider/full-name mismatch: ' + code);
    }
    if (current.returnType !== null) {
      if (current.returnType !== 'price_return' ||
          current.returnTypeEvidence?.sourceSha256 !== EXPECTED_SHA256 ||
          current.returnTypeEvidence?.officialCode !== code ||
          current.returnTypeEvidence?.fieldValue !== '价格指数') {
        throw new Error('Refuse to overwrite existing returnType: ' + code);
      }
      continue;
    }
    const excerpt = `indexCode=${code}; officialFullName=${ev.officialFullName}; officialEnglishName=${ev.officialEnglishName}; 价格收益=价格指数`;
    next.codes[code] = {
      ...current,
      returnType: 'price_return',
      returnTypeEvidence: {
        sourceUrl: ev.sourceUrl || SOURCE_URL,
        sourceCollection: ev.sourceCollection || SOURCE_COLLECTION,
        sourceArtifact: ev.sourceArtifact,
        sourceSha256: EXPECTED_SHA256,
        explicitType: 'price_return',
        marker: '价格收益 == 价格指数',
        officialCode: code,
        officialFullName: ev.officialFullName,
        officialEnglishName: ev.officialEnglishName,
        field: '价格收益',
        fieldValue: '价格指数',
        excerpt,
        reviewedAt: '2026-12-18',
        sourceReviewPath: AUDIT,
        evidenceRef: `returntype-official-name-audit-20261218b#${code}`
      }
    };
    newlyMerged += 1;
  }

  const afterKeys = Object.keys(next.codes).sort();
  if (JSON.stringify(afterKeys) !== JSON.stringify(beforeKeys)) {
    throw new Error('Canonical code set changed during merge');
  }
  for (const code of Object.keys(next.codes)) {
    if (priceCodes.has(code)) continue;
    if (JSON.stringify(next.codes[code]) !== JSON.stringify(canonical.codes[code])) {
      throw new Error('Non-candidate canonical record changed: ' + code);
    }
  }
  for (const code of EXCLUDED_CODES) {
    if (next.codes[code]?.returnType !== null) {
      throw new Error('Excluded code must remain MISSING: ' + code);
    }
  }
  next.rules = { ...next.rules, returnType: RETURN_TYPE_RULE };
  const resolved = Object.values(next.codes).filter((entry) => entry.returnType !== null).length;
  const priceReturn = Object.values(next.codes).filter((entry) => entry.returnType === 'price_return').length;
  const totalReturn = Object.values(next.codes).filter((entry) => entry.returnType === 'total_return').length;
  const netTotalReturn = Object.values(next.codes).filter((entry) => entry.returnType === 'net_total_return').length;
  if (resolved !== EXPECTED_RESOLVED || priceReturn !== 126 || totalReturn !== 1 || netTotalReturn !== 0) {
    throw new Error('Unexpected returnType totals after merge: ' + JSON.stringify({ resolved, priceReturn, totalReturn, netTotalReturn }));
  }
  next.summary = { ...next.summary, returnType: resolved };
  return { next, candidateCount: 67, newlyMerged, resolved, priceReturn, totalReturn, missing: 498 - resolved };
}

function main() {
  const check = process.argv.includes('--check');
  const canonical = readJson(CANONICAL);
  const audit = readJson(AUDIT);
  const xlsBytes = readFileSync(path.join(ROOT, XLS));
  const result = mergeCniReturntypeEvidence(canonical, audit, xlsBytes);
  const expected = JSON.stringify(result.next, null, 2) + '\n';
  const target = path.join(ROOT, CANONICAL);
  if (check) {
    const actual = readFileSync(target, 'utf8').replace(/\r\n?/g, '\n');
    if (actual !== expected) {
      console.error('REJECT: canonical CNI returnType evidence is stale', JSON.stringify(result));
      process.exit(1);
    }
    console.log('PASS', JSON.stringify({ candidates: result.candidateCount, newlyMerged: result.newlyMerged, resolved: result.resolved, priceReturn: result.priceReturn, totalReturn: result.totalReturn, missing: result.missing, denominator: 498 }));
    return;
  }
  writeFileSync(target, expected, 'utf8');
  console.log('WROTE', JSON.stringify({ candidates: result.candidateCount, newlyMerged: result.newlyMerged, resolved: result.resolved, priceReturn: result.priceReturn, totalReturn: result.totalReturn, missing: result.missing, denominator: 498 }));
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main();
}
