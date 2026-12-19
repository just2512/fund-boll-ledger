#!/usr/bin/env node
/**
 * Deterministically merge the 3 CSI provider candidates from PR #295 into P5
 * canonical evidence. No code-prefix/name inference and no network access.
 *
 * Run: node scripts/merge-p5-csi-provider-evidence.mjs [--check]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CANONICAL = 'docs/evidence/p5-index-provider/field-completion/coverage_completion.json';
const AUDIT = 'docs/evidence/p5-index-provider/unresolved-provider-66-audit-20261218/audit.json';
const RAW_PREFIX = 'docs/evidence/p5-index-provider/unresolved-provider-66-audit-20261218/raw/csi_basic_info_';
const ALLOWED = ['930915', '930975', '931455'];
const EXPECTED_RESOLVED = 452;
const EXPECTED_UNRESOLVED = 46;
const EXPECTED_CANDIDATES = 3;
const PROVIDER_RULE = 'official publisher catalogue, per-index API, or official page exact code match with official name; no code prefix/suffix/name similarity/fund issuer inference; CSI 3 candidates require exact official indexCode plus raw response SHA256 and official full name';

function readJson(file) { return JSON.parse(readFileSync(path.join(ROOT, file), 'utf8')); }
function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

/**
 * @param {object} canonical
 * @param {object} audit
 * @param {Record<string, Buffer>} rawByCode
 */
export function mergeCsiProviderEvidence(canonical, audit, rawByCode) {
  if (!canonical.codes || Object.keys(canonical.codes).length !== 498 ||
      canonical.summary?.denominator_unique_index_codes !== 498) {
    throw new Error('Canonical denominator changed; refuse to merge');
  }
  if (!Array.isArray(audit.candidates) || audit.candidates.length !== 3 ||
      audit.summary?.candidateProviderCSI !== 3 ||
      audit.summary?.totalMissingProvider !== 66) {
    throw new Error('PR #295 audit candidate count/invariants changed');
  }
  const candidates = audit.candidates.filter((c) => c.candidateProvider === 'CSI' && c.status === 'CANDIDATE_PROVIDER_CSI');
  if (candidates.length !== EXPECTED_CANDIDATES) throw new Error('Expected exactly 3 CSI provider candidates');
  const codes = new Set();
  for (const candidate of candidates) {
    const code = String(candidate.indexCode || '');
    if (!ALLOWED.includes(code)) throw new Error('Unexpected candidate code: ' + code);
    if (codes.has(code)) throw new Error('Duplicate candidate code: ' + code);
    codes.add(code);
    if (candidate.canonicalIndexProvider !== null) throw new Error('Candidate was not unresolved in audit: ' + code);
    const check = candidate.officialChecks?.csiBasicInfo;
    if (!check || check.http !== 200 || check.officialCode !== code || !check.officialFullNameGen || !check.officialFullNameEn || !check.sha256) {
      throw new Error('Official CSI API evidence incomplete: ' + code);
    }
    if (!rawByCode[code]) throw new Error('Missing official raw response: ' + code);
    const bytes = rawByCode[code];
    const actualSha = sha256(bytes);
    if (actualSha !== check.sha256 || bytes.length !== check.bytes) {
      throw new Error('Official raw response SHA256/bytes mismatch: ' + code);
    }
    let payload;
    try { payload = JSON.parse(bytes.toString('utf8')); } catch { throw new Error('Official raw response is not JSON: ' + code); }
    const data = payload?.data;
    if (payload?.success !== true || String(payload?.code) !== '200' ||
        String(data?.indexCode) !== code ||
        data?.indexFullNameCn !== check.officialFullNameGen ||
        data?.indexFullNameEn !== check.officialFullNameEn) {
      throw new Error('Official raw response code/name mismatch: ' + code);
    }
    if (rawByCode[`${code}:audit`]) {
      const auditSha = sha256(rawByCode[`${code}:audit`]);
      if (auditSha !== actualSha) throw new Error('Audit copy raw SHA mismatch: ' + code);
    }
  }
  for (const code of ALLOWED) {
    if (!codes.has(code)) throw new Error('Required candidate missing: ' + code);
  }

  const next = structuredClone(canonical);
  const beforeKeys = Object.keys(next.codes).sort();
  let newlyMerged = 0;
  for (const candidate of candidates) {
    const code = candidate.indexCode;
    const check = candidate.officialChecks.csiBasicInfo;
    const data = JSON.parse(rawByCode[code].toString('utf8')).data;
    const current = next.codes[code];
    if (!current) throw new Error('Candidate code outside canonical: ' + code);
    const rawPath = `${RAW_PREFIX}${code}.json`;
    if (current.indexProvider !== null) {
      if (current.indexProvider !== 'CSI' || current.indexFullName !== data.indexFullNameCn ||
          current.providerEvidence?.sourceSha256 !== check.sha256) {
        throw new Error('Refuse to overwrite existing provider: ' + code);
      }
      continue;
    }
    if (current.indexFullName !== null) {
      throw new Error('Refuse to overwrite non-null canonical indexFullName: ' + code);
    }
    next.codes[code] = {
      ...current,
      indexProvider: 'CSI',
      indexFullName: data.indexFullNameCn,
      providerEvidence: {
        provider: 'CSI',
        role: 'Official index compiler / publisher',
        providerEvidenceUrl: check.url,
        identityEvidenceUrl: check.url,
        publisherCode: code,
        codeMapping: 'official CSI index-basic-info API returns exact indexCode matching canonical code; official Chinese/English full names come from the same response',
        providerExcerpt: `code=200; msg=Success; indexCode=${code}; success=true`,
        identityExcerpt: `indexCode=${code}; indexFullNameCn=${data.indexFullNameCn}; indexFullNameEn=${data.indexFullNameEn}`,
        officialPublisherProbeStatus: 200,
        sourceRawPath: rawPath,
        sourceSha256: check.sha256,
        reviewedAt: '2026-12-18',
        sourceReviewPath: AUDIT
      }
    };
    newlyMerged += 1;
  }

  // Only the 3 candidate records may change; existing fields other than
  // indexProvider / indexFullName / providerEvidence must remain untouched.
  const afterKeys = Object.keys(next.codes).sort();
  if (JSON.stringify(afterKeys) !== JSON.stringify(beforeKeys)) throw new Error('Canonical code set changed during merge');
  for (const code of Object.keys(next.codes)) {
    if (codes.has(code)) {
      const before = canonical.codes[code];
      const after = next.codes[code];
      for (const key of Object.keys(before)) {
        if (['indexProvider', 'indexFullName', 'providerEvidence'].includes(key)) continue;
        if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
          throw new Error('Candidate field pollution: ' + code + '.' + key);
        }
      }
      const expectedChina = JSON.parse(rawByCode[code].toString('utf8')).data.indexFullNameCn;
      if (after.indexProvider !== 'CSI' || after.indexFullName !== expectedChina ||
          after.providerEvidence?.sourceSha256 !== sha256(rawByCode[code])) {
        throw new Error('Candidate merge result invalid: ' + code);
      }
    } else if (JSON.stringify(next.codes[code]) !== JSON.stringify(canonical.codes[code])) {
      throw new Error('Non-candidate canonical record changed: ' + code);
    }
  }
  for (const code of ALLOWED) {
    if (next.codes[code].returnType !== canonical.codes[code].returnType ||
        next.codes[code].currency !== canonical.codes[code].currency ||
        next.codes[code].methodologyVersion !== canonical.codes[code].methodologyVersion ||
        next.codes[code].fxHedged !== canonical.codes[code].fxHedged) {
      throw new Error('Forbidden field changed for candidate: ' + code);
    }
  }
  const resolved = Object.values(next.codes).filter((x) => x.indexProvider !== null).length;
  const unresolved = Object.values(next.codes).filter((x) => x.indexProvider === null).length;
  if (resolved !== EXPECTED_RESOLVED || unresolved !== EXPECTED_UNRESOLVED) {
    throw new Error('Unexpected provider totals: ' + JSON.stringify({ resolved, unresolved }));
  }
  next.rules = { ...next.rules, provider: PROVIDER_RULE };
  next.summary = { ...next.summary, provider_resolved: resolved, provider_unresolved: unresolved };
  return { next, candidateCount: 3, newlyMerged, resolved, unresolved };
}

