#!/usr/bin/env node
/**
 * Deterministically merge the 10 independently verified provider candidates
 * (5 ChinaBond Pricing Center methodology PDFs + 5 Hang Seng factsheet PDFs)
 * into P5 canonical evidence. No code-prefix/name inference and no network
 * access.
 *
 * Run: node scripts/merge-p5-unresolved-provider-evidence-20261219.mjs [--check]
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CANONICAL = 'docs/evidence/p5-index-provider/field-completion/coverage_completion.json';
const AUDIT = 'docs/evidence/p5-index-provider/unresolved-provider-46-audit-20261219/audit.json';
const CHINABOND_PROVIDER = 'ChinaBond Pricing Center Co., Ltd.';
const HSI_PROVIDER = 'Hang Seng Indexes Company Limited';
const EXPECTED_RESOLVED = 465;
const EXPECTED_UNRESOLVED = 33;
const EXPECTED_CANDIDATES = 13;
const SGX_PROVIDER = 'Singapore Exchange Ltd';
const SGE_PROVIDER = 'Shanghai Gold Exchange';
const ALLOWED_FIELDS = ['indexProvider', 'indexFullName', 'providerEvidence'];
const FORBIDDEN_FIELDS = [
  'returnType',
  'returnTypeEvidence',
  'currency',
  'currencyEvidence',
  'methodologyVersion',
  'methodology',
  'fxHedged',
  'fxHedgedEvidence'
];
const EXPECTED = {
  CBA08201: {
    kind: 'chinabond',
    provider: CHINABOND_PROVIDER,
    officialName: '中债-7-10年政策性金融债指数',
    codeLabel: '财富指数代码：CBA08201'
  },
  CBA08303: {
    kind: 'chinabond',
    provider: CHINABOND_PROVIDER,
    officialName: '中债-1-5年国开行债券指数',
    codeLabel: '全价指数代码：CBA08303'
  },
  CBA11901: {
    kind: 'chinabond',
    provider: CHINABOND_PROVIDER,
    officialName: '中债-0-3年国开行债券指数',
    codeLabel: '财富指数代码：CBA11901'
  },
  CBA21801: {
    kind: 'chinabond',
    provider: CHINABOND_PROVIDER,
    officialName: '中债-30年期国债指数',
    codeLabel: '财富指数代码：CBA21801'
  },
  CBC00702: {
    kind: 'chinabond',
    provider: CHINABOND_PROVIDER,
    officialName: '中债-中高等级公司债利差因子指数',
    codeLabel: '净价指数代码：CBC00702'
  },
  HSBIO: {
    kind: 'hsi',
    provider: HSI_PROVIDER,
    officialNameEn: 'Hang Seng Biotech Index',
    officialNameZh: '恒生生物科技指數'
  },
  HSFML25: {
    kind: 'hsi_catalogue',
    provider: HSI_PROVIDER,
    officialNameEn: 'Hang Seng China (Hong Kong-listed) 30 Index',
    officialNameZh: '恒生中國(香港上市)30指數'
  },
  ASIATECN: {
    kind: 'sgx',
    provider: SGX_PROVIDER,
    officialName: 'iEdge SE ASIA+ TECH Index(Net Total Return)'
  },
  SHAU: {
    kind: 'sge',
    provider: SGE_PROVIDER,
    officialName: '上海金集中定价合约'
  },
  HSMCHYI: {
    kind: 'hsi',
    provider: HSI_PROVIDER,
    officialNameEn: 'Hang Seng SCHK Chinese Mainland Companies High Dividend Yield Index',
    officialNameZh: '恒生港股通中國內地企業紅利指數'
  },
  HSSCID: {
    kind: 'hsi',
    provider: HSI_PROVIDER,
    officialNameEn: 'Hang Seng SCHK Innovative Drug Index',
    officialNameZh: '恒生港股通創新藥指數'
  },
  HSSCPB: {
    kind: 'hsi',
    provider: HSI_PROVIDER,
    officialNameEn: 'Hang Seng SCHK Innovative Drug Select Index',
    officialNameZh: '恒生港股通創新藥精選指數'
  },
  HSSCSOY: {
    kind: 'hsi',
    provider: HSI_PROVIDER,
    officialNameEn: 'Hang Seng SCHK China Central SOEs High Dividend Yield Index',
    officialNameZh: '恒生港股通中國央企紅利指數'
  }
};
const ALLOWED = Object.keys(EXPECTED).sort();

function readJson(file) {
  return JSON.parse(readFileSync(path.join(ROOT, file), 'utf8'));
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function compact(value) {
  return String(value ?? '').normalize('NFKC').replace(/\s+/g, '');
}

function isSha256(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function assertOfficialDocument(entry, label, expectedHost, expectedCode, expectedName, expectedProviderIdentity, rawByPath) {
  assert(entry && typeof entry === 'object', `Missing official document evidence: ${label}`);
  assert(typeof entry.url === 'string' && entry.url.startsWith(`https://${expectedHost}/`), `Non-official host: ${label}`);
  assert(entry.http === 200, `Official document not HTTP 200: ${label}`);
  assert(isSha256(entry.sha256), `Invalid official SHA256: ${label}`);
  assert(Number.isInteger(entry.bytes) && entry.bytes > 0, `Invalid official bytes: ${label}`);
  assert(Number.isInteger(entry.pages) && entry.pages >= 1, `Invalid official page count: ${label}`);
  assert(entry.codeExactMatch === true && Number.isInteger(entry.codePage) && entry.codePage >= 1, `Exact code not verified: ${label}`);
  assert(typeof entry.codeContext === 'string' && compact(entry.codeContext).includes(compact(expectedCode)), `Code context missing exact code: ${label}`);
  assert(typeof entry.officialName === 'string' && entry.officialName === expectedName, `Official name mismatch: ${label}`);
  assert(typeof entry.nameContext === 'string' && compact(entry.nameContext).includes(compact(expectedName)), `Name context missing official name: ${label}`);
  assert(entry.providerIdentity === expectedProviderIdentity, `Provider identity mismatch: ${label}`);
  assert(Number.isInteger(entry.providerPage) && entry.providerPage >= 1, `Invalid provider page: ${label}`);
  assert(typeof entry.providerExcerpt === 'string' && compact(entry.providerExcerpt).includes(compact(expectedProviderIdentity)), `Provider excerpt missing identity: ${label}`);
  assert(typeof entry.rawPath === 'string' && entry.rawPath.startsWith('docs/evidence/'), `Invalid raw PDF path: ${label}`);
  assert(typeof entry.textPath === 'string' && entry.textPath.startsWith('docs/evidence/'), `Invalid raw text path: ${label}`);

  const pdf = rawByPath[entry.rawPath];
  const textBytes = rawByPath[entry.textPath];
  assert(Buffer.isBuffer(pdf) && pdf.length > 0, `Missing raw PDF bytes: ${label}`);
  assert(Buffer.isBuffer(textBytes) && textBytes.length > 0, `Missing raw text bytes: ${label}`);
  assert(pdf.subarray(0, 4).toString('latin1') === '%PDF', `Raw document is not PDF: ${label}`);
  assert(pdf.length === entry.bytes, `Raw PDF bytes mismatch: ${label}`);
  assert(sha256(pdf) === entry.sha256, `Raw PDF SHA256 mismatch: ${label}`);
  assert(sha256(textBytes) === entry.textSha256, `Raw text SHA256 mismatch: ${label}`);
  const text = compact(textBytes.toString('utf8'));
  assert(text.includes(compact(expectedCode)), `Raw text missing exact code: ${label}`);
  assert(text.includes(compact(expectedName)), `Raw text missing official name: ${label}`);
  assert(text.includes(compact(expectedProviderIdentity)), `Raw text missing provider identity: ${label}`);
}

function collectRawPaths(audit) {
  const paths = new Set();
  for (const candidate of audit.candidates) {
    for (const entry of [candidate, candidate.en, candidate.zh].filter(Boolean)) {
      for (const key of ['rawPath', 'textPath', 'providerIdentityRawPath']) {
        if (typeof entry[key] === 'string' && entry[key]) paths.add(entry[key]);
      }
    }
  }
  return paths;
}

export function loadRawEvidence(audit, root = ROOT) {
  const raw = {};
  for (const relativePath of collectRawPaths(audit)) {
    raw[relativePath] = readFileSync(path.join(root, relativePath));
  }
  return raw;
}

function expectedChinaBondEvidence(candidate, auditedAt) {
  return {
    provider: CHINABOND_PROVIDER,
    role: 'Official index compiler / publisher',
    providerEvidenceUrl: candidate.url,
    identityEvidenceUrl: candidate.url,
    publisherCode: candidate.indexCode,
    codeMapping: 'official ChinaBond index tree exact name resolves to node id; official methodology PDF lists the exact index name and code; provider legal name appears in the PDF header',
    providerExcerpt: candidate.providerExcerpt,
    identityExcerpt: `${candidate.officialName}；${candidate.codeLabel}`,
    officialPublisherProbeStatus: candidate.http,
    officialIndexTreeUrl: candidate.officialIndexTreeUrl,
    officialIndexId: candidate.officialIndexId,
    sourceRawPath: candidate.rawPath,
    sourceSha256: candidate.sha256,
    reviewedAt: auditedAt,
    sourceReviewPath: AUDIT
  };
}

function expectedHsiEvidence(candidate, auditedAt) {
  return {
    provider: HSI_PROVIDER,
    role: 'Official index compiler / publisher',
    providerEvidenceUrl: candidate.en.url,
    identityEvidenceUrl: candidate.en.url,
    publisherCode: candidate.indexCode,
    codeMapping: 'official Hang Seng factsheet en-hk/zh-hk contains exact index code and vendor code; official English and Chinese index names are from the factsheet titles',
    providerExcerpt: candidate.en.providerExcerpt,
    identityExcerpt: `${candidate.officialNameEn} (${candidate.indexCode}); ${candidate.officialNameZh}`,
    officialPublisherProbeStatus: candidate.en.http,
    sourceSha256: candidate.en.sha256,
    reviewedAt: auditedAt,
    sourceReviewPath: AUDIT
  };
}

function expectedHsiCatalogueEvidence(candidate, auditedAt) {
  return {
    provider: HSI_PROVIDER,
    role: 'Official index compiler / publisher',
    providerEvidenceUrl: candidate.url,
    identityEvidenceUrl: candidate.url,
    publisherCode: candidate.indexCode,
    codeMapping: 'official Hang Seng Index Catalogue (updated 30 November 2026) lists exact Bloomberg Ticker HSFML25 with official English/Chinese index name; catalogue disclaimer identifies Hang Seng Indexes Company Limited',
    providerExcerpt: candidate.providerExcerpt,
    identityExcerpt: `${candidate.officialNameEn} / ${candidate.officialNameZh} (Bloomberg Ticker ${candidate.indexCode})`,
    officialPublisherProbeStatus: candidate.http,
    sourceRawPath: candidate.rawPath,
    sourceSha256: candidate.sha256,
    reviewedAt: auditedAt,
    sourceReviewPath: AUDIT
  };
}

function expectedSgxEvidence(candidate, auditedAt) {
  return {
    provider: SGX_PROVIDER,
    role: 'Official index compiler / publisher',
    providerEvidenceUrl: candidate.providerIdentityUrl,
    identityEvidenceUrl: candidate.url,
    publisherCode: candidate.indexCode,
    codeMapping: 'official SGX indices API exposes exact pid ASIATECN and official index name; provider legal name comes from official SGX site metadata',
    providerExcerpt: candidate.providerExcerpt,
    identityExcerpt: `pid=${candidate.officialCode}; indexName=${candidate.officialName}`,
    officialPublisherProbeStatus: candidate.http,
    sourceRawPath: candidate.rawPath,
    sourceSha256: candidate.sha256,
    providerIdentityRawPath: candidate.providerIdentityRawPath,
    providerIdentitySha256: candidate.providerIdentitySha256,
    reviewedAt: auditedAt,
    sourceReviewPath: AUDIT
  };
}

function expectedSgeEvidence(candidate, auditedAt) {
  return {
    provider: SGE_PROVIDER,
    role: 'Official exchange / contract publisher',
    providerEvidenceUrl: candidate.providerIdentityUrl,
    identityEvidenceUrl: candidate.url,
    publisherCode: candidate.indexCode,
    codeMapping: 'official SGE gold ETF page states exact contract code SHAU and official contract name; official English SGE site confirms provider legal name Shanghai Gold Exchange',
    providerExcerpt: candidate.providerExcerpt,
    identityExcerpt: `${candidate.officialName}（${candidate.codeLabel}）`,
    officialPublisherProbeStatus: candidate.http,
    sourceRawPath: candidate.rawPath,
    sourceSha256: candidate.sha256,
    providerIdentityRawPath: candidate.providerIdentityRawPath,
    providerIdentitySha256: candidate.providerIdentitySha256,
    reviewedAt: auditedAt,
    sourceReviewPath: AUDIT
  };
}

/**
 * @param {object} canonical
 * @param {object} audit
 * @param {Record<string, Buffer>} rawByPath
 */
