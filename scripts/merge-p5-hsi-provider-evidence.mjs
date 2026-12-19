#!/usr/bin/env node
/**
 * Deterministically merge the 17 independently verified Hang Seng Indexes
 * provider candidates into P5 canonical evidence. No code-prefix/name
 * inference and no network access.
 *
 * Run: node scripts/merge-p5-hsi-provider-evidence.mjs [--check]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CANONICAL = 'docs/evidence/p5-index-provider/field-completion/coverage_completion.json';
const AUDIT = 'docs/evidence/p5-index-provider/hsi-provider-audit-20261218/audit.json';
const VERIFICATION = 'docs/evidence/p5-index-provider/hsi-provider-audit-20261218/verification.json';
const PROVIDER = 'Hang Seng Indexes Company Limited';
const ALLOWED = [
  'HSCAUPG',
  'HSCGSI',
  'HSCSOE',
  'HSCSSE',
  'HSHCI',
  'HSHYLV',
  'HSIDI',
  'HSIII',
  'HSISC',
  'HSSC50',
  'HSSCAM',
  'HSSCHI',
  'HSSCHKY',
  'HSSCITI',
  'HSSCNE',
  'HSSCT',
  'HSSSHID'
];
const EXPECTED_RESOLVED = 452;
const EXPECTED_UNRESOLVED = 46;
const EXPECTED_CANDIDATES = 17;
const ALLOWED_FIELDS = ['indexProvider', 'indexFullName', 'providerEvidence'];

function readJson(file) {
  return JSON.parse(readFileSync(path.join(ROOT, file), 'utf8'));
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function isSha256(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function expectedProviderEvidence(record, verifiedAt) {
  return {
    provider: PROVIDER,
    role: 'Official index compiler / publisher',
    providerEvidenceUrl: record.en.url,
    identityEvidenceUrl: record.en.url,
    publisherCode: record.indexCode,
    codeMapping: 'official Hang Seng factsheet en-hk/zh-hk contains exact index code and vendor code; official English and Chinese index names are from the factsheet titles',
    providerExcerpt: record.en.publisherExcerpt,
    identityExcerpt: `${record.officialNameEn} (${record.indexCode}); ${record.officialNameZh}`,
    officialPublisherProbeStatus: 200,
    sourceSha256: record.en.sha256,
    reviewedAt: verifiedAt,
    sourceReviewPath: VERIFICATION
  };
}

/**
 * @param {object} canonical
 * @param {object} audit
 * @param {object} verification
 */
