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
 * - fxHedged: only an explicit boolean backed by the auditable official
 *   definition evidence (official currency field + methodology sample space +
 *   formula + full-text FX/hedge term search with zero hits); never inferred
 *   from fund names, index names, or code prefixes.
 * - strategyType / replicationMethod: non-null, no conflict, and a document with
 *   URL + SHA256 + page + verbatim excerpt that matches the value.
 *
 * Usage:
 *   node scripts/generate-p5-metadata-map.mjs [--check]
 *   node scripts/generate-p5-metadata-map.mjs --merge-fxhedged [--check]
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const INDEX_SOURCE = 'docs/evidence/p5-index-provider/field-completion/coverage_completion.json';
export const FX_AUDIT_SOURCE = 'docs/evidence/p5-index-provider/fxhedged-audit-20261230/audit.json';
export const FX_AUDIT_SOURCE_20261231 = 'docs/evidence/p5-index-provider/fxhedged-audit-20261231/audit.json';
export const FX_AUDIT_SOURCES = Object.freeze([FX_AUDIT_SOURCE, FX_AUDIT_SOURCE_20261231]);
export const FUND_SOURCE = 'docs/evidence/p5-fund-documents/field-extraction/field_extraction.json';
export const REVISION_AUDIT_SOURCE = 'docs/evidence/p5-index-provider/cni-399006-official-20270101/revision-audit.json';
export const OUTPUT = 'src/etf-screener/p5-metadata-map.generated.ts';

const RETURN_TYPES = new Set(['price_return', 'total_return', 'net_total_return', 'unknown']);
const STRATEGY_TYPES = new Set(['passive', 'enhanced', 'leveraged', 'inverse', 'other', 'unknown']);
const REPLICATION_METHODS = new Set(['full', 'sampling', 'synthetic', 'other', 'unknown']);
const FX_EVIDENCE_BASIS = 'official_definition_rmb_onshore_no_fx';
const FX_REQUIRED_TERMS = ['汇率', '对冲', '外币'];
const SHA256_RE = /^[a-f0-9]{64}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VERSION_TOKEN_RE = /V\d+(?:\.\d+)*/i;
const INDEX_CODE_RE = /^(?:[A-Z][0-9]{5}|[0-9]{6})$/;

