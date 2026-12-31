import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FX_AUDIT_SOURCE,
  FX_AUDIT_SOURCE_20261231,
  INDEX_SOURCE,
  ROOT,
  buildIndexMap,
  checkOutputFresh,
  fxHedgedEvidenceValid,
  mergeFxHedgedEvidence,
  render,
} from './generate-p5-metadata-map.mjs';

function readJson(relativePath) {
  return JSON.parse(readFileSync(path.join(ROOT, relativePath), 'utf8'));
}

const canonical = readJson(INDEX_SOURCE);
const audit = readJson(FX_AUDIT_SOURCE);
const audit20261231 = readJson(FX_AUDIT_SOURCE_20261231);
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