export function mergeHsiProviderEvidence(canonical, audit, verification) {
  assert(
    canonical.codes && Object.keys(canonical.codes).length === 498 &&
      canonical.summary?.denominator_unique_index_codes === 498,
    'Canonical denominator changed; refuse to merge'
  );
  assert(
    verification.provider === PROVIDER &&
      verification.officialHost === 'www.hsi.com.hk' &&
      typeof verification.verifiedAt === 'string' && verification.verifiedAt.length > 0,
    'Verification manifest provider/host/date invalid'
  );
  assert(
    Array.isArray(audit.supplementalCandidates) &&
      audit.supplementalCandidates.length === EXPECTED_CANDIDATES &&
      audit.summary?.exactCodeCandidates === EXPECTED_CANDIDATES &&
      Array.isArray(audit.summary?.candidateCodes) &&
      JSON.stringify([...audit.summary.candidateCodes].sort()) === JSON.stringify([...ALLOWED].sort()),
    'HSI audit candidate count/invariants changed'
  );

  const verificationRecords = verification.records;
  assert(
    verificationRecords && typeof verificationRecords === 'object' &&
      JSON.stringify(Object.keys(verificationRecords).sort()) === JSON.stringify([...ALLOWED].sort()),
    'Verification records must contain exactly the 17 allowed HSI codes'
  );
  const auditCodes = new Map(
    (Array.isArray(audit.codes) ? audit.codes : []).map((entry) => [entry.indexCode, entry])
  );
  const corrections = new Map(
    (Array.isArray(verification.nameCorrections) ? verification.nameCorrections : [])
      .map((entry) => [entry.indexCode, entry])
  );
  const correctedCodes = new Set();
  const candidates = audit.supplementalCandidates;
  const seen = new Set();

  for (const candidate of candidates) {
    const code = String(candidate.indexCode || '');
    assert(ALLOWED.includes(code), 'Unexpected candidate code: ' + code);
    assert(!seen.has(code), 'Duplicate candidate code: ' + code);
    seen.add(code);
    assert(
      candidate.status === 'CANDIDATE_PROVIDER_HSI' && candidate.candidateProvider === PROVIDER,
      'Unexpected candidate status/provider: ' + code
    );
    const auditCode = auditCodes.get(code);
    assert(
      auditCode && auditCode.canonicalIndexProvider === null && auditCode.canonicalIndexFullName === null,
      'Candidate was not unresolved in audit: ' + code
    );
    const check = auditCode.officialChecks?.hsiFactsheet;
    assert(
      check && check.http === 200 && check.url && check.sha256 && check.bytes > 0 &&
        Array.isArray(check.codeContexts) &&
        check.codeContexts.some((context) => typeof context?.excerpt === 'string' && context.excerpt.includes(code)),
      'Audit official factsheet evidence incomplete: ' + code
    );
    assert(
      candidate.providerEvidence?.provider === PROVIDER &&
        candidate.providerEvidence?.providerEvidenceUrl === check.url &&
        candidate.providerEvidence?.sourceSha256 === check.sha256 &&
        candidate.providerEvidence?.officialPublisherProbeStatus === 200,
      'Audit candidate providerEvidence inconsistent: ' + code
    );

    const record = verificationRecords[code];
    assert(record && record.indexCode === code, 'Verification record missing/mismatched: ' + code);
    assert(record.candidateOfficialName === candidate.officialName, 'Candidate officialName mismatch: ' + code);
    const expectedZhUrl = check.url.replace('factsheets%2Fen-hk%2F', 'factsheets%2Fzh-hk%2F');
    assert(
      expectedZhUrl !== check.url && expectedZhUrl.startsWith('https://www.hsi.com.hk/api/'),
      'Official zh-hk URL derivation failed: ' + code
    );
    for (const language of ['en', 'zh']) {
      const evidence = record[language];
      assert(evidence && evidence.http === 200, `Official ${language} factsheet not HTTP 200: ${code}`);
      assert(evidence.url === (language === 'en' ? check.url : expectedZhUrl), `Official ${language} URL mismatch: ${code}`);
      assert(typeof evidence.url === 'string' && evidence.url.startsWith('https://www.hsi.com.hk/'), `Non-official ${language} host: ${code}`);
      assert(isSha256(evidence.sha256), `Invalid ${language} SHA256: ${code}`);
      assert(Number.isInteger(evidence.bytes) && evidence.bytes > 0, `Invalid ${language} bytes: ${code}`);
      assert(Number.isInteger(evidence.pages) && evidence.pages >= 1, `Invalid ${language} pages: ${code}`);
      assert(evidence.codeExactMatch === true && evidence.codePage >= 1, `Exact code not verified: ${code}/${language}`);
      assert(typeof evidence.codeContext === 'string' && evidence.codeContext.includes(code), `Code context missing: ${code}/${language}`);
      assert(typeof evidence.title === 'string' && evidence.title.length > 0, `Official ${language} title missing: ${code}`);
      assert(
        typeof evidence.publisherIdentity === 'string' && evidence.publisherIdentity.length > 0 &&
          Number.isInteger(evidence.publisherPage) && evidence.publisherPage >= 1 &&
          typeof evidence.publisherExcerpt === 'string' &&
          evidence.publisherExcerpt.includes(evidence.publisherIdentity),
        `Publisher identity evidence missing: ${code}/${language}`
      );
    }
    assert(record.en.sha256 === check.sha256, 'Independent en SHA256 does not match audit: ' + code);
    assert(record.en.bytes === check.bytes, 'Independent en bytes do not match audit: ' + code);
    assert(record.en.pages === check.pages, 'Independent en page count does not match audit: ' + code);
    assert(record.en.sha256MatchesAudit === true && record.en.bytesMatchesAudit === true, 'Audit match flags invalid: ' + code);
    assert(record.en.publisherIdentity === PROVIDER, 'Official en publisher identity mismatch: ' + code);
    assert(record.zh.publisherIdentity === '恒生指數有限公司', 'Official zh publisher identity mismatch: ' + code);
    assert(record.officialNameEn === record.en.title, 'Verified English name/title mismatch: ' + code);
    assert(record.officialNameZh === record.zh.title, 'Verified Chinese name/title mismatch: ' + code);
    assert(record.en.codePage === 1 && record.zh.codePage === 1, 'Exact code page invariant changed: ' + code);
    assert(record.en.publisherPage === 1 && record.zh.publisherPage === 1, 'Publisher identity page invariant changed: ' + code);
    assert(
      typeof record.officialNameEn === 'string' && record.officialNameEn.length > 0 &&
        typeof record.officialNameZh === 'string' && record.officialNameZh.length > 0,
      'Official English/Chinese names missing: ' + code
    );

    if (candidate.officialName === record.officialNameEn) {
      assert(!corrections.has(code), 'Unexpected name correction entry: ' + code);
    } else {
      const correction = corrections.get(code);
      assert(
        correction && correction.candidateOfficialName === candidate.officialName &&
          correction.verifiedOfficialNameEn === record.officialNameEn &&
          typeof correction.reason === 'string' && correction.reason.length > 0 &&
          record.officialNameEn.startsWith(candidate.officialName + ' '),
        'Unresolved candidate English name mismatch: ' + code
      );
      correctedCodes.add(code);
    }
  }
  for (const code of corrections.keys()) {
    assert(correctedCodes.has(code), 'Name correction does not match a verified mismatch: ' + code);
  }

  const next = structuredClone(canonical);
  const beforeKeys = Object.keys(next.codes).sort();
  let newlyMerged = 0;
  for (const candidate of candidates) {
    const code = candidate.indexCode;
    const record = verificationRecords[code];
    const current = next.codes[code];
    assert(current, 'Candidate code outside canonical: ' + code);
    const expectedEvidence = expectedProviderEvidence(record, verification.verifiedAt);
    if (current.indexProvider !== null) {
      assert(
        current.indexProvider === PROVIDER &&
          current.indexFullName === record.officialNameZh &&
          JSON.stringify(current.providerEvidence) === JSON.stringify(expectedEvidence),
        'Refuse to overwrite existing provider: ' + code
      );
      continue;
    }
    assert(current.indexFullName === null, 'Refuse to overwrite non-null canonical indexFullName: ' + code);
    assert(current.providerEvidence == null, 'Refuse to overwrite existing providerEvidence: ' + code);
    next.codes[code] = {
      ...current,
      indexProvider: PROVIDER,
      indexFullName: record.officialNameZh,
      providerEvidence: expectedEvidence
    };
    newlyMerged += 1;
  }

  const afterKeys = Object.keys(next.codes).sort();
  assert(JSON.stringify(afterKeys) === JSON.stringify(beforeKeys), 'Canonical code set changed during merge');
  for (const code of Object.keys(next.codes)) {
    if (seen.has(code)) {
      const before = canonical.codes[code];
      const after = next.codes[code];
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (ALLOWED_FIELDS.includes(key)) continue;
        assert(JSON.stringify(before[key]) === JSON.stringify(after[key]), 'Candidate field pollution: ' + code + '.' + key);
      }
      const record = verificationRecords[code];
      assert(
        after.indexProvider === PROVIDER && after.indexFullName === record.officialNameZh &&
          after.providerEvidence?.sourceSha256 === record.en.sha256 &&
          after.providerEvidence?.providerEvidenceUrl === record.en.url,
        'Candidate merge result invalid: ' + code
      );
    } else {
      assert(JSON.stringify(next.codes[code]) === JSON.stringify(canonical.codes[code]), 'Non-candidate canonical record changed: ' + code);
    }
  }
  for (const code of ALLOWED) {
    for (const field of ['returnType', 'returnTypeEvidence', 'currency', 'currencyEvidence', 'methodologyVersion', 'methodology', 'fxHedged', 'fxHedgedEvidence']) {
      assert(JSON.stringify(next.codes[code][field]) === JSON.stringify(canonical.codes[code][field]), 'Forbidden field changed: ' + code + '.' + field);
    }
  }
  const resolved = Object.values(next.codes).filter((entry) => entry.indexProvider !== null).length;
  const unresolved = Object.values(next.codes).filter((entry) => entry.indexProvider === null).length;
  assert(
    resolved === EXPECTED_RESOLVED && unresolved === EXPECTED_UNRESOLVED,
    'Unexpected provider totals: ' + JSON.stringify({ resolved, unresolved })
  );
  next.summary = { ...next.summary, provider_resolved: resolved, provider_unresolved: unresolved };
  assert(next.summary.denominator_unique_index_codes === 498, 'Canonical denominator changed in summary');
  return { next, candidateCount: EXPECTED_CANDIDATES, newlyMerged, resolved, unresolved };
}

