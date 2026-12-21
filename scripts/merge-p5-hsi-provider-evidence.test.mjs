import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { mergeHsiProviderEvidence } from './merge-p5-hsi-provider-evidence.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (file) => JSON.parse(readFileSync(path.join(ROOT, file), 'utf8'));
const canonical = readJson('docs/evidence/p5-index-provider/field-completion/coverage_completion.json');
const audit = readJson('docs/evidence/p5-index-provider/hsi-provider-audit-20261218/audit.json');
const verification = readJson('docs/evidence/p5-index-provider/hsi-provider-audit-20261218/verification.json');

describe('merge-p5-hsi-provider-evidence', () => {
  it('is idempotent on the deterministic 17-candidate HSI integration', () => {
    const result = mergeHsiProviderEvidence(canonical, audit, verification);
    expect(result.candidateCount).toBe(17);
    expect(result.newlyMerged).toBe(0);
    expect(result.resolved).toBe(465);
    expect(result.unresolved).toBe(33);
    expect(result.next.summary.provider_resolved).toBe(465);
    expect(result.next.summary.provider_unresolved).toBe(33);
    expect(result.next.summary.denominator_unique_index_codes).toBe(498);
  });

  it('restores exactly one removed candidate without touching other records or forbidden fields', () => {
    const code = 'HSSSHID';
    const base = structuredClone(canonical);
    base.codes[code].indexProvider = null;
    base.codes[code].indexFullName = null;
    delete base.codes[code].providerEvidence;
    const result = mergeHsiProviderEvidence(base, audit, verification);
    expect(result.newlyMerged).toBe(1);
    expect(result.next.codes[code]).toEqual(canonical.codes[code]);
    expect(result.next.codes[code].indexFullName).toBe('恒生滬深港創新藥精選50指數');
    expect(result.next.codes[code].providerEvidence.identityExcerpt)
      .toContain('Hang Seng Shanghai-Shenzhen-Hong Kong Innovative Drug Select 50 Index (HSSSHID)');
    for (const other of Object.keys(canonical.codes)) {
      if (other === code) continue;
      expect(result.next.codes[other]).toEqual(canonical.codes[other]);
    }
  });

  it('preserves a candidate non-merged field instead of rewriting it', () => {
    const base = structuredClone(canonical);
    base.codes.HSCAUPG.returnType = 'price_return';
    const result = mergeHsiProviderEvidence(base, audit, verification);
    expect(result.next.codes.HSCAUPG.returnType).toBe('price_return');
  });

  it('rejects duplicate candidate codes', () => {
    const mutated = structuredClone(audit);
    mutated.supplementalCandidates[1] = structuredClone(mutated.supplementalCandidates[0]);
    expect(() => mergeHsiProviderEvidence(canonical, mutated, verification)).toThrow(/Duplicate candidate code/);
  });

  it('rejects an unexpected candidate code', () => {
    const mutated = structuredClone(audit);
    mutated.supplementalCandidates[0].indexCode = '999999';
    expect(() => mergeHsiProviderEvidence(canonical, mutated, verification)).toThrow(/Unexpected candidate code/);
  });

  it('rejects independent verification SHA256 mismatch', () => {
    const mutated = structuredClone(verification);
    mutated.records.HSCAUPG.en.sha256 = '0'.repeat(64);
    expect(() => mergeHsiProviderEvidence(canonical, audit, mutated)).toThrow(/Independent en SHA256 does not match audit/);
  });

  it('rejects a non-200 official Chinese factsheet verification', () => {
    const mutated = structuredClone(verification);
    mutated.records.HSCGSI.zh.http = 403;
    expect(() => mergeHsiProviderEvidence(canonical, audit, mutated)).toThrow(/Official zh factsheet not HTTP 200/);
  });

  it('rejects canonical provider overwrite conflict', () => {
    const mutated = structuredClone(canonical);
    mutated.codes.HSCAUPG.indexProvider = 'Other';
    expect(() => mergeHsiProviderEvidence(mutated, audit, verification)).toThrow(/Refuse to overwrite existing provider/);
  });
});
