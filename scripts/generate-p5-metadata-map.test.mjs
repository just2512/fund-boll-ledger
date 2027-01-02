import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FX_AUDIT_SOURCE,
  FX_AUDIT_SOURCE_20261231,
  INDEX_SOURCE,
  REVISION_AUDIT_SOURCE,
  ROOT,
  buildIndexMap,
  checkOutputFresh,
  fxHedgedEvidenceValid,
  mergeFxHedgedEvidence,
  mergeMethodologyRevisionEvidence,
  render,
  revisionVersionEvidenceValid,
} from './generate-p5-metadata-map.mjs';

function readJson(relativePath) {
  return JSON.parse(readFileSync(path.join(ROOT, relativePath), 'utf8'));
}

const canonical = readJson(INDEX_SOURCE);
const audit = readJson(FX_AUDIT_SOURCE);
const audit20261231 = readJson(FX_AUDIT_SOURCE_20261231);
const revisionAudit = readJson(REVISION_AUDIT_SOURCE);
const NEW_CODES = ['000009', '000021', '950580'];

describe('P5 generator fxHedged evidence gate', () => {
  it('accepts only complete auditable fxHedged evidence from canonical entries', () => {
    for (const code of ['000016', '000010', '000688']) {
      const entry = canonical.codes[code];
      expect(entry.fxHedged).toBe(false);
      expect(fxHedgedEvidenceValid(entry)).toBe(true);
    }
    expect(canonical.codes['399006'].fxHedged).toBeNull();
    expect(fxHedgedEvidenceValid(canonical.codes['399006'])).toBe(false);
  });

  it('rejects missing or malformed fxHedged evidence even when a boolean is present', () => {
    const base = structuredClone(canonical.codes['000016']);
    const broken = [
      { ...base, fxHedgedEvidence: undefined },
      { ...base, fxHedgedEvidence: 'no official boolean field' },
      { ...base, fxHedged: true },
      { ...base, fxHedgedEvidence: { ...base.fxHedgedEvidence, basis: 'guessed_from_name' } },
      { ...base, fxHedgedEvidence: { ...base.fxHedgedEvidence, currency: '港元' } },
      { ...base, fxHedgedEvidence: { ...base.fxHedgedEvidence, fxTermSearch: { ...base.fxHedgedEvidence.fxTermSearch, hits: 1 } } },
      { ...base, fxHedgedEvidence: { ...base.fxHedgedEvidence, fxTermSearch: { ...base.fxHedgedEvidence.fxTermSearch, terms: ['汇率'] } } },
      { ...base, fxHedgedEvidence: { ...base.fxHedgedEvidence, methodology: { ...base.fxHedgedEvidence.methodology, excerpt: 'no sample space word' } } },
      { ...base, fxHedgedEvidence: { ...base.fxHedgedEvidence, currencyEvidence: { ...base.fxHedgedEvidence.currencyEvidence, sha256: 'short' } } },
      { ...base, fxHedgedEvidence: { ...base.fxHedgedEvidence, methodology: { ...base.fxHedgedEvidence.methodology, sha256: 'f'.repeat(64) } } },
    ];
    for (const entry of broken) expect(fxHedgedEvidenceValid(entry)).toBe(false);

    // A bare boolean with no evidence must not reach the generated map.
    const noEvidence = buildIndexMap({ codes: {
      '000016': {
        indexProvider: 'CSI',
        currency: '人民币',
        currencyEvidence: 'official column',
        fxHedged: false,
      },
    } });
    expect(noEvidence['000016']).toBeDefined();
    expect(noEvidence['000016'].fxHedged).toBeUndefined();
  });

  it('buildIndexMap emits fxHedged=false for the three merged codes and keeps 399006 incomplete', () => {
    const map = buildIndexMap(canonical);
    for (const code of ['000016', '000010', '000688']) {
      expect(map[code]).toMatchObject({
        indexProvider: 'CSI',
        currency: '人民币',
        fxHedged: false,
        returnType: 'price_return',
      });
      expect(typeof map[code].indexMethodologyVersion).toBe('string');
    }
    expect(map['399006'].fxHedged).toBeUndefined();
    expect(map['399006'].currency).toBeUndefined();
    expect(map['399006'].indexMethodologyVersion).toBeUndefined();
  });

  it('deterministic merge updates canonical fxHedged fields and does not mutate the input', () => {
    const original = structuredClone(canonical);
    const mergedA = mergeFxHedgedEvidence(canonical, audit, ROOT);
    const mergedB = mergeFxHedgedEvidence(canonical, audit, ROOT);
    expect(mergedA).toEqual(mergedB);
    expect(canonical).toEqual(original);
    for (const code of ['000016', '000010', '000688']) {
      expect(mergedA.codes[code].fxHedged).toBe(false);
      expect(mergedA.codes[code].fxHedgedEvidence.value).toBe(false);
      expect(mergedA.codes[code].fxHedgedEvidence.auditRef).toContain(`fxhedged-audit-20261230/audit.json#${code}`);
    }
    expect(mergedA.summary.fxHedged).toBe(6);
    expect(mergedA.codes['399006'].fxHedged).toBeNull();
  });

  it('accepts the Batch32 000009/000021/950580 audit including methodologyFallback sha match', () => {
    for (const code of NEW_CODES) {
      const entry = canonical.codes[code];
      expect(entry.fxHedged).toBe(false);
      expect(fxHedgedEvidenceValid(entry)).toBe(true);
      expect(audit20261231.entries[code].indexCode).toBe(code);
    }
    expect(canonical.codes['000015'].fxHedged).toBeNull();

    // 950580 methodology URL is the official SSE fallback PDF; its sha lives on methodologyFallback.
    const base = canonical.codes['950580'];
    expect(base.methodology.error).toBeTruthy();
    expect(base.methodologyFallback.sha256).toBe(base.fxHedgedEvidence.methodology.sha256);
    const wrongFallback = structuredClone(base);
    wrongFallback.methodologyFallback.sha256 = 'f'.repeat(64);
    expect(fxHedgedEvidenceValid(wrongFallback)).toBe(false);
    const wrongDeclared = structuredClone(base);
    wrongDeclared.methodologyFallback.sha256 = 'f'.repeat(64);
    wrongDeclared.methodology = { ...wrongDeclared.methodology, sha256: 'e'.repeat(64) };
    expect(fxHedgedEvidenceValid(wrongDeclared)).toBe(false);

    const merged = mergeFxHedgedEvidence(canonical, audit20261231, ROOT, FX_AUDIT_SOURCE_20261231);
    for (const code of NEW_CODES) {
      expect(merged.codes[code].fxHedged).toBe(false);
      expect(merged.codes[code].fxHedgedEvidence.auditRef).toContain(`fxhedged-audit-20261231/audit.json#${code}`);
    }
    expect(merged.summary.fxHedged).toBe(6);
  });

  it('merge verifies raw evidence bytes/sha256 and canonical identity before writing', () => {
    const tamperedBytes = structuredClone(audit);
    tamperedBytes.entries['000016'].methodology.bytes += 1;
    expect(() => mergeFxHedgedEvidence(canonical, tamperedBytes, ROOT)).toThrow(/bytes mismatch/);

    const tamperedSha = structuredClone(audit);
    tamperedSha.entries['000016'].methodology.sha256 = '0'.repeat(64);
    expect(() => mergeFxHedgedEvidence(canonical, tamperedSha, ROOT)).toThrow(/sha256 mismatch/);

    const wrongProvider = structuredClone(audit);
    wrongProvider.entries['000016'].indexProvider = 'CNI';
    expect(() => mergeFxHedgedEvidence(canonical, wrongProvider, ROOT)).toThrow(/provider mismatch/);

    const wrongCurrency = structuredClone(audit);
    wrongCurrency.entries['000016'].currency = '美元';
    expect(() => mergeFxHedgedEvidence(canonical, wrongCurrency, ROOT)).toThrow(/currency mismatch/);

    const tamperedNew = structuredClone(audit20261231);
    tamperedNew.entries['000009'].methodology.sha256 = '0'.repeat(64);
    expect(() => mergeFxHedgedEvidence(canonical, tamperedNew, ROOT, FX_AUDIT_SOURCE_20261231)).toThrow(/sha256 mismatch/);

    const missingEntry = structuredClone(audit20261231);
    delete missingEntry.entries['000021'];
    missingEntry.entries['999999'] = { ...structuredClone(audit20261231.entries['000021']), indexCode: '999999' };
    expect(() => mergeFxHedgedEvidence(canonical, missingEntry, ROOT, FX_AUDIT_SOURCE_20261231)).toThrow(/not in canonical/);
  });
});