function readJsonAt(root, relativePath) {
  return JSON.parse(readFileSync(path.join(root, relativePath), 'utf8'));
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

function isIsoDateText(value) {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function chineseDateText(isoDate) {
  const [year, month, day] = isoDate.split('-');
  return `${year}年${Number(month)}月${Number(day)}日`;
}

/**
 * indexMethodologyVersion from a structured official revision notice: the version
 * marker and the effective date must appear literally in the official excerpt, and
 * the excerpt must identify the index. Names, file names, or dates alone never qualify.
 */
export function revisionVersionEvidenceValid(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const version = entry.methodologyVersion;
  if (typeof version !== 'string' || !version.trim()) return false;
  if (!VERSION_TOKEN_RE.test(normalizeVersion(version))) return false;
  const evidence = entry.methodologyRevisionEvidence;
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return false;
  if (evidence.value !== version) return false;
  if (typeof evidence.version !== 'string' || normalizeVersion(evidence.version) !== normalizeVersion(version)) return false;
  if (!isIsoDateText(evidence.effectiveDate)) return false;
  if (typeof evidence.indexCode !== 'string' || !INDEX_CODE_RE.test(evidence.indexCode)) return false;
  const source = evidence.source;
  if (!officialSourceValid(source)) return false;
  if (!Number.isInteger(source.page) || source.page < 1) return false;
  if (typeof source.fetchedAt !== 'string' || !source.fetchedAt.trim()) return false;
  const compact = source.excerpt.replace(/\s+/g, '');
  if (!compact.toUpperCase().includes(normalizeVersion(version))) return false;
  if (!compact.includes(chineseDateText(evidence.effectiveDate)) || !compact.includes('生效')) return false;
  return compact.includes(evidence.indexCode)
    || (typeof evidence.indexFullName === 'string'
      && evidence.indexFullName.trim() !== ''
      && compact.includes(evidence.indexFullName.trim()));
}

function explicitReturnTypeValid(entry) {
  const value = entry.returnType;
  const evidence = entry.returnTypeEvidence;
  if (!RETURN_TYPES.has(value)) return false;
  if (!evidence || typeof evidence !== 'object') return false;
  if (evidence.explicitType !== value) return false;
  return Boolean(evidence.marker && evidence.excerpt && evidence.sourceUrl);
}

function officialSourceValid(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return false;
  if (typeof source.url !== 'string' || !/^https:\/\//.test(source.url)) return false;
  if (source.httpStatus !== 200) return false;
  if (!Number.isInteger(source.bytes) || source.bytes <= 0) return false;
  if (typeof source.sha256 !== 'string' || !SHA256_RE.test(source.sha256)) return false;
  if (typeof source.excerpt !== 'string' || source.excerpt.trim() === '') return false;
  return true;
}

/** fxHedged is emitted only when the canonical entry carries complete official definition evidence. */
export function fxHedgedEvidenceValid(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (typeof entry.fxHedged !== 'boolean') return false;
  const evidence = entry.fxHedgedEvidence;
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return false;
  if (evidence.value !== entry.fxHedged) return false;
  if (evidence.basis !== FX_EVIDENCE_BASIS) return false;
  if (typeof entry.currency !== 'string' || entry.currency.trim() === '') return false;
  if (evidence.currency !== entry.currency) return false;
  const currency = evidence.currencyEvidence;
  if (!officialSourceValid(currency)) return false;
  if (!currency.excerpt.includes(entry.currency)) return false;
  const methodology = evidence.methodology;
  if (!officialSourceValid(methodology)) return false;
  if (!Number.isInteger(methodology.page) || methodology.page < 1) return false;
  if (!methodology.excerpt.includes('样本空间')) return false;
  if (!Number.isInteger(methodology.formulaPage) || methodology.formulaPage < 1) return false;
  if (typeof methodology.formulaExcerpt !== 'string'
    || !methodology.formulaExcerpt.includes('调整市值')
    || !methodology.formulaExcerpt.includes('证券价格')) return false;
  const declaredShas = [entry.methodology, entry.methodologyFallback]
    .filter((candidate) => candidate && typeof candidate === 'object'
      && typeof candidate.sha256 === 'string' && candidate.sha256 !== '')
    .map((candidate) => candidate.sha256);
  if (declaredShas.length > 0 && !declaredShas.includes(methodology.sha256)) return false;
  const search = evidence.fxTermSearch;
  if (!search || typeof search !== 'object' || Array.isArray(search)) return false;
  if (!Array.isArray(search.terms) || !FX_REQUIRED_TERMS.every((term) => search.terms.includes(term))) return false;
  if (search.hits !== 0) return false;
  if (typeof search.scope !== 'string' || search.scope.trim() === '') return false;
  if (typeof evidence.reviewedAt !== 'string' || evidence.reviewedAt.trim() === '') return false;
  if (typeof evidence.reasoning !== 'string' || evidence.reasoning.trim() === '') return false;
  return true;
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

export function buildIndexMap(canonical) {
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
    if (versionEvidenceValid(entry) || revisionVersionEvidenceValid(entry)) {
      metadata.indexMethodologyVersion = entry.methodologyVersion;
    }
    if (explicitReturnTypeValid(entry)) {
      metadata.returnType = entry.returnType;
    }
    if (fxHedgedEvidenceValid(entry)) {
      metadata.fxHedged = entry.fxHedged;
    }
    if (Object.keys(metadata).length > 0) map[code] = metadata;
  }
  return map;
}

export function buildFundMap(extraction) {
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

export function render(indexMap, fundMap) {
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

function writeJsonAt(root, relativePath, value) {
  writeFileSync(path.join(root, relativePath), JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function verifyAuditFile(root, source, label, auditName = 'fxHedged audit') {
  if (!source || typeof source !== 'object' || typeof source.file !== 'string') {
    throw new Error(`${auditName} ${label}: missing raw file reference`);
  }
  if (!Number.isInteger(source.bytes) || !SHA256_RE.test(source.sha256 || '')) {
    throw new Error(`${auditName} ${label}: missing bytes/sha256`);
  }
  const absolute = path.join(root, source.file);
  let buffer;
  try {
    buffer = readFileSync(absolute);
  } catch (error) {
    throw new Error(`${auditName} ${label}: cannot read ${source.file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (buffer.length !== source.bytes) {
    throw new Error(`${auditName} ${label}: bytes mismatch for ${source.file}`);
  }
  const digest = createHash('sha256').update(buffer).digest('hex');
  if (digest !== source.sha256) {
    throw new Error(`${auditName} ${label}: sha256 mismatch for ${source.file}`);
  }
}

function officialSourceView(source) {
  const view = {};
  for (const key of [
    'sourceKind', 'url', 'httpStatus', 'fieldPath', 'page', 'excerpt',
    'formulaPage', 'formulaExcerpt', 'versionMarker', 'file', 'bytes', 'sha256',
  ]) {
    if (source[key] !== undefined) view[key] = source[key];
  }
  return view;
}

/** Deterministically apply the audited fxHedged evidence to a copy of the canonical evidence. */
export function mergeFxHedgedEvidence(canonical, audit, root = ROOT, auditSource = FX_AUDIT_SOURCE) {
  if (!audit || typeof audit !== 'object' || !audit.entries || typeof audit.entries !== 'object') {
    throw new Error('fxHedged audit missing entries');
  }
  const next = structuredClone(canonical);
  next.codes = next.codes || {};
  for (const code of Object.keys(audit.entries).sort()) {
    const evidence = audit.entries[code];
    const target = next.codes[code];
    if (!target) throw new Error(`fxHedged audit code ${code} not in canonical`);
    if (evidence.indexCode !== code) throw new Error(`fxHedged audit code mismatch: ${code}`);
    if (evidence.indexProvider !== target.indexProvider) throw new Error(`fxHedged audit provider mismatch: ${code}`);
    if (evidence.currency !== target.currency) throw new Error(`fxHedged audit currency mismatch: ${code}`);
    if (typeof evidence.fxHedged !== 'boolean') throw new Error(`fxHedged audit value must be boolean: ${code}`);
    verifyAuditFile(root, evidence.currencyEvidence, `${code}.currencyEvidence`);
    verifyAuditFile(root, evidence.methodology, `${code}.methodology`);
    for (const [index, supporting] of (evidence.supportingEvidence || []).entries()) {
      verifyAuditFile(root, supporting, `${code}.supportingEvidence[${index}]`);
    }
    const merged = {
      value: evidence.fxHedged,
      basis: evidence.basis,
      currency: evidence.currency,
      currencyEvidence: officialSourceView(evidence.currencyEvidence),
      methodology: officialSourceView(evidence.methodology),
      ...(Array.isArray(evidence.supportingEvidence) && evidence.supportingEvidence.length > 0
        ? { supportingEvidence: evidence.supportingEvidence.map(officialSourceView) }
        : {}),
      fxTermSearch: evidence.fxTermSearch,
      reasoning: evidence.reasoning,
      reviewedAt: evidence.reviewedAt,
      auditRef: `${auditSource}#${code}`,
    };
    target.fxHedged = evidence.fxHedged;
    target.fxHedgedEvidence = merged;
    if (!fxHedgedEvidenceValid(target)) {
      throw new Error(`fxHedged evidence rejected after merge: ${code}`);
    }
  }
  const fxHedgedCount = Object.values(next.codes).filter((entry) => typeof entry.fxHedged === 'boolean').length;
  next.summary = { ...(next.summary || {}), fxHedged: fxHedgedCount };
  next.rules = {
    ...(next.rules || {}),
    fxHedged: 'boolean only with explicit official boolean or auditable official index definition (official currency field + sample space + formula + zero FX/hedge terms in full methodology text); never inferred from name, code prefix, or ETF trading currency',
  };
  return next;
}

function revisionSourceView(source) {
  const view = {};
  for (const key of ['sourceKind', 'url', 'httpStatus', 'page', 'excerpt', 'fetchedAt', 'file', 'bytes', 'sha256']) {
    if (source[key] !== undefined) view[key] = source[key];
  }
  return view;
}

/**
 * Deterministically apply structured official methodology-revision evidence. Every
 * referenced raw file is re-hashed; a code whose official evidence carries no version
 * marker is never filled and stays MISSING in the generated map.
 */
export function mergeMethodologyRevisionEvidence(canonical, audit, root = ROOT, auditSource = REVISION_AUDIT_SOURCE) {
  if (!audit || typeof audit !== 'object' || !audit.entries || typeof audit.entries !== 'object') {
    throw new Error('methodology revision audit missing entries');
  }
  const next = structuredClone(canonical);
  next.codes = next.codes || {};
  for (const code of Object.keys(audit.entries).sort()) {
    const evidence = audit.entries[code];
    const target = next.codes[code];
    if (!target) throw new Error(`methodology revision audit code ${code} not in canonical`);
    if (!evidence || evidence.indexCode !== code) throw new Error(`methodology revision audit code mismatch: ${code}`);
    if (evidence.indexProvider !== target.indexProvider) throw new Error(`methodology revision audit provider mismatch: ${code}`);
    if (evidence.effectiveDateEvidence) {
      verifyAuditFile(root, evidence.effectiveDateEvidence, `${code}.effectiveDateEvidence`, 'methodology revision audit');
    }
    if (evidence.methodologyDocument) {
      verifyAuditFile(root, evidence.methodologyDocument, `${code}.methodologyDocument`, 'methodology revision audit');
    }
    if (!evidence.versionEvidence) continue;
    verifyAuditFile(root, evidence.versionEvidence, `${code}.versionEvidence`, 'methodology revision audit');
    const candidate = {
      ...target,
      methodologyVersion: evidence.methodologyVersion,
      methodologyRevisionEvidence: {
        value: evidence.methodologyVersion,
        version: evidence.versionEvidence.version,
        effectiveDate: evidence.effectiveDate,
        indexCode: code,
        indexFullName: target.indexFullName,
        source: revisionSourceView(evidence.versionEvidence),
        auditRef: `${auditSource}#${code}`,
      },
    };
    if (!revisionVersionEvidenceValid(candidate)) {
      throw new Error(`methodology revision evidence rejected: ${code}`);
    }
    next.codes[code] = candidate;
  }
  return next;
}

/** Compare generated output text; returns null when fresh or an error message. */
export function checkOutputFresh(actualText, expectedText) {
  const actual = String(actualText).replace(/\r\n?/g, '\n');
  if (actual !== expectedText) return 'REJECT: generated output is stale or hand-edited; run generator without --check';
  return null;
}

export function main(argv = process.argv, root = ROOT) {
  const check = argv.includes('--check');
  const merge = argv.includes('--merge-fxhedged');
  let canonical = readJsonAt(root, INDEX_SOURCE);
  const extraction = readJsonAt(root, FUND_SOURCE);
  if (canonical.summary?.denominator_unique_index_codes !== 498) {
    throw new Error('canonical denominator changed; refuse to generate');
  }
  if (extraction.denominator !== 1719) {
    throw new Error('fund extraction denominator changed; refuse to generate');
  }
  if (merge) {
    for (const source of FX_AUDIT_SOURCES) {
      canonical = mergeFxHedgedEvidence(canonical, readJsonAt(root, source), root, source);
    }
    if (!check) writeJsonAt(root, INDEX_SOURCE, canonical);
  }
  canonical = mergeMethodologyRevisionEvidence(
    canonical,
    readJsonAt(root, REVISION_AUDIT_SOURCE),
    root,
    REVISION_AUDIT_SOURCE,
  );
  const indexMap = buildIndexMap(canonical);
  const fundMap = buildFundMap(extraction);
  const expected = render(indexMap, fundMap);
  const target = path.join(root, OUTPUT);
  const stats = {
    indexCodes: Object.keys(indexMap).length,
    fundCodes: Object.keys(fundMap).length,
    returnTypes: Object.values(indexMap).filter((item) => item.returnType).length,
    fxHedged: Object.values(indexMap).filter((item) => typeof item.fxHedged === 'boolean').length,
    completeSixFields: Object.entries(indexMap).filter(([code, item]) => {
      const canonicalEntry = canonical.codes?.[code] || {};
      return Boolean(canonicalEntry.indexProvider && code && item.indexMethodologyVersion
        && item.returnType && item.returnType !== 'unknown' && item.currency
        && typeof item.fxHedged === 'boolean');
    }).length,
  };
  if (check) {
    const actual = readFileSync(target, 'utf8');
    const problem = checkOutputFresh(actual, expected);
    if (problem) {
      console.error(problem, JSON.stringify(stats));
      return 1;
    }
    console.log('PASS', OUTPUT, JSON.stringify(stats));
    return 0;
  }
  writeFileSync(target, expected, 'utf8');
  console.log('WROTE', OUTPUT, JSON.stringify(stats));
  return 0;
}

const isDirectRun = process.argv[1]
  && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isDirectRun) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
