import { describe, expect, it } from 'vitest';
import { toEastmoneyReconciliationSnapshot } from './eastmoney-reconciliation-adapter';

const input = {
  source: 'eastmoney-clist' as const,
  fetchedAt: '2026-12-07T01:02:03.000Z',
  rows: [
    { code: '510300', name: '沪深300ETF', exchange: 'SH' as const },
    { code: '159915', name: '创业板ETF', exchange: 'SZ' as const },
  ],
};

describe('toEastmoneyReconciliationSnapshot', () => {
  it('maps clist SH/SZ rows to SSE/SZSE without deriving source date from fetchedAt', () => {
    const result = toEastmoneyReconciliationSnapshot(input, '2026-12-04');
    expect(result).toEqual({
      sourceKey: 'EASTMONEY:clist',
      snapshotDate: '2026-12-04',
      rows: [
        { code: '510300', exchange: 'SSE', displayName: '沪深300ETF' },
        { code: '159915', exchange: 'SZSE', displayName: '创业板ETF' },
      ],
    });
    expect(result.snapshotDate).not.toBe(input.fetchedAt.slice(0, 10));
  });

  it('requires an explicit valid snapshot date', () => {
    expect(() => toEastmoneyReconciliationSnapshot(input, '2026-02-30')).toThrow('valid YYYY-MM-DD');
    expect(() => toEastmoneyReconciliationSnapshot(input, '')).toThrow('valid YYYY-MM-DD');
  });

  it('rejects invalid retrieval timestamps and unsupported source identifiers', () => {
    expect(() => toEastmoneyReconciliationSnapshot({ ...input, fetchedAt: 'not-a-date' }, '2026-12-04')).toThrow('valid timestamp');
    expect(() => toEastmoneyReconciliationSnapshot({ ...input, source: 'other' as never }, '2026-12-04')).toThrow('Unsupported');
  });

  it('rejects duplicate codes, malformed codes and blank names', () => {
    expect(() => toEastmoneyReconciliationSnapshot({ ...input, rows: [input.rows[0], input.rows[0]] }, '2026-12-04')).toThrow('Duplicate');
    expect(() => toEastmoneyReconciliationSnapshot({ ...input, rows: [{ ...input.rows[0], code: 'bad' }] }, '2026-12-04')).toThrow('Invalid Eastmoney ETF code');
    expect(() => toEastmoneyReconciliationSnapshot({ ...input, rows: [{ ...input.rows[0], name: '  ' }] }, '2026-12-04')).toThrow('missing a name');
  });
});