describe('P5 generator official methodology revision evidence gate (399006)', () => {
  const FIXTURE_TEXT = '关于修订创业板指数编制方案的公告\n指数代码：399006\n本次修订采用版本号V2.0，修订于2026 年12 月14 日定期调整时生效。\n';

  function fixtureAudit(text = FIXTURE_TEXT, entryOverrides = {}, file = 'notice.txt') {
    const buffer = Buffer.from(text, 'utf8');
    const baseEntry = {
      indexCode: '399006',
      indexProvider: 'CNI',
      methodologyVersion: '版本号V2.0',
      effectiveDate: '2026-12-14',
      versionEvidence: {
        sourceKind: 'official_announcement_pdf',
        url: 'https://www.cnindex.com.cn/zh_information/notices_news/2026/202611/fixture.pdf',
        httpStatus: 200,
        page: 1,
        version: '版本号V2.0',
        excerpt: '本次修订采用版本号V2.0，修订于2026 年12 月14 日定期调整时生效。指数代码：399006',
        fetchedAt: '2027-01-01',
        file,
        bytes: buffer.length,
        sha256: createHash('sha256').update(buffer).digest('hex'),
      },
    };
    return { entries: { '399006': { ...baseEntry, ...entryOverrides } } };
  }

  function withTempRoot(fn) {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'p5-revision-audit-'));
    try {
      writeFileSync(path.join(dir, 'notice.txt'), FIXTURE_TEXT, 'utf8');
      return fn(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('399006 official evidence has no version marker: audit verifies raw bytes and leaves the field MISSING', () => {
    const entry = revisionAudit.entries['399006'];
    expect(entry.indexCode).toBe('399006');
    expect(entry.indexProvider).toBe('CNI');
    expect(entry.methodologyVersion).toBeNull();
    expect(entry.versionEvidence).toBeNull();
    expect(entry.effectiveDate).toBe('2026-12-14');
    expect(entry.effectiveDateEvidence.excerpt).toContain('生效');
    expect(entry.methodologyDocument.versionMarker).toBeNull();
    expect(entry.methodologyDocument.versionTermSearch.hits).toBe(0);

    const merged = mergeMethodologyRevisionEvidence(canonical, revisionAudit, ROOT, REVISION_AUDIT_SOURCE);
    expect(merged).toEqual(canonical);
    expect(merged.codes['399006'].methodologyVersion).toBeNull();
    const map = buildIndexMap(merged);
    expect(map['399006']).toEqual({ indexProvider: 'CNI', returnType: 'price_return' });
    expect(revisionVersionEvidenceValid(canonical.codes['399006'])).toBe(false);
    expect(canonical.codes['399006'].currency).toBeNull();
    expect(canonical.codes['399006'].fxHedged).toBeNull();
  });

  it('accepts a byte-verified official excerpt that literally contains version marker, effective date and index identity', () => {
    withTempRoot((dir) => {
      const original = structuredClone(canonical);
      const merged = mergeMethodologyRevisionEvidence(canonical, fixtureAudit(), dir, 'fixture-revision');
      expect(canonical).toEqual(original);
      expect(merged.codes['399006'].methodologyVersion).toBe('版本号V2.0');
      expect(merged.codes['399006'].methodologyRevisionEvidence.source.file).toBe('notice.txt');
      expect(merged.codes['399006'].methodologyRevisionEvidence.auditRef).toBe('fixture-revision#399006');
      expect(revisionVersionEvidenceValid(merged.codes['399006'])).toBe(true);
      const map = buildIndexMap(merged);
      expect(map['399006']).toMatchObject({
        indexProvider: 'CNI',
        indexMethodologyVersion: '版本号V2.0',
        returnType: 'price_return',
      });
      expect(map['399006'].currency).toBeUndefined();
      expect(map['399006'].fxHedged).toBeUndefined();
    });
  });

  it('rejects forged, empty, name-only, date-only and identity-less revision evidence', () => {
    withTempRoot((dir) => {
      // Excerpt body does not contain the claimed version marker.
      const forged = fixtureAudit(FIXTURE_TEXT, {
        methodologyVersion: '版本号V2.0',
        versionEvidence: { ...fixtureAudit().entries['399006'].versionEvidence, version: '版本号V2.0', excerpt: '本次修订采用版本号V2.0，修订于2026 年12 月14 日定期调整时生效。指数代码：399006'.replace('V2.0', 'V1.9') },
      });
      expect(() => mergeMethodologyRevisionEvidence(canonical, forged, dir)).toThrow(/rejected/);

      // Evidence present but version value empty/null.
      const empty = fixtureAudit(FIXTURE_TEXT, { methodologyVersion: null });
      expect(() => mergeMethodologyRevisionEvidence(canonical, empty, dir)).toThrow(/rejected/);

      // Excerpt omits the effective date wording.
      const noDate = fixtureAudit(FIXTURE_TEXT, {
        versionEvidence: { ...fixtureAudit().entries['399006'].versionEvidence, excerpt: '版本号V2.0 指数代码：399006' },
      });
      expect(() => mergeMethodologyRevisionEvidence(canonical, noDate, dir)).toThrow(/rejected/);

      // Excerpt omits the index identifier.
      const noIdentity = fixtureAudit(FIXTURE_TEXT, {
        versionEvidence: { ...fixtureAudit().entries['399006'].versionEvidence, excerpt: '版本号V2.0 修订于2026 年12 月14 日定期调整时生效。' },
      });
      expect(() => mergeMethodologyRevisionEvidence(canonical, noIdentity, dir)).toThrow(/rejected/);

      // Name-only "version" never qualifies, even with a matching excerpt.
      const nameOnly = [
        '创业板指数',
      ].map((name) => ({
        methodologyVersion: name,
        methodologyRevisionEvidence: {
          value: name,
          version: name,
          effectiveDate: '2026-12-14',
          indexCode: '399006',
          indexFullName: '创业板指数',
          source: {
            ...fixtureAudit().entries['399006'].versionEvidence,
            excerpt: `${name} 2026年12月14日生效 指数代码：399006`,
          },
        },
      }));
      for (const entry of nameOnly) expect(revisionVersionEvidenceValid(entry)).toBe(false);

      // Missing SHA-256 or forged hash in version evidence.
      const missingSha = fixtureAudit(FIXTURE_TEXT, {
        versionEvidence: { ...fixtureAudit().entries['399006'].versionEvidence, sha256: 'short' },
      });
      expect(() => mergeMethodologyRevisionEvidence(canonical, missingSha, dir)).toThrow(/missing bytes\/sha256/);
      const wrongSha = fixtureAudit(FIXTURE_TEXT, {
        versionEvidence: { ...fixtureAudit().entries['399006'].versionEvidence, sha256: '0'.repeat(64) },
      });
      expect(() => mergeMethodologyRevisionEvidence(canonical, wrongSha, dir)).toThrow(/sha256 mismatch/);
      const wrongBytes = fixtureAudit(FIXTURE_TEXT, {
        versionEvidence: { ...fixtureAudit().entries['399006'].versionEvidence, bytes: 1 },
      });
      expect(() => mergeMethodologyRevisionEvidence(canonical, wrongBytes, dir)).toThrow(/bytes mismatch/);

      // Hand-built entry without auditable source fields never reaches the map.
      const headerOnly = {
        indexProvider: 'CNI',
        currency: '人民币',
        currencyEvidence: 'official column',
        methodologyVersion: '版本号V2.0',
        methodologyRevisionEvidence: { value: '版本号V2.0', version: '版本号V2.0', effectiveDate: '2026-12-14', indexCode: '399006' },
      };
      expect(buildIndexMap({ codes: { '399006': headerOnly } })['399006'].indexMethodologyVersion).toBeUndefined();
    });
  });

  it('verifies the real 399006 audit raw files and identity before merging', () => {
    const tamperedBytes = structuredClone(revisionAudit);
    tamperedBytes.entries['399006'].effectiveDateEvidence.bytes += 1;
    expect(() => mergeMethodologyRevisionEvidence(canonical, tamperedBytes, ROOT)).toThrow(/bytes mismatch/);

    const tamperedSha = structuredClone(revisionAudit);
    tamperedSha.entries['399006'].methodologyDocument.sha256 = '0'.repeat(64);
    expect(() => mergeMethodologyRevisionEvidence(canonical, tamperedSha, ROOT)).toThrow(/sha256 mismatch/);

    const wrongProvider = structuredClone(revisionAudit);
    wrongProvider.entries['399006'].indexProvider = 'CSI';
    expect(() => mergeMethodologyRevisionEvidence(canonical, wrongProvider, ROOT)).toThrow(/provider mismatch/);

    const missingEntry = structuredClone(revisionAudit);
    delete missingEntry.entries['399006'];
    missingEntry.entries['999999'] = { ...structuredClone(revisionAudit.entries['399006']), indexCode: '999999' };
    expect(() => mergeMethodologyRevisionEvidence(canonical, missingEntry, ROOT)).toThrow(/not in canonical/);
  });
});

describe('P5 generator --check guards generated output', () => {
  it('detects hand-edited generated output text', () => {
    const expected = render(buildIndexMap(canonical), {});
    expect(checkOutputFresh(expected, expected)).toBeNull();
    expect(checkOutputFresh(expected.replace(/\r\n?/g, '\n'), expected)).toBeNull();
    expect(checkOutputFresh(`${expected}\n// hand edit`, expected)).toMatch(/stale|hand-edited/);
    expect(checkOutputFresh(expected.replace('"fxHedged": false', '"fxHedged": true'), expected)).toMatch(/stale|hand-edited/);
  });

  it('actual repository generator --check passes', () => {
    const output = execFileSync(process.execPath, ['scripts/generate-p5-metadata-map.mjs', '--check'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    expect(output).toContain('PASS');
    expect(output).toContain('"fxHedged":6');
    expect(output).toContain('"completeSixFields":6');
  });
});
