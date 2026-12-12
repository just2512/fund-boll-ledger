import { describe, expect, it } from 'vitest';
import { normalizeSzseEtfRow, type OfficialEtfListing } from './official-universe';
import {
  mergeSzseIndexSupplement,
  parseSzseIndexLink,
  validateSzseIndexSupplementCache,
} from './szse-index-supplement';

function szseRow(overrides: Record<string, unknown> = {}): OfficialEtfListing {
  return normalizeSzseEtfRow({
    sys_key: "<a href='https://fund.szse.cn/marketdata/trade/index.html?code=159915'><u>159915</u></a>",
    jjjcurl: "<a href='https://fund.szse.cn/disclosurelist/index.html?stock=159915'><u>创业板ETF</u></a>",
    jjlb: 'ETF',
    tzlb: '股票基金',
    ssrq: '2011-05-25',
    glrmc: '测试基金管理有限公司',
    dqgm: '',
    zxjjjz: '',
    ...overrides,
  });
}

describe('parseSzseIndexLink', () => {
  it('parses a bare six-digit index code', () => {
    expect(parseSzseIndexLink('970081 ')).toEqual({ indexCode: '970081' });
  });

  it('parses an index code followed by a name', () => {
    expect(parseSzseIndexLink('399365 中证畜牧')).toEqual({ indexCode: '399365', indexName: '中证畜牧' });
  });

  it('parses non-six-digit official codes without dropping them', () => {
    expect(parseSzseIndexLink('H30269')).toEqual({ indexCode: 'H30269' });
    expect(parseSzseIndexLink('CN5082')).toEqual({ indexCode: 'CN5082' });
    expect(parseSzseIndexLink('HSI')).toEqual({ indexCode: 'HSI' });
  });

  it('returns null for empty, whitespace or malformed values without throwing', () => {
    for (const value of ['', '   ', ' ', null, undefined, '<b></b>', '399365-abc', '!']) {
      expect(parseSzseIndexLink(value as string)).toBeNull();
    }
  });

  it('collapses extra whitespace between the code and the name', () => {
    expect(parseSzseIndexLink(' 399365   中证畜牧 ')).toEqual({ indexCode: '399365', indexName: '中证畜牧' });
  });
});

describe('validateSzseIndexSupplementCache', () => {
  const valid = {
    schemaVersion: 1,
    sourceSnapshotDate: '2026-12-11',
    fetchedAt: '2026-12-11T01:00:00.000Z',
    entries: [
      { code: '159915', indexCode: '399006', indexName: '创业板指数' },
      { code: '159920', indexCode: 'HSI' },
    ],
  };

  it('accepts a well-formed cache record', () => {
    expect(validateSzseIndexSupplementCache(valid, '2026-12-11')?.entries).toHaveLength(2);
  });

  it('rejects a record whose source date does not match the primary snapshot', () => {
    expect(validateSzseIndexSupplementCache(valid, '2026-12-10')).toBeNull();
  });

  it('rejects duplicate ETF codes and malformed index codes', () => {
    expect(validateSzseIndexSupplementCache({
      ...valid, entries: [{ code: '159915', indexCode: '399006' }, { code: '159915', indexCode: '399006' }],
    })).toBeNull();
    expect(validateSzseIndexSupplementCache({
      ...valid, entries: [{ code: '159915', indexCode: 'BAD CODE' }],
    })).toBeNull();
  });

  it('rejects wrong schema versions, missing dates and non-array entries', () => {
    expect(validateSzseIndexSupplementCache({ ...valid, schemaVersion: 2 })).toBeNull();
    expect(validateSzseIndexSupplementCache({ ...valid, sourceSnapshotDate: '2026-13-01' })).toBeNull();
    expect(validateSzseIndexSupplementCache({ ...valid, entries: {} })).toBeNull();
    expect(validateSzseIndexSupplementCache(null)).toBeNull();
  });
});

describe('mergeSzseIndexSupplement', () => {
  it('fills only indexCode / indexName and keeps every primary field intact', () => {
    const row = szseRow();
    const merged = mergeSzseIndexSupplement([row], [{ code: '159915', indexCode: '399006', indexName: '创业板指数' }]);
    expect(merged.mapped).toBe(1);
    expect(merged.missing).toBe(0);
    const after = merged.rows[0];
    expect(after.benchmark.indexCode).toBe('399006');
    expect(after.benchmark.indexName).toBe('创业板指数');
    expect(after.shortName).toBe(row.shortName);
    expect(after.listingDate).toBe(row.listingDate);
    expect(after.categoryLabel).toBe(row.categoryLabel);
    expect(after.sourceEvidence).toEqual(row.sourceEvidence);
    expect(after.raw).toBe(row.raw);
    // Only the benchmark sub-object changes.
    expect(row.benchmark.indexCode).toBeNull();
  });

  it('does not overwrite an existing index code', () => {
    const row = { ...szseRow(), benchmark: { ...szseRow().benchmark, indexCode: '399001', indexName: '原有指数' } };
    const merged = mergeSzseIndexSupplement([row], [{ code: '159915', indexCode: '399006' }]);
    expect(merged.rows[0].benchmark.indexCode).toBe('399001');
    expect(merged.mapped).toBe(1);
  });

  it('counts rows without a supplement entry as missing and leaves them untouched', () => {
    const row = szseRow();
    const merged = mergeSzseIndexSupplement([row], []);
    expect(merged.missing).toBe(1);
    expect(merged.rows[0]).toBe(row);
  });

  it('leaves SSE rows untouched', () => {
    const sse = { ...szseRow(), exchange: 'SSE' as const, benchmark: { ...szseRow().benchmark, indexCode: '000300' } };
    const merged = mergeSzseIndexSupplement([sse], [{ code: '159915', indexCode: '399006' }]);
    expect(merged.rows[0]).toBe(sse);
    expect(merged.missing).toBe(0);
  });
});
