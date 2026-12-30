import { describe, expect, it } from 'vitest';
import type { OfficialEtfListing } from './official-universe';
import type { EtfScanRow } from './types';
import { groupByIndex } from './group-by-index';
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
    expect(rows[0].benchmark).toMatchObject({ verification: 'pending', evidenceSource: expect.any(String) });
    expect(rows[0].benchmark?.indexCode).toBeUndefined();
  });
});

function benchmark(indexCode: string | null, indexName: string | null): OfficialEtfListing['benchmark'] {
  return {
    indexCode,
    indexName,
    provider: null,
    methodologyVersion: null,
    returnType: null,
    currency: null,
    fxHedged: null,
  };
}

describe('P5 canonical evidence mapping', () => {
  it('maps 510300 / 000300: provider, currency and replication, with strategy missing', () => {
    const [row] = mapOfficialEtfListingsToScanUniverse([
      listing({ code: '510300', benchmark: benchmark('000300', '沪深300指数') }),
    ]);
    expect(row.benchmark).toMatchObject({
      verification: 'pending',
      indexCode: '000300',
      indexName: '沪深300指数',
      indexProvider: 'CSI',
      currency: '人民币',
      replicationMethod: 'full',
    });
    expect(row.benchmark?.strategyType).toBeUndefined();
    expect(row.benchmark?.indexMethodologyVersion).toBeUndefined();
    expect(row.benchmark?.returnType).toBeUndefined();
    expect(row.benchmark?.fxHedged).toBeUndefined();
    expect(row.benchmark?.evidenceSource).toContain('coverage_completion.json#000300');
    expect(row.benchmark?.evidenceSource).toContain('field_extraction.json#510300');
  });

  it('maps 510500 / 000905: provider, currency, methodology, strategy and replication', () => {
    const [row] = mapOfficialEtfListingsToScanUniverse([
      listing({ code: '510500', benchmark: benchmark('000905', '中证500指数') }),
    ]);
    expect(row.benchmark).toMatchObject({
      verification: 'pending',
      indexCode: '000905',
      indexProvider: 'CSI',
      currency: '人民币',
      indexMethodologyVersion: '版本号V1.2',
      strategyType: 'passive',
      replicationMethod: 'full',
    });
    expect(row.benchmark?.returnType).toBeUndefined();
    expect(row.benchmark?.fxHedged).toBeUndefined();
  });

  it('maps 159915 / 399006: CNI provider, replication and explicit price return', () => {
    const [row] = mapOfficialEtfListingsToScanUniverse([
      listing({
        code: '159915',
        exchange: 'SZSE',
        benchmark: benchmark('399006', '创业板指数'),
      }),
    ]);
    expect(row.benchmark).toMatchObject({
      verification: 'pending',
      indexCode: '399006',
      indexProvider: 'CNI',
      replicationMethod: 'full',
      returnType: 'price_return',
    });
    expect(row.benchmark?.currency).toBeUndefined();
    expect(row.benchmark?.indexMethodologyVersion).toBeUndefined();
    expect(row.benchmark?.strategyType).toBeUndefined();
    expect(row.benchmark?.fxHedged).toBeUndefined();
  });

  it('does not fill any field from a fund name or an unknown code', () => {
    const [row] = mapOfficialEtfListingsToScanUniverse([
      listing({ code: '159999', benchmark: benchmark('999999', '未知指数') }),
    ]);
    expect(row.benchmark).toEqual({
      verification: 'pending',
      indexCode: '999999',
      indexName: '未知指数',
      evidenceSource: expect.any(String),
    });
  });

  it('keeps strategy and replication attributes out of the verified six-field index grouping', () => {
    const [mapped] = mapOfficialEtfListingsToScanUniverse([
      listing({ code: '510500', benchmark: benchmark('000905', '中证500指数') }),
    ]);
    const scanRow = {
      ...mapped,
      periods: {},
      fetchedAt: '2026-12-13T00:00:00.000Z',
      issues: [],
    } as unknown as EtfScanRow;
    const grouping = groupByIndex([scanRow]);
    expect(grouping.groups).toHaveLength(0);
    expect(grouping.unresolved).toHaveLength(1);
  });
});

