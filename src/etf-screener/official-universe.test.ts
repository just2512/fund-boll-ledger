import { describe, expect, it } from 'vitest';
import {
  compareOfficialAndEastmoney,
  findCrossExchangeDuplicates,
  normalizeSseEtfRow,
  normalizeSzseEtfRow,
  parseSseEtfPage,
  parseSzseEtfPage,
  SSE_ETF_CURRENCY_QUERY,
  SSE_ETF_CURRENCY_SUBCLASS_CODES,
  SSE_ETF_QUERY,
  SSE_ETF_QUERY_WITH_CURRENCY,
  SSE_ETF_SUBCLASS_CODES,
} from './official-universe';

const sseRaw = {
  fundCode: '510010',
  secNameFull: '180治理ETF交银',
  fundAbbr: '治理ETF',
  subClass: '01',
  etfApType: '0',
  fundType: '00',
  listingDate: '20091215',
  fundManager: '蔡铮、邵文婷',
  companyName: '交银施罗德基金管理有限公司',
  TRUSTEE_NAME: '中国农业银行股份有限公司',
  INDEX_NAME: '上证180公司治理指数',
  INDEX_CODE: '000021',
};

const szseRaw = {
  sys_key: "<a href='https://fund.szse.cn/marketdata/trade/index.html?code=158000'><u>158000</u></a>",
  jjjcurl: "<a href='https://fund.szse.cn/disclosurelist/index.html?stock=158000&amp;name=港股通金融ETF鹏华'><u>港股通金融ETF鹏华</u></a>",
  jjlb: 'ETF',
  tzlb: '股票基金',
  ssrq: '2026-08-26',
  dqgm: "<a href='javascript:void(0);'>2,192.58</a>",
  glrmc: '鹏华基金管理有限公司',
  zxjjjz: "<a href='javascript:void(0);' a-param='/ShowReport/data?CATALOGID=fund_jjjz&amp;txtDm=158000'>查看</a>",
};