function loadRaw() {
  const raw = {};
  for (const code of ALLOWED) raw[code] = readFileSync(path.join(ROOT, `${RAW_PREFIX}${code}.json`));
  return raw;
}

function main() {
  const check = process.argv.includes('--check');
  const canonical = readJson(CANONICAL);
  const audit = readJson(AUDIT);
  const raw = loadRaw();
  const result = mergeCsiProviderEvidence(canonical, audit, raw);
  const expected = JSON.stringify(result.next, null, 2) + '\n';
  const target = path.join(ROOT, CANONICAL);
  if (check) {
    const actual = readFileSync(target, 'utf8').replace(/\r\n?/g, '\n');
    if (actual !== expected) {
      console.error('REJECT: canonical CSI provider evidence is stale', JSON.stringify({ candidates: result.candidateCount, newlyMerged: result.newlyMerged, resolved: result.resolved, unresolved: result.unresolved }));
      process.exit(1);
    }
    console.log('PASS', JSON.stringify({ candidates: result.candidateCount, newlyMerged: result.newlyMerged, resolved: result.resolved, unresolved: result.unresolved, denominator: 498 }));
    return;
  }
  writeFileSync(target, expected, 'utf8');
  console.log('WROTE', JSON.stringify({ candidates: result.candidateCount, newlyMerged: result.newlyMerged, resolved: result.resolved, unresolved: result.unresolved, denominator: 498 }));
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) main();