describe('P5 verified metadata gate', () => {
  function scanRowFrom(item: ReturnType<typeof mapOfficialEtfListingsToScanUniverse>[number]): EtfScanRow {
    return {
      ...item,
      periods: {},
      fetchedAt: '2026-12-30T00:00:00.000Z',
      issues: [],
    } as unknown as EtfScanRow;
  }

  it('real evidence complete for 000016/000010/000688 → verified and enters groups', () => {
    const mappings: Array<[string, string, string]> = [
      ['510050', '000016', '上证50指数'],
      ['510100', '000016', '上证50指数'],
      ['510040', '000010', '上证180指数'],
      ['510180', '000010', '上证180指数'],
      ['588000', '000688', '上证科创板50成份指数'],
      ['588080', '000688', '上证科创板50成份指数'],
    ];
    const mapped = mapOfficialEtfListingsToScanUniverse(
      mappings.map(([code, indexCode, indexName]) => listing({ code, benchmark: benchmark(indexCode, indexName) })),
    );
    expect(mapped.every((item) => item.benchmark?.verification === 'verified')).toBe(true);
    expect(mapped[0].benchmark).toMatchObject({
      verification: 'verified',
      indexCode: '000016',
      indexProvider: 'CSI',
      indexMethodologyVersion: '版本号V1.1',
      returnType: 'price_return',
      currency: '人民币',
      fxHedged: false,
    });
    expect(mapped[0].benchmark?.evidenceSource).toContain('fxhedged-audit-20261230/audit.json#000016');
    const grouping = groupByIndex(mapped.map(scanRowFrom));
    expect(grouping.groups.map((group) => `${group.indexProvider}/${group.indexCode}`)).toEqual([
      'CSI/000016',
      'CSI/000010',
      'CSI/000688',
    ]);
    expect(grouping.groups.map((group) => group.rows.length)).toEqual([2, 2, 2]);
    expect(grouping.unresolved).toHaveLength(0);
  });

  it('missing any one of the six fields → pending and unresolved (no guessing)', () => {
    const complete = {
      indexProvider: 'CSI',
      indexMethodologyVersion: '版本号V1.1',
      returnType: 'price_return' as const,
      currency: '人民币',
      fxHedged: false,
    };
    const cases: Array<Record<string, unknown>> = [
      { ...complete, indexProvider: undefined },
      { ...complete, indexMethodologyVersion: undefined },
      { ...complete, returnType: undefined },
      { ...complete, returnType: 'unknown' },
      { ...complete, currency: undefined },
      { ...complete, fxHedged: undefined },
      { ...complete, indexProvider: '' },
      { ...complete, indexMethodologyVersion: '' },
      { ...complete, currency: ' ' },
    ];
    for (const metadata of cases) {
      const [row] = mapOfficialEtfListingsToScanUniverse(
        [listing({ code: '510050', benchmark: benchmark('000016', '上证50指数') })],
        {},
        { index: { '000016': metadata as never }, fund: {} },
      );
      expect(row.benchmark?.verification).toBe('pending');
      const scanRow = scanRowFrom(row);
      const grouping = groupByIndex([scanRow]);
      expect(grouping.groups).toHaveLength(0);
      expect(grouping.unresolved).toHaveLength(1);
    }
  });

  it('missing index code or name/prefix lookalike never becomes verified from metadata guessing', () => {
    const metadata = {
      indexProvider: 'CSI',
      indexMethodologyVersion: '版本号V1.1',
      returnType: 'price_return' as const,
      currency: '人民币',
      fxHedged: false,
    };
    const [noCode] = mapOfficialEtfListingsToScanUniverse(
      [listing({ code: '510050', shortName: '上证50ETF', benchmark: benchmark(null, '上证50指数') })],
      {},
      { index: { '000016': metadata }, fund: {} },
    );
    expect(noCode.benchmark?.verification).toBe('pending');
    expect(noCode.benchmark?.indexProvider).toBeUndefined();

    const [renamed] = mapOfficialEtfListingsToScanUniverse(
      [listing({ code: '510050', shortName: '500ETF', benchmark: benchmark('000905', '上证50指数') })],
      {},
      { index: { '000016': metadata }, fund: {} },
    );
    expect(renamed.benchmark?.verification).toBe('pending');

    const [pending399006] = mapOfficialEtfListingsToScanUniverse([
      listing({ code: '159915', exchange: 'SZSE', benchmark: benchmark('399006', '创业板指数') }),
    ]);
    expect(pending399006.benchmark?.verification).toBe('pending');
    expect(pending399006.benchmark?.currency).toBeUndefined();
    expect(pending399006.benchmark?.fxHedged).toBeUndefined();
  });
});