describe('official ETF source normalization', () => {
  it('excludes currency ETFs by default and exposes an explicit opt-in query', () => {
    expect(SSE_ETF_SUBCLASS_CODES).not.toContain('05');
    expect(SSE_ETF_SUBCLASS_CODES).not.toContain('07');
    expect(SSE_ETF_CURRENCY_SUBCLASS_CODES).toEqual(['05', '07']);
    expect(SSE_ETF_QUERY.subClass.split(',')).not.toEqual(expect.arrayContaining(['05', '07']));
    expect(SSE_ETF_CURRENCY_QUERY.subClass).toBe('05,07');
    expect(SSE_ETF_QUERY_WITH_CURRENCY.subClass.split(',')).toEqual(
      expect.arrayContaining(['05', '07']),
    );
  });

  it('parses SSE JSONP page metadata and data rows', () => {
    const page = parseSseEtfPage(
      'cb({"pageHelp":{"pageNo":1,"pageSize":25,"pageCount":1,"total":1,"data":[{"fundCode":"510010"}]}});',
      'cb',
    );
    expect(page).toMatchObject({ pageNo: 1, pageSize: 25, pageCount: 1, total: 1, snapshotDate: null });
    expect(page.rows).toHaveLength(1);
  });

  it('maps the verified SSE subClass 05 and 07 categories to money_market and leaves other classes UNKNOWN', () => {
    const money05 = normalizeSseEtfRow({ ...sseRaw, subClass: '05', fundAbbr: '货币ETF' }, '2026-12-06');
    const money07 = normalizeSseEtfRow({ ...sseRaw, subClass: '07', fundAbbr: '货币ETF' }, '2026-12-06');
    const ordinary = normalizeSseEtfRow({ ...sseRaw, subClass: '33' }, '2026-12-06');
    expect(money05.currencyCategory).toBe('money_market');
    expect(money07.currencyCategory).toBe('money_market');
    expect(ordinary.currencyCategory).toBe('unknown');
  });

  it('normalizes SSE fields and keeps missing listing/currency metadata UNKNOWN', () => {
    const row = normalizeSseEtfRow(sseRaw, '2026-12-06');
    expect(row).toMatchObject({
      exchange: 'SSE', code: '510010', shortName: '治理ETF', fullName: '180治理ETF交银',
      listingDate: '2009-12-15', categoryCode: '01', etfStyle: 'passive',
      managerCompany: '交银施罗德基金管理有限公司',
      benchmark: { indexCode: '000021', indexName: '上证180公司治理指数', provider: null, methodologyVersion: null },
      currencyCategory: 'unknown', listingStatus: 'unknown', assetClass: 'stock', marketScope: 'domestic',
      classificationSource: { exchange: 'SSE', field: 'subClass', value: '01', referenceUrl: expect.any(String) },
    });
    expect(row.sourceEvidence.requestedAt).toBe('2026-12-06');
  });

  it('normalizes SZSE HTML fields without mistaking the NAV detail link for a NAV value', () => {
    const row = normalizeSzseEtfRow(szseRaw, '2026-12-06', '2026-12-04');
    expect(row).toMatchObject({
      exchange: 'SZSE', code: '158000', shortName: '港股通金融ETF鹏华',
      listingDate: '2026-08-26', categoryLabel: '股票基金',
      managerCompany: '鹏华基金管理有限公司', currentScaleText: '2,192.58',
      navDetailParameter: '/ShowReport/data?CATALOGID=fund_jjjz&txtDm=158000',
      currencyCategory: 'unknown', listingStatus: 'unknown', assetClass: 'stock', marketScope: 'unknown',
    });
    expect(row.classificationSource.value).toBe(row.categoryLabel);
  });

  it('rejects impossible calendar dates in exchange listing records', () => {
    expect(() => normalizeSseEtfRow({ ...sseRaw, listingDate: '20260230' })).toThrow('Invalid SSE listingDate');
    expect(() => normalizeSzseEtfRow({ ...szseRaw, ssrq: '2026-02-30' })).toThrow('Invalid SZSE listing date');
  });
  it('rejects exchange pagination metadata that cannot contain the returned rows', () => {
    expect(() => parseSseEtfPage('cb({"pageHelp":{"pageNo":39,"pageSize":1,"pageCount":38,"total":941,"data":[]}});', 'cb')).toThrow('SSE pageNo exceeds pageCount');
    expect(() => parseSzseEtfPage([{ metadata: { pageno: 1, pagesize: 1, pagecount: 781, recordcount: 781, subname: '2026-12-04' }, data: [szseRaw, szseRaw] }])).toThrow('SZSE row count does not match page metadata');
  });
  it('rejects incomplete pages even when total and pageCount are internally consistent', () => {
    expect(() => parseSseEtfPage(
      'cb({"pageHelp":{"pageNo":1,"pageSize":25,"pageCount":38,"total":941,"data":[{"fundCode":"510010"}]}});',
      'cb',
    )).toThrow('SSE row count does not match page metadata');
    expect(() => parseSzseEtfPage([{
      metadata: { pageno: 2, pagesize: 20, pagecount: 40, recordcount: 781, subname: '2026-12-04' },
      data: [szseRaw],
    }])).toThrow('SZSE row count does not match page metadata');
  });

  it('rejects official pagination totals that contradict page size and page count', () => {
    expect(() => parseSseEtfPage(
      'cb({"pageHelp":{"pageNo":1,"pageSize":25,"pageCount":37,"total":941,"data":[{"fundCode":"510010"}]}});',
      'cb',
    )).toThrow('SSE pageCount does not match total/pageSize');
    expect(() => parseSzseEtfPage([{
      metadata: { pageno: 1, pagesize: 20, pagecount: 39, recordcount: 781, subname: '2026-12-04' },
      data: [szseRaw],
    }])).toThrow('SZSE pageCount does not match total/pageSize');
  });

  it('rejects malformed or non-ETF source rows instead of silently normalizing them', () => {
    expect(() => normalizeSseEtfRow({ ...sseRaw, fundCode: '51001' })).toThrow('Invalid SSE ETF code');
    expect(() => normalizeSseEtfRow({ ...sseRaw, fundType: '01' })).toThrow('Unexpected SSE fundType');
    expect(() => normalizeSzseEtfRow({ ...szseRaw, jjlb: 'LOF' })).toThrow('Unexpected SZSE fund category');
  });

  it('parses SZSE report pagination metadata', () => {
    const page = parseSzseEtfPage([{
      metadata: { pageno: 1, pagesize: 20, pagecount: 1, recordcount: 1, subname: '2026-12-04' },
      data: [szseRaw],
    }]);
    expect(page).toMatchObject({ pageNo: 1, pageSize: 20, pageCount: 1, total: 1, snapshotDate: '2026-12-04' });
    expect(page.rows).toHaveLength(1);
  });

  it('produces a source discrepancy list and detects duplicate codes', () => {
    const official = [normalizeSseEtfRow(sseRaw), normalizeSzseEtfRow(szseRaw)];
    const diff = compareOfficialAndEastmoney(official, [
      { code: '510010', name: 'Eastmoney name' },
      { code: '159915', name: '创业板ETF' },
    ]);
    expect(diff.common.map((row) => row.code)).toEqual(['510010']);
    expect(diff.officialOnly.map((row) => row.code)).toEqual(['158000']);
    expect(diff.eastmoneyOnly.map((row) => row.code)).toEqual(['159915']);
    expect(diff.duplicateOfficialCodes).toEqual([]);
    expect(findCrossExchangeDuplicates([
      official[0],
      { ...official[0], exchange: 'SZSE' },
      official[1],
    ])).toEqual(['510010']);
  });
});
