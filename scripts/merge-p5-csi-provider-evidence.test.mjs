import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { mergeCsiProviderEvidence } from './merge-p5-csi-provider-evidence.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(ROOT, file));
const canonical = JSON.parse(read('docs/evidence/p5-index-provider/field-completion/coverage_completion.json'));
const audit = JSON.parse(read('docs/evidence/p5-index-provider/unresolved-provider-66-audit-20261218/audit.json'));
const raw = Object.fromEntries(['930915', '930975', '931455'].map((code) => [
  code,
  read(`docs/evidence/p5-index-provider/unresolved-provider-66-audit-20261218/raw/csi_basic_info_${code}.json`),
]));

describe('merge-p5-csi-provider-evidence', () => {
  it('is idempotent on the deterministic 3-candidate CSI integration', () => {
    const result = mergeCsiProviderEvidence(canonical, audit, raw);
    expect(result.candidateCount).toBe(3);
    expect(result.newlyMerged).toBe(0);
    expect(result.resolved).toBe(435);
    expect(result.unresolved).toBe(63);
    expect(result.next.summary.provider_resolved).toBe(435);
    expect(result.next.summary.provider_unresolved).toBe(63);
  });

  it('restores exactly one removed candidate without touching other records or fields', () => {
    const code = '930915';
    const base = structuredClone(canonical);
    base.codes[code].indexProvider = null;
    base.codes[code].indexFullName = null;
    delete base.codes[code].providerEvidence;
    const result = mergeCsiProviderEvidence(base, audit, raw);
    expect(result.newlyMerged).toBe(1);
    expect(result.next.codes[code]).toEqual(canonical.codes[code]);
    for (const other of Object.keys(canonical.codes)) {
      if (other === code) continue;
      expect(result.next.codes[other]).toEqual(canonical.codes[other]);
    }
  });

  it('rejects duplicate candidate codes', () => {
    const mutated = structuredClone(audit);
    mutated.candidates[1] = structuredClone(mutated.candidates[0]);
    expect(() => mergeCsiProviderEvidence(canonical, mutated, raw)).toThrow(/Duplicate candidate code/);
  });

  it('rejects an unexpected candidate code', () => {
    const mutated = structuredClone(audit);
    mutated.candidates[0].indexCode = '999999';
    expect(() => mergeCsiProviderEvidence(canonical, mutated, raw)).toThrow(/Unexpected candidate code/);
  });

  it('rejects raw SHA256 mismatch', () => {
    const bad = { ...raw, 930915: Buffer.from('tampered') };
    expect(() => mergeCsiProviderEvidence(canonical, audit, bad)).toThrow(/SHA256|bytes mismatch/);
  });

  it('rejects canonical full-name overwrite when provider is already non-null', () => {
    const mutated = structuredClone(canonical);
    mutated.codes['930915'].indexProvider = 'Other';
    expect(() => mergeCsiProviderEvidence(mutated, audit, raw)).toThrow(/Refuse to overwrite existing provider/);
  });
});
