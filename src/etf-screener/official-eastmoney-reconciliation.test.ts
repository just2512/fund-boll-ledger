import { describe, expect, it } from 'vitest';
import {
  reconcileOfficialWithEastmoney,
  type EastmoneyReconciliationRow,
  type OfficialReconciliationRow,
} from './official-eastmoney-reconciliation';

const official = (overrides: Partial<OfficialReconciliationRow> = {}): OfficialReconciliationRow => ({
  code: '510300',
  exchange: 'SSE',
  shortName: '沪深300ETF',
  fullName: '沪深300交易型开放式指数证券投资基金',
  categoryCode: '01',
  categoryLabel: null,
  listingDate: '2012-05-28',
  classificationSource: { field: 'subClass', value: '01', referenceUrl: 'https://www.sse.com.cn/' },
  ...overrides,
});
const eastmoney = (overrides: Partial<EastmoneyReconciliationRow> = {}): EastmoneyReconciliationRow => ({
  code: '510300',
  exchange: 'SSE',
  displayName: '沪深300ETF华泰柏瑞',
  ...overrides,
});
const officialSnapshot = (rows: OfficialReconciliationRow[]) => ({
  sourceKey: 'SSE:FUND_LIST',
  snapshotDate: '2026-12-06',
  rows,
});
const eastmoneySnapshot = (rows: EastmoneyReconciliationRow[]) => ({
  sourceKey: 'EASTMONEY:clist',
  snapshotDate: '2026-12-06',
  rows,
});

describe('reconcileOfficialWithEastmoney', () => {
  it('separates official-only and Eastmoney-only rows without inferring listing status', () => {
    const result = reconcileOfficialWithEastmoney(
      officialSnapshot([official(), official({ code: '510050', shortName: '上证50ETF' })]),
      eastmoneySnapshot([eastmoney(), eastmoney({ code: '159916', displayName: '创业板ETF' })]),
      'SSE',
    );
    expect(result.officialOnly.map((row) => row.code)).toEqual(['510050']);
    expect(result.eastmoneyOnly.map((row) => row.code)).toEqual(['159916']);
    expect(result.officialOnly[0].listingStatus).toBe('unknown');
    expect(result.common.map((row) => row.code)).toEqual(['510300']);
  });

  it('keeps short-name and full-name comparisons distinct from Eastmoney display name', () => {
    const result = reconcileOfficialWithEastmoney(
      officialSnapshot([official()]),
      eastmoneySnapshot([eastmoney()]),
      'SSE',
    );
    expect(result.common[0]).toMatchObject({
      officialShortName: '沪深300ETF',
      officialFullName: '沪深300交易型开放式指数证券投资基金',
      eastmoneyDisplayName: '沪深300ETF华泰柏瑞',
      shortNameEqualsDisplayName: false,
      fullNameEqualsDisplayName: false,
    });
    expect(result.common[0]).not.toHaveProperty('nameConflict');
  });

  it('preserves null full-name comparison as unknown and carries official category evidence', () => {
    const result = reconcileOfficialWithEastmoney(
      officialSnapshot([official({ fullName: null, categoryCode: '33', categoryLabel: null, classificationSource: { field: 'subClass', value: '33', referenceUrl: 'https://www.sse.com.cn/' } })]),
      eastmoneySnapshot([eastmoney()]),
      'SSE',
    );
    expect(result.common[0]).toMatchObject({
      fullNameEqualsDisplayName: null,
      categoryCode: '33',
      classificationSource: { field: 'subClass', value: '33' },
      listingStatus: 'unknown',
    });
  });

  it('requires one exchange per reconciliation and rejects duplicate or malformed codes', () => {
    expect(() => reconcileOfficialWithEastmoney(
      officialSnapshot([official()]),
      eastmoneySnapshot([eastmoney({ code: 'bad' })]),
      'SSE',
    )).toThrow('Invalid Eastmoney ETF code');
    expect(() => reconcileOfficialWithEastmoney(
      officialSnapshot([official(), official()]),
      eastmoneySnapshot([eastmoney()]),
      'SSE',
    )).toThrow('Duplicate official ETF code');
    expect(() => reconcileOfficialWithEastmoney(
      officialSnapshot([official({ exchange: 'SZSE' })]),
      eastmoneySnapshot([eastmoney()]),
      'SSE',
    )).toThrow('row exchange does not match SSE');
  });

  it('rejects invalid dates and mismatched official source identity', () => {
    expect(() => reconcileOfficialWithEastmoney(
      { ...officialSnapshot([official()]), snapshotDate: '2026-02-30' },
      eastmoneySnapshot([eastmoney()]),
      'SSE',
    )).toThrow('valid YYYY-MM-DD');
    expect(() => reconcileOfficialWithEastmoney(
      { ...officialSnapshot([official()]), sourceKey: 'SZSE:1000_lf' },
      eastmoneySnapshot([eastmoney()]),
      'SSE',
    )).toThrow('sourceKey must identify SSE');
  });
});
