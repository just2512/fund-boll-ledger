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

import type { OfficialEtfListing } from './official-universe';
import { reconcileOfficialAndEastmoneySnapshots } from './official-eastmoney-reconciliation';

const normalizedOfficial = (overrides: Partial<OfficialEtfListing> = {}): OfficialEtfListing => ({
  assetType: 'etf', exchange: 'SSE', code: '510300', shortName: '沪深300ETF',
  fullName: '沪深300交易型开放式指数证券投资基金', listingDate: '2012-05-28',
  managerCompany: null, fundManager: null, trusteeName: null, categoryCode: '01',
  categoryLabel: null, etfStyle: 'passive',
  benchmark: { indexCode: null, indexName: null, provider: null, methodologyVersion: null, returnType: null, currency: null, fxHedged: null },
  currencyCategory: 'unknown', assetClass: 'stock', marketScope: 'domestic',
  classificationSource: { exchange: 'SSE', field: 'subClass', value: '01', referenceUrl: 'https://www.sse.com.cn/' },
  listingStatus: 'unknown', strategyType: null, replicationMethod: null, currentScaleText: null, navDetailParameter: null,
  sourceEvidence: { endpoint: 'https://query.sse.com.cn/commonSoaQuery.do', queryId: 'FUND_LIST', requestParams: {}, requestedAt: null, responseSnapshotDate: null },
  raw: {}, ...overrides,
});

describe('official / Eastmoney universe adapter', () => {
  it('maps exchanges and keeps listing status unknown when reconciling snapshots', () => {
    const result = reconcileOfficialAndEastmoneySnapshots({
      officialRows: [normalizedOfficial(), normalizedOfficial({ code: '510050', shortName: '上证50ETF' })],
      eastmoneyRows: [
        { code: '510300', name: '沪深300ETF华泰柏瑞', exchange: 'SH' },
        { code: '159915', name: '创业板ETF', exchange: 'SZ' },
      ],
      exchange: 'SSE', officialSnapshotDate: '2026-12-06', eastmoneySnapshotDate: '2026-12-07',
    });
    expect(result.officialOnly.map((row) => row.code)).toEqual(['510050']);
    expect(result.common[0]).toMatchObject({ code: '510300', listingStatus: 'unknown', officialShortName: '沪深300ETF' });
    expect(result.eastmoneyOnly).toEqual([]);
  });
  it('does not mix exchange rows and rejects invalid snapshot dates', () => {
    const result = reconcileOfficialAndEastmoneySnapshots({
      officialRows: [normalizedOfficial({ exchange: 'SZSE', code: '159915' }), normalizedOfficial()],
      eastmoneyRows: [{ code: '159915', name: '创业板ETF', exchange: 'SZ' }],
      exchange: 'SZSE', officialSnapshotDate: '2026-12-06', eastmoneySnapshotDate: '2026-12-07',
    });
    expect(result.common.map((row) => row.code)).toEqual(['159915']);
    expect(() => reconcileOfficialAndEastmoneySnapshots({
      officialRows: [normalizedOfficial()], eastmoneyRows: [], exchange: 'SSE',
      officialSnapshotDate: 'unknown', eastmoneySnapshotDate: '2026-12-07',
    })).toThrow('valid YYYY-MM-DD');
  });
});
