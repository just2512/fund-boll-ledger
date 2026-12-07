import { describe, expect, it } from 'vitest';
import { reconcileOfficialAndEastmoneySnapshots } from './official-eastmoney-adapter';
import type { OfficialEtfListing } from './official-universe';

const official = (overrides: Partial<OfficialEtfListing> = {}): OfficialEtfListing => ({
  assetType: 'etf',
  exchange: 'SSE',
  code: '510300',
  shortName: '沪深300ETF',
  fullName: '沪深300交易型开放式指数证券投资基金',
  listingDate: '2012-05-28',
  managerCompany: null,
  fundManager: null,
  trusteeName: null,
  categoryCode: '01',
  categoryLabel: null,
  etfStyle: 'passive',
  benchmark: {
    indexCode: null, indexName: null, provider: null, methodologyVersion: null,
    returnType: null, currency: null, fxHedged: null,
  },
  currencyCategory: 'unknown',
  assetClass: 'stock',
  marketScope: 'domestic',
  classificationSource: {
    exchange: 'SSE', field: 'subClass', value: '01',
    referenceUrl: 'https://www.sse.com.cn/',
  },
  listingStatus: 'unknown',
  strategyType: null,
  replicationMethod: null,
  currentScaleText: null,
  navDetailParameter: null,
  sourceEvidence: {
    endpoint: 'https://query.sse.com.cn/commonSoaQuery.do',
    queryId: 'FUND_LIST',
    requestParams: {},
    requestedAt: '2026-12-07T00:00:00Z',
    responseSnapshotDate: null,
  },
  raw: {},
  ...overrides,
});

describe('reconcileOfficialAndEastmoneySnapshots', () => {
  it('adapts normalized SSE listings and clist SH rows into the reconciler', () => {
    const result = reconcileOfficialAndEastmoneySnapshots({
      officialRows: [official(), official({ code: '510050', shortName: '上证50ETF' })],
      eastmoneyRows: [
        { code: '510300', name: '沪深300ETF华泰柏瑞', exchange: 'SH' },
        { code: '159915', name: '创业板ETF', exchange: 'SZ' },
      ],
      exchange: 'SSE',
      officialSnapshotDate: '2026-12-06',
      eastmoneySnapshotDate: '2026-12-07',
    });

    expect(result.officialOnly.map((row) => row.code)).toEqual(['510050']);
    expect(result.eastmoneyOnly.map((row) => row.code)).toEqual([]);
    expect(result.common[0]).toMatchObject({
      code: '510300',
      officialShortName: '沪深300ETF',
      eastmoneyDisplayName: '沪深300ETF华泰柏瑞',
      listingStatus: 'unknown',
    });
    expect(result.officialSnapshotDate).toBe('2026-12-06');
    expect(result.eastmoneySnapshotDate).toBe('2026-12-07');
  });

  it('maps SZ rows and excludes the other exchange without conflating exchanges', () => {
    const result = reconcileOfficialAndEastmoneySnapshots({
      officialRows: [
        official({ exchange: 'SZSE', code: '159915', shortName: '创业板ETF' }),
        official({ code: '510300' }),
      ],
      eastmoneyRows: [
        { code: '159915', name: '创业板ETF易方达', exchange: 'SZ' },
        { code: '510300', name: '沪深300ETF', exchange: 'SH' },
      ],
      exchange: 'SZSE',
      officialSnapshotDate: '2026-12-04',
      eastmoneySnapshotDate: '2026-12-07',
    });

    expect(result.exchange).toBe('SZSE');
    expect(result.common.map((row) => row.code)).toEqual(['159915']);
    expect(result.eastmoneyOnly).toEqual([]);
  });

  it('rejects malformed source dates rather than substituting local time', () => {
    expect(() => reconcileOfficialAndEastmoneySnapshots({
      officialRows: [official()],
      eastmoneyRows: [{ code: '510300', name: '沪深300ETF', exchange: 'SH' }],
      exchange: 'SSE',
      officialSnapshotDate: 'unknown',
      eastmoneySnapshotDate: '2026-12-07',
    })).toThrow('valid YYYY-MM-DD');
  });
});