export function mergeUnresolvedProviderEvidence(canonical, audit, rawByPath) {
  assert(
    canonical.codes && Object.keys(canonical.codes).length === 498 &&
      canonical.summary?.denominator_unique_index_codes === 498,
    'Canonical denominator changed; refuse to merge'
  );
  assert(
    audit.denominator === 498 && audit.initialProviderUnresolved === 46 &&
      audit.summary?.totalMissingProvider === 46 &&
      audit.summary?.exactOfficialCodeCandidates === EXPECTED_CANDIDATES &&
      audit.summary?.stillMissing === EXPECTED_UNRESOLVED &&
      JSON.stringify([...audit.summary.candidateCodes].sort()) === JSON.stringify(ALLOWED),
    'Audit candidate count/invariants changed'
  );
  assert(
    audit.summary?.byProvider?.[CHINABOND_PROVIDER] === 5 &&
      audit.summary?.byProvider?.[HSI_PROVIDER] === 6 &&
      audit.summary?.byProvider?.[SGX_PROVIDER] === 1 &&
      audit.summary?.byProvider?.[SGE_PROVIDER] === 1,
    'Audit provider distribution changed'
  );
  assert(
    typeof audit.auditedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(audit.auditedAt),
    'Audit date invalid'
  );
  assert(
    Array.isArray(audit.candidates) && audit.candidates.length === EXPECTED_CANDIDATES,
    'Audit must contain exactly 13 candidates'
  );

  const candidates = new Map();
  for (const candidate of audit.candidates) {
    const code = String(candidate.indexCode || '');
    const expected = EXPECTED[code];
    assert(expected, 'Unexpected candidate code: ' + code);
    assert(!candidates.has(code), 'Duplicate candidate code: ' + code);
    assert(candidate.provider === expected.provider, 'Candidate provider mismatch: ' + code);
    candidates.set(code, candidate);

    if (expected.kind === 'chinabond') {
      assert(candidate.evidenceKind === 'official_chinabond_methodology_pdf_exact_code', 'Unexpected ChinaBond evidence kind: ' + code);
      assert(candidate.officialName === expected.officialName, 'ChinaBond official name mismatch: ' + code);
      assert(candidate.codeLabel === expected.codeLabel, 'ChinaBond code label mismatch: ' + code);
      assert(typeof candidate.officialIndexId === 'string' && candidate.officialIndexId.length > 0, 'ChinaBond tree node id missing: ' + code);
      assert(
        candidate.officialIndexTreeUrl === 'https://indices.chinabond.com.cn/cbweb-mn/indices/queryTree?locale=zh_CN',
        'ChinaBond tree URL mismatch: ' + code
      );
      assert(
        candidate.url.startsWith('https://indices.chinabond.com.cn/cbweb-mn/indices/downloadIndexBzfa?id=' + candidate.officialIndexId),
        'ChinaBond methodology URL mismatch: ' + code
      );
      assert(candidate.treeNodeName === expected.officialName, 'ChinaBond tree node name mismatch: ' + code);
      assertOfficialDocument(
        candidate, `${code}/ChinaBond`, 'indices.chinabond.com.cn', code, expected.officialName,
        'ChinaBond Pricing Center Co., Ltd.', rawByPath
      );
      assert(
        compact(candidate.codeContext).includes(compact(expected.codeLabel)),
        'ChinaBond code context missing code label: ' + code
      );
      assert(
        compact(candidate.providerExcerpt).includes(compact('中债金融估值中心有限公司')),
        'ChinaBond provider excerpt missing Chinese legal name: ' + code
      );
    } else if (expected.kind === 'hsi') {
      assert(candidate.evidenceKind === 'official_hsi_factsheet_pdf_exact_code', 'Unexpected HSI evidence kind: ' + code);
      assert(candidate.officialNameEn === expected.officialNameEn, 'HSI English name mismatch: ' + code);
      assert(candidate.officialNameZh === expected.officialNameZh, 'HSI Chinese name mismatch: ' + code);
      assert(candidate.en && candidate.zh, 'HSI en/zh evidence missing: ' + code);
      assert(candidate.en.url !== candidate.zh.url, 'HSI en/zh URLs must differ: ' + code);
      assert(candidate.en.url.includes('%2Fen-hk%2F'), 'HSI en URL language mismatch: ' + code);
      assert(candidate.zh.url.includes('%2Fzh-hk%2F'), 'HSI zh URL language mismatch: ' + code);
      assertOfficialDocument(
        candidate.en, `${code}/HSI/en`, 'www.hsi.com.hk', code, expected.officialNameEn,
        'Hang Seng Indexes Company Limited', rawByPath
      );
      assertOfficialDocument(
        candidate.zh, `${code}/HSI/zh`, 'www.hsi.com.hk', code, expected.officialNameZh,
        '恒生指數有限公司', rawByPath
      );
    } else if (expected.kind === 'hsi_catalogue') {
      assert(candidate.evidenceKind === 'official_hsi_index_catalogue_pdf_exact_code', 'Unexpected HSI catalogue evidence kind: ' + code);
      assert(candidate.url === 'https://www.hsi.com.hk/content/dam/wpb/hsil/index/index_catalogue.pdf', 'HSI catalogue URL mismatch: ' + code);
      assert(candidate.http === 200, 'HSI catalogue not HTTP 200: ' + code);
      assert(candidate.officialNameEn === expected.officialNameEn, 'HSI catalogue English name mismatch: ' + code);
      assert(candidate.officialNameZh === expected.officialNameZh, 'HSI catalogue Chinese name mismatch: ' + code);
      assert(candidate.providerIdentity === HSI_PROVIDER, 'HSI catalogue provider identity mismatch: ' + code);
      assert(candidate.codeExactMatch === true && Number.isInteger(candidate.codePage) && candidate.codePage >= 1, 'HSI catalogue exact code page invalid: ' + code);
      assert(candidate.codePage === 5, 'HSI catalogue exact code page invariant changed: ' + code);
      assert(typeof candidate.codeContext === 'string' && compact(candidate.codeContext).includes(compact(code)), 'HSI catalogue code context missing exact code: ' + code);
      assert(typeof candidate.nameContext === 'string' && compact(candidate.nameContext).includes(compact(expected.officialNameZh)), 'HSI catalogue name context missing official name: ' + code);
      assert(Number.isInteger(candidate.providerPage) && candidate.providerPage >= 1, 'HSI catalogue provider page invalid: ' + code);
      assert(typeof candidate.providerExcerpt === 'string' && candidate.providerExcerpt.includes(HSI_PROVIDER), 'HSI catalogue provider excerpt missing identity: ' + code);
      assert(isSha256(candidate.sha256) && isSha256(candidate.textSha256), 'HSI catalogue SHA256 invalid: ' + code);
      const pdf = rawByPath[candidate.rawPath];
      const textBytes = rawByPath[candidate.textPath];
      assert(Buffer.isBuffer(pdf) && pdf.length > 0 && pdf.subarray(0, 4).toString('latin1') === '%PDF', 'HSI catalogue raw PDF missing/invalid: ' + code);
      assert(Buffer.isBuffer(textBytes) && textBytes.length > 0, 'HSI catalogue raw text missing: ' + code);
      assert(pdf.length === candidate.bytes && sha256(pdf) === candidate.sha256, 'HSI catalogue raw PDF SHA256/bytes mismatch: ' + code);
      assert(sha256(textBytes) === candidate.textSha256, 'HSI catalogue raw text SHA256 mismatch: ' + code);
      const rawText = compact(textBytes.toString('utf8'));
      assert(rawText.includes(compact(code)), 'HSI catalogue raw text missing exact code: ' + code);
      assert(rawText.includes(compact(expected.officialNameEn)), 'HSI catalogue raw text missing English name: ' + code);
      assert(rawText.includes(compact(expected.officialNameZh)), 'HSI catalogue raw text missing Chinese name: ' + code);
      assert(rawText.includes(compact(HSI_PROVIDER)), 'HSI catalogue raw text missing provider identity: ' + code);
    } else if (expected.kind === 'sgx') {
      assert(candidate.evidenceKind === 'official_sgx_indices_api_exact_code', 'Unexpected SGX evidence kind: ' + code);
      assert(candidate.url === 'https://api.sgx.com/indices/v1.0/pid/ASIATECN/', 'SGX API URL mismatch: ' + code);
      assert(candidate.http === 200, 'SGX API not HTTP 200: ' + code);
      assert(candidate.officialCode === code, 'SGX official code mismatch: ' + code);
      assert(candidate.officialName === expected.officialName, 'SGX official name mismatch: ' + code);
      assert(typeof candidate.codeContext === 'string' && compact(candidate.codeContext).includes(compact(code)), 'SGX code context missing exact code: ' + code);
      assert(isSha256(candidate.sha256) && isSha256(candidate.providerIdentitySha256), 'SGX SHA256 invalid: ' + code);
      const apiBytes = rawByPath[candidate.rawPath];
      const homeBytes = rawByPath[candidate.providerIdentityRawPath];
      assert(Buffer.isBuffer(apiBytes) && apiBytes.length > 0, 'SGX API raw bytes missing: ' + code);
      assert(Buffer.isBuffer(homeBytes) && homeBytes.length > 0, 'SGX identity raw bytes missing: ' + code);
      assert(apiBytes.length === candidate.bytes && sha256(apiBytes) === candidate.sha256, 'SGX API raw SHA256/bytes mismatch: ' + code);
      assert(homeBytes.length === candidate.providerIdentityBytes && sha256(homeBytes) === candidate.providerIdentitySha256, 'SGX identity raw SHA256/bytes mismatch: ' + code);
      const payload = JSON.parse(apiBytes.toString('utf8'));
      assert(payload?.meta?.code === '200' && payload?.meta?.message === 'success', 'SGX API response meta invalid: ' + code);
      assert(Array.isArray(payload.data) && payload.data.length === 1, 'SGX API response data count invalid: ' + code);
      assert(payload.data[0].pid === code && payload.data[0].n === expected.officialName, 'SGX API response code/name mismatch: ' + code);
      const homeText = compact(homeBytes.toString('utf8'));
      assert(homeText.includes(compact('From Singapore Exchange Ltd')), 'SGX homepage legal name missing: ' + code);
      assert(candidate.providerIdentity === SGX_PROVIDER, 'SGX provider identity mismatch: ' + code);
      assert(candidate.providerIdentityUrl === 'https://www.sgx.com/', 'SGX identity URL mismatch: ' + code);
      assert(candidate.providerIdentityHttp === 200, 'SGX identity not HTTP 200: ' + code);
      assert(typeof candidate.providerExcerpt === 'string' && candidate.providerExcerpt.includes(SGX_PROVIDER), 'SGX provider excerpt missing identity: ' + code);
    } else if (expected.kind === 'sge') {
      assert(candidate.evidenceKind === 'official_sge_page_exact_contract_code', 'Unexpected SGE evidence kind: ' + code);
      assert(candidate.url === 'https://www.sge.com.cn/cpfw/hjetf/1000000011', 'SGE page URL mismatch: ' + code);
      assert(candidate.http === 200, 'SGE page not HTTP 200: ' + code);
      assert(candidate.officialCode === code && candidate.officialName === expected.officialName, 'SGE official code/name mismatch: ' + code);
      assert(candidate.codeLabel === '合约代码：SHAU', 'SGE code label mismatch: ' + code);
      assert(typeof candidate.codeContext === 'string' && compact(candidate.codeContext).includes(compact('合约代码：SHAU')), 'SGE code context missing exact code label: ' + code);
      assert(candidate.providerIdentity === SGE_PROVIDER && candidate.providerIdentityZh === '上海黄金交易所', 'SGE provider identity mismatch: ' + code);
      assert(candidate.providerIdentityUrl === 'https://en.sge.com.cn/', 'SGE English identity URL mismatch: ' + code);
      assert(candidate.providerIdentityHttp === 200, 'SGE English identity not HTTP 200: ' + code);
      assert(isSha256(candidate.sha256) && isSha256(candidate.providerIdentitySha256), 'SGE SHA256 invalid: ' + code);
      const pageBytes = rawByPath[candidate.rawPath];
      const enBytes = rawByPath[candidate.providerIdentityRawPath];
      assert(Buffer.isBuffer(pageBytes) && pageBytes.length > 0, 'SGE page raw bytes missing: ' + code);
      assert(Buffer.isBuffer(enBytes) && enBytes.length > 0, 'SGE identity raw bytes missing: ' + code);
      assert(pageBytes.length === candidate.bytes && sha256(pageBytes) === candidate.sha256, 'SGE page raw SHA256/bytes mismatch: ' + code);
      assert(enBytes.length === candidate.providerIdentityBytes && sha256(enBytes) === candidate.providerIdentitySha256, 'SGE identity raw SHA256/bytes mismatch: ' + code);
      const pageText = compact(pageBytes.toString('utf8'));
      const enText = compact(enBytes.toString('utf8'));
      assert(pageText.includes(compact(code)) && pageText.includes(compact('上海金集中定价合约')) && pageText.includes(compact('上海黄金交易所')), 'SGE page raw text missing code/name/provider: ' + code);
      assert(enText.includes(compact('Shanghai Gold Exchange')) && enText.includes(compact('All rights reserved')), 'SGE English raw text missing provider identity: ' + code);
      assert(typeof candidate.providerExcerpt === 'string' && candidate.providerExcerpt.includes(SGE_PROVIDER), 'SGE provider excerpt missing identity: ' + code);
      assert(typeof candidate.providerExcerptZh === 'string' && candidate.providerExcerptZh.includes('上海黄金交易所'), 'SGE Chinese provider excerpt missing identity: ' + code);
    } else {
      throw new Error('Unsupported candidate kind: ' + expected.kind);
    }
  }
  for (const code of ALLOWED) {
    assert(candidates.has(code), 'Required candidate missing: ' + code);
  }

  const next = structuredClone(canonical);
  const beforeKeys = Object.keys(next.codes).sort();
  let newlyMerged = 0;
  for (const code of ALLOWED) {
    const expected = EXPECTED[code];
    const candidate = candidates.get(code);
    const current = next.codes[code];
    assert(current, 'Candidate code outside canonical: ' + code);
    const expectedName = expected.kind === 'chinabond'
      ? expected.officialName
      : expected.kind === 'hsi' || expected.kind === 'hsi_catalogue'
        ? expected.officialNameZh
        : expected.officialName;
    const expectedEvidence = expected.kind === 'chinabond'
      ? expectedChinaBondEvidence(candidate, audit.auditedAt)
      : expected.kind === 'hsi'
        ? expectedHsiEvidence(candidate, audit.auditedAt)
        : expected.kind === 'hsi_catalogue'
          ? expectedHsiCatalogueEvidence(candidate, audit.auditedAt)
          : expected.kind === 'sgx'
            ? expectedSgxEvidence(candidate, audit.auditedAt)
            : expectedSgeEvidence(candidate, audit.auditedAt);

    if (current.indexProvider !== null) {
      assert(
        current.indexProvider === expected.provider &&
          current.indexFullName === expectedName &&
          JSON.stringify(current.providerEvidence) === JSON.stringify(expectedEvidence),
        'Refuse to overwrite existing provider: ' + code
      );
      continue;
    }
    assert(current.indexFullName === null, 'Refuse to overwrite non-null canonical indexFullName: ' + code);
    assert(current.providerEvidence == null, 'Refuse to overwrite existing providerEvidence: ' + code);
    next.codes[code] = {
      ...current,
      indexProvider: expected.provider,
      indexFullName: expectedName,
      providerEvidence: expectedEvidence
    };
    newlyMerged += 1;
  }

  const afterKeys = Object.keys(next.codes).sort();
  assert(JSON.stringify(afterKeys) === JSON.stringify(beforeKeys), 'Canonical code set changed during merge');
  for (const code of Object.keys(next.codes)) {
    if (candidates.has(code)) {
      const before = canonical.codes[code];
      const after = next.codes[code];
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (ALLOWED_FIELDS.includes(key)) continue;
        assert(JSON.stringify(before[key]) === JSON.stringify(after[key]), 'Candidate field pollution: ' + code + '.' + key);
      }
      const expected = EXPECTED[code];
      const expectedName = expected.kind === 'chinabond'
        ? expected.officialName
        : expected.kind === 'hsi' || expected.kind === 'hsi_catalogue'
          ? expected.officialNameZh
          : expected.officialName;
      assert(
        after.indexProvider === expected.provider && after.indexFullName === expectedName &&
          after.providerEvidence?.provider === expected.provider &&
          after.providerEvidence?.reviewedAt === audit.auditedAt,
        'Candidate merge result invalid: ' + code
      );
    } else {
      assert(
        JSON.stringify(next.codes[code]) === JSON.stringify(canonical.codes[code]),
        'Non-candidate canonical record changed: ' + code
      );
    }
  }
  for (const code of ALLOWED) {
    for (const field of FORBIDDEN_FIELDS) {
      assert(
        JSON.stringify(next.codes[code][field]) === JSON.stringify(canonical.codes[code][field]),
        'Forbidden field changed: ' + code + '.' + field
      );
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
  assert(next.rules?.provider === canonical.rules?.provider, 'Provider rule must not change');
  return { next, candidateCount: EXPECTED_CANDIDATES, newlyMerged, resolved, unresolved };
}

function main() {
  const check = process.argv.includes('--check');
  const canonical = readJson(CANONICAL);
  const audit = readJson(AUDIT);
  const raw = loadRawEvidence(audit);
  const result = mergeUnresolvedProviderEvidence(canonical, audit, raw);
  const expected = JSON.stringify(result.next, null, 2) + '\n';
  const target = path.join(ROOT, CANONICAL);
  if (check) {
    const actual = readFileSync(target, 'utf8').replace(/\r\n?/g, '\n');
    if (actual !== expected) {
      console.error('REJECT: canonical unresolved provider evidence is stale', JSON.stringify({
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