function main() {
  const check = process.argv.includes('--check');
  const canonical = readJson(CANONICAL);
  const audit = readJson(AUDIT);
  const verification = readJson(VERIFICATION);
  const result = mergeHsiProviderEvidence(canonical, audit, verification);
  const expected = JSON.stringify(result.next, null, 2) + '\n';
  const target = path.join(ROOT, CANONICAL);
  if (check) {
    const actual = readFileSync(target, 'utf8').replace(/\r\n?/g, '\n');
    if (actual !== expected) {
      console.error('REJECT: canonical HSI provider evidence is stale', JSON.stringify({
        candidates: result.candidateCount,
        newlyMerged: result.newlyMerged,
        resolved: result.resolved,
        unresolved: result.unresolved
      }));
      process.exit(1);
    }
    console.log('PASS', JSON.stringify({
      candidates: result.candidateCount,
      newlyMerged: result.newlyMerged,
      resolved: result.resolved,
      unresolved: result.unresolved,
      denominator: 498
    }));
    return;
  }
  writeFileSync(target, expected, 'utf8');
  console.log('WROTE', JSON.stringify({
    candidates: result.candidateCount,
    newlyMerged: result.newlyMerged,
    resolved: result.resolved,
    unresolved: result.unresolved,
    denominator: 498
  }));
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) main();
