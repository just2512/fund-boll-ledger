import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { mergeCniReturntypeEvidence } from './merge-p5-cni-returntype-evidence.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(ROOT, file));
const canonical = JSON.parse(read('docs/evidence/p5-index-provider/field-completion/coverage_completion.json'));
const audit = JSON.parse(read('docs/evidence/p5-index-provider/returntype-official-name-audit-20261218b/audit.json'));
const xls = read('docs/evidence/p5-index-provider/raw/cnindex_index_master_list_20261204.xls');
const priceCodes = audit.candidates.filter((c) => c.returnType === 'price_return').map((c) => c.indexCode);

describe('merge-p5-cni-returntype-evidence', () => {
  it('is idempotent on the deterministic 67-candidate merge', () => {
    const result = mergeCniReturntypeEvidence(canonical, audit, xls);
    expect(result.candidateCount).toBe(67);
    expect(new Set(priceCodes).size).toBe(67);
    expect(result.newlyMerged).toBe(0);
    expect(result.resolved).toBe(127);
    expect(result.priceReturn).toBe(126);
    expect(result.totalReturn).toBe(1);
    expect(result.missing).toBe(371);
    expect(result.next.summary.returnType).toBe(127);
  });

  it('restores exactly one removed candidate without touching other records', () => {
    const code = '399001';
    const base = structuredClone(canonical);
    base.codes[code].returnType = null;
    delete base.codes[code].returnTypeEvidence;
    const result = mergeCniReturntypeEvidence(base, audit, xls);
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
    expect(() => mergeCniReturntypeEvidence(canonical, mutated, xls)).toThrow(/Duplicate or empty candidate code/);
  });

  it('rejects merging when excluded 399102/921128/921130 are already populated', () => {
    for (const code of ['399102', '921128', '921130']) {
      const mutated = structuredClone(canonical);
      mutated.codes[code].returnType = 'price_return';
      expect(() => mergeCniReturntypeEvidence(mutated, audit, xls)).toThrow(/Excluded code must remain MISSING/);
    }
  });

  it('rejects a candidate code outside canonical', () => {
    const mutated = structuredClone(audit);
    const candidate = mutated.candidates.find((c) => c.returnType === 'price_return');
    candidate.indexCode = '999999';
    candidate.evidence.officialCode = '999999';
    const statusRow = mutated.codes.find((r) => r.indexCode === '399001' && r.status === 'CANDIDATE_PRICE_RETURN');
    statusRow.indexCode = '999999';
    expect(() => mergeCniReturntypeEvidence(canonical, mutated, xls)).toThrow(/outside canonical/);
  });

  it('rejects a candidate whose official full name does not match canonical', () => {
    const mutated = structuredClone(audit);
    const candidate = mutated.candidates.find((c) => c.returnType === 'price_return');
    candidate.evidence.officialFullName = 'tampered name';
    expect(() => mergeCniReturntypeEvidence(canonical, mutated, xls)).toThrow(/full-name mismatch/);
  });
});
