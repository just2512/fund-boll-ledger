import { describe, expect, it } from 'vitest';
import type { OfficialEtfListing } from './official-universe';
import { mapOfficialEtfListingsToScanUniverse } from './official-scan-universe';

function listing(overrides: Partial<OfficialEtfListing> = {}): OfficialEtfListing {
  return {
    assetType: 'etf',
    exchange: 'SSE',
    code: '510300',
    shortName: '沪深300ETF',
    fullName: null,
    listingDate: '2012-05-28',
    managerCompany: null,
    fundManager: null,
    trusteeName: null,
    categoryCode: '01',
    categoryLabel: null,
    etfStyle: 'passive',
    benchmark: {
      indexCode: '000300',
      indexName: '沪深300指数',
      provider: null,
      methodologyVersion: null,
      returnType: null,
      currency: null,
      fxHedged: null,
    },
    currencyCategory: 'unknown',
    assetClass: 'stock',
    marketScope: 'domestic',
    classificationSource: {
      exchange: 'SSE',
      field: 'subClass',
      value: '01',
      referenceUrl: 'https://www.sse.com.cn/reference',
    },
    listingStatus: 'unknown',
    strategyType: null,
    replicationMethod: null,
    currentScaleText: null,
    navDetailParameter: null,
    sourceEvidence: {
      endpoint: 'https://query.sse.com.cn/commonSoaQuery.do',
      queryId: 'FUND_LIST',
      requestParams: { fundType: '00', subClass: '01,02,33' },
      requestedAt: '2026-12-10T01:00:00.000Z',
      responseSnapshotDate: null,
    },
    raw: {},
    ...overrides,
  };
}

describe('official ETF scan-pool adapter', () => {
  it('excludes money-market rows from the default scan pool on either exchange', () => {
    const rows = mapOfficialEtfListingsToScanUniverse([
      listing({ code: '511600', currencyCategory: 'money_market', assetClass: 'money' }),
      listing({
        code: '159001',
        exchange: 'SZSE',
        categoryCode: null,
        categoryLabel: '货币市场基金',
        currencyCategory: 'money_market',
        assetClass: 'money',
        marketScope: 'unknown',
        classificationSource: {
          exchange: 'SZSE',
          field: 'tzlb',
          value: '货币市场基金',
          referenceUrl: 'https://fund.szse.cn/reference',
        },
      }),
      listing({ code: '510300' }),
    ]);

    expect(rows.map((row) => row.code)).toEqual(['510300']);
  });

  it('includes money-market rows only when explicitly requested', () => {
    const moneyRows = [
      listing({ code: '511600', currencyCategory: 'money_market', assetClass: 'money' }),
      listing({
        code: '159001',
        exchange: 'SZSE',
        categoryCode: null,
        categoryLabel: '货币市场基金',
        currencyCategory: 'money_market',
        assetClass: 'money',
        marketScope: 'unknown',
        classificationSource: {
          exchange: 'SZSE',
          field: 'tzlb',
          value: '货币市场基金',
          referenceUrl: 'https://fund.szse.cn/reference',
        },
      }),
    ];
    expect(mapOfficialEtfListingsToScanUniverse(moneyRows)).toHaveLength(0);
    expect(mapOfficialEtfListingsToScanUniverse(moneyRows, { includeCurrencyEtfs: true }).map((row) => row.code))
      .toEqual(['511600', '159001']);
  });

  it('maps official rows to SH/SZ and retains classification, listing date and evidence', () => {
    const rows = mapOfficialEtfListingsToScanUniverse([
      listing({
        code: '513100',
        shortName: '纳指ETF',
        categoryCode: '33',
        assetClass: 'unknown',
        marketScope: 'cross_border',
        classificationSource: {
          exchange: 'SSE',
          field: 'subClass',
          value: '33',
          referenceUrl: 'https://www.sse.com.cn/reference',
        },
      }),
      listing({
        code: '159915',
        exchange: 'SZSE',
        shortName: '创业板ETF',
        listingDate: '2011-12-09',
        categoryCode: null,
        categoryLabel: '股票基金',
        assetClass: 'stock',
        marketScope: 'unknown',
        benchmark: {
          indexCode: null,
          indexName: null,
          provider: null,
          methodologyVersion: null,
          returnType: null,
          currency: null,
          fxHedged: null,
        },
        classificationSource: {
          exchange: 'SZSE',
          field: 'tzlb',
          value: '股票基金',
          referenceUrl: 'https://fund.szse.cn/reference',
        },
        sourceEvidence: {
          endpoint: 'https://fund.szse.cn/api/report/ShowReport/data',
          queryId: 'CATALOGID=1000_lf',
          requestParams: { CATALOGID: '1000_lf', PAGENO: '1' },
          requestedAt: '2026-12-10T01:00:00.000Z',
          responseSnapshotDate: '2026-12-10',
        },
      }),
    ]);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      code: '513100',
      exchange: 'SH',
      assetClass: 'unknown',
      marketScope: 'cross_border',
      listingDate: '2012-05-28',
      instrumentStatus: 'unknown',
      benchmark: {
        verification: 'pending',
        indexCode: '000300',
        indexName: '沪深300指数',
      },
      classificationSource: { exchange: 'SSE', field: 'subClass', value: '33' },
      sourceEvidence: { queryId: 'FUND_LIST', responseSnapshotDate: null },
    });
    expect(rows[1]).toMatchObject({
      code: '159915',
      exchange: 'SZ',
      assetClass: 'stock',
      marketScope: 'unknown',
      instrumentStatus: 'unknown',
      benchmark: { verification: 'pending' },
      classificationSource: { exchange: 'SZSE', field: 'tzlb', value: '股票基金' },
      sourceEvidence: { queryId: 'CATALOGID=1000_lf', responseSnapshotDate: '2026-12-10' },
    });
  });

  it('does not promote official membership to active or delisted status', () => {
    const rows = mapOfficialEtfListingsToScanUniverse([listing()]);
    expect(rows[0].instrumentStatus).toBe('unknown');
  });
});

describe('SZSE index-code supplement propagation', () => {
  it('carries a supplemented index code into the scan pool while verification stays pending', () => {
    const rows = mapOfficialEtfListingsToScanUniverse([
      listing({
        code: '159915',
        exchange: 'SZSE',
        benchmark: {
          indexCode: '399006',
          indexName: '创业板指数',
          provider: null,
          methodologyVersion: null,
          returnType: null,
          currency: null,
          fxHedged: null,
        },
      }),
    ]);
    expect(rows[0].benchmark).toMatchObject({
      verification: 'pending',
      indexCode: '399006',
      indexName: '创业板指数',
    });
  });

  it('keeps rows without a supplemented index code in the pending state', () => {
    const rows = mapOfficialEtfListingsToScanUniverse([listing({
      code: '159920',
      exchange: 'SZSE',
      benchmark: {
        indexCode: null, indexName: null, provider: null, methodologyVersion: null,
        returnType: null, currency: null, fxHedged: null,
      },
    })]);
    expect(rows[0].benchmark).toEqual({ verification: 'pending', evidenceSource: expect.any(String) });
  });
});
