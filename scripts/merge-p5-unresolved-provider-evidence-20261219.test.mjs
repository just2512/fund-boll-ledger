import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  loadRawEvidence,
  mergeUnresolvedProviderEvidence
} from './merge-p5-unresolved-provider-evidence-20261219.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (file) => JSON.parse(readFileSync(path.join(ROOT, file), 'utf8'));
const canonical = readJson('docs/evidence/p5-index-provider/field-completion/coverage_completion.json');
const audit = readJson('docs/evidence/p5-index-provider/unresolved-provider-46-audit-20261219/audit.json');
const raw = loadRawEvidence(audit, ROOT);

describe('merge-p5-unresolved-provider-evidence-20261219', () => {
  it('is idempotent on the deterministic 13-candidate integration', () => {
    const result = mergeUnresolvedProviderEvidence(canonical, audit, raw);
    expect(result.candidateCount).toBe(13);
    expect(result.newlyMerged).toBe(0);
    expect(result.resolved).toBe(465);
    expect(result.unresolved).toBe(33);
    expect(result.next.summary.provider_resolved).toBe(465);
    expect(result.next.summary.provider_unresolved).toBe(33);
    expect(result.next.summary.denominator_unique_index_codes).toBe(498);
  });

  it('restores a removed ChinaBond candidate without touching other records or fields', () => {
    const code = 'CBA08201';
    const base = structuredClone(canonical);
    base.codes[code].indexProvider = null;
    base.codes[code].indexFullName = null;
    delete base.codes[code].providerEvidence;
    const result = mergeUnresolvedProviderEvidence(base, audit, raw);
    expect(result.newlyMerged).toBe(1);
    expect(result.next.codes[code]).toEqual(canonical.codes[code]);
    expect(result.next.codes[code].indexProvider).toBe('ChinaBond Pricing Center Co., Ltd.');
    expect(result.next.codes[code].indexFullName).toBe('中债-7-10年政策性金融债指数');
    expect(result.next.codes[code].providerEvidence.identityExcerpt).toBe('中债-7-10年政策性金融债指数；财富指数代码：CBA08201');
    for (const other of Object.keys(canonical.codes)) {
      if (other === code) continue;
      expect(result.next.codes[other]).toEqual(canonical.codes[other]);
    }
  });

  it('restores a removed Hang Seng candidate and preserves official bilingual names', () => {
    const code = 'HSSCPB';
    const base = structuredClone(canonical);
    base.codes[code].indexProvider = null;
    base.codes[code].indexFullName = null;
    delete base.codes[code].providerEvidence;
    const result = mergeUnresolvedProviderEvidence(base, audit, raw);
    expect(result.newlyMerged).toBe(1);
    expect(result.next.codes[code]).toEqual(canonical.codes[code]);
    expect(result.next.codes[code].indexFullName).toBe('恒生港股通創新藥精選指數');
    expect(result.next.codes[code].providerEvidence.identityExcerpt)
      .toContain('Hang Seng SCHK Innovative Drug Select Index (HSSCPB); 恒生港股通創新藥精選指數');
  });

  it('preserves candidate non-merged fields instead of rewriting them', () => {
    const base = structuredClone(canonical);
    base.codes.CBA08201.returnType = 'price_return';
    base.codes.HSBIO.currency = '港幣';
    const result = mergeUnresolvedProviderEvidence(base, audit, raw);
    expect(result.next.codes.CBA08201.returnType).toBe('price_return');
    expect(result.next.codes.HSBIO.currency).toBe('港幣');
  });

  it('rejects duplicate candidate codes', () => {
    const mutated = structuredClone(audit);
    mutated.candidates[1] = structuredClone(mutated.candidates[0]);
    expect(() => mergeUnresolvedProviderEvidence(canonical, mutated, raw)).toThrow(/Duplicate candidate code/);
  });

  it('rejects an unexpected candidate code', () => {
    const mutated = structuredClone(audit);
    mutated.candidates[0].indexCode = '999999';
    expect(() => mergeUnresolvedProviderEvidence(canonical, mutated, raw)).toThrow(/Unexpected candidate code/);
  });

  it('rejects raw PDF SHA256 mismatch', () => {
    const bad = { ...raw };
    bad[audit.candidates[0].rawPath] = Buffer.from('tampered');
    expect(() => mergeUnresolvedProviderEvidence(canonical, audit, bad)).toThrow(/Raw PDF SHA256 mismatch|Raw document is not PDF|Raw PDF bytes mismatch/);
  });

  it('rejects a non-200 official document', () => {
    const mutated = structuredClone(audit);
    mutated.candidates[0].http = 403;
    expect(() => mergeUnresolvedProviderEvidence(canonical, mutated, raw)).toThrow(/Official document not HTTP 200/);
  });

  it('rejects wrong candidate provider identity', () => {
    const mutated = structuredClone(audit);
    mutated.candidates.find((entry) => entry.indexCode === 'HSBIO').provider = 'Other';
    expect(() => mergeUnresolvedProviderEvidence(canonical, mutated, raw)).toThrow(/Candidate provider mismatch/);
  });

  it('rejects canonical provider overwrite conflict', () => {
    const mutated = structuredClone(canonical);
    mutated.codes.CBA08201.indexProvider = 'Other';
    expect(() => mergeUnresolvedProviderEvidence(mutated, audit, raw)).toThrow(/Refuse to overwrite existing provider/);
  });

  it('rejects an official document official-name mismatch', () => {
    const mutated = structuredClone(audit);
    mutated.candidates.find((entry) => entry.indexCode === 'HSBIO').officialNameEn = 'Wrong Index Name';
    expect(() => mergeUnresolvedProviderEvidence(canonical, mutated, raw)).toThrow(/HSI English name mismatch/);
  });

  it('restores a removed SGX candidate from official per-index JSON', () => {
    const code = 'ASIATECN';
    const base = structuredClone(canonical);
    base.codes[code].indexProvider = null;
    base.codes[code].indexFullName = null;
    delete base.codes[code].providerEvidence;
    const result = mergeUnresolvedProviderEvidence(base, audit, raw);
    expect(result.newlyMerged).toBe(1);
    expect(result.next.codes[code]).toEqual(canonical.codes[code]);
    expect(result.next.codes[code].indexProvider).toBe('Singapore Exchange Ltd');
    expect(result.next.codes[code].indexFullName).toBe('iEdge SE ASIA+ TECH Index(Net Total Return)');
  });

  it('restores removed SGE and HSI-catalogue candidates', () => {
    const base = structuredClone(canonical);
    for (const code of ['SHAU', 'HSFML25']) {
      base.codes[code].indexProvider = null;
      base.codes[code].indexFullName = null;
      delete base.codes[code].providerEvidence;
    }
    const result = mergeUnresolvedProviderEvidence(base, audit, raw);
    expect(result.newlyMerged).toBe(2);
    expect(result.next.codes.SHAU).toEqual(canonical.codes.SHAU);
    expect(result.next.codes.HSFML25).toEqual(canonical.codes.HSFML25);
    expect(result.next.codes.SHAU.indexProvider).toBe('Shanghai Gold Exchange');
    expect(result.next.codes.SHAU.indexFullName).toBe('上海金集中定价合约');
    expect(result.next.codes.HSFML25.indexProvider).toBe('Hang Seng Indexes Company Limited');
    expect(result.next.codes.HSFML25.indexFullName).toBe('恒生中國(香港上市)30指數');
  });

  it('rejects SGX per-index API name mismatch in raw JSON', () => {
    const bad = { ...raw };
    const mutatedAudit = structuredClone(audit);
    const candidate = mutatedAudit.candidates.find((entry) => entry.indexCode === 'ASIATECN');
    candidate.officialName = 'Wrong Index Name';
    expect(() => mergeUnresolvedProviderEvidence(canonical, mutatedAudit, bad)).toThrow(/SGX official name mismatch/);
  });
});
