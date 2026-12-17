import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  normalizeSseEtfRow,
  normalizeSzseEtfRow,
  parseSseEtfPage,
  parseSseJsonpResponse,
  SSE_ETF_API_URL,
  SSE_ETF_QUERY,
  SZSE_ETF_API_URL,
  SZSE_ETF_QUERY,
  type OfficialEtfListing,
} from './official-universe';
import { classifyOfficialEtfListing, resolveOfficialEtfClassification } from './official-classification';

const FIXTURE_DIR = new URL('./__fixtures__/p1-classification/', import.meta.url);

function loadFixture<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(name, FIXTURE_DIR), 'utf8')) as T;
}

interface SseFixture {
  source: {
    endpoint: string;
    capturedDate: string;
    originalFile: string;
    originalFileSha256: string;
    originalEnvelope: { callback: string; pageNo: number; pageSize: number; pageCount: number; total: number; rowCount: number };
    originalSubClassCounts: Record<string, number>;
  };
  rows: { code: string; raw: Record<string, unknown> }[];
}

interface SzseFixture {
  source: {
    endpoint: string;
    capturedDate: string;
    snapshotDate: string;
    originalFiles: Record<string, { file: string; sha256: string; pageno: number; pagesize: number; pagecount: number; recordcount: number; snapshotDate: string }>;
  };
  rows: { categoryLabel: string; pageFile: string; rowIndex: number; raw: Record<string, unknown> }[];
}

interface FieldLevelFixture {
  officialSource: { scriptUrl: string; capturedDate: string };
  rows: { officialFieldValue: string; officialLabel: string; rowSampleKind: string; raw: Record<string, unknown> }[];
  szseOfficialFieldOption: {
    officialValue: string;
    sourcePageSha256: string;
    carrierRow: Record<string, unknown>;
  };
}

const sseFixture = loadFixture<SseFixture>('sse-live-rows.json');
const szseFixture = loadFixture<SzseFixture>('szse-live-rows.json');
const fieldLevelFixture = loadFixture<FieldLevelFixture>('field-level-rows.json');

/**
 * 真实原始响应是 945 行单页；fixture 只抽取少量行。
 * 这里按原响应 pageHelp 的字段形态最小重建 JSONP 外壳，行对象本身保持原样。
 */
function sseJsonpEnvelope(rows: readonly Record<string, unknown>[]): string {
  return `jsonpCB(${JSON.stringify({
    pageHelp: { pageNo: 1, pageSize: rows.length, pageCount: 1, total: rows.length, data: rows },
  })})`;
}

function normalizeSseRow(code: string): OfficialEtfListing {
  const entry = sseFixture.rows.find((row) => row.code === code);
  if (!entry) throw new Error(`Missing SSE fixture row: ${code}`);
  return normalizeSseEtfRow(entry.raw);
}

function normalizeSzseRow(categoryLabel: string): OfficialEtfListing {
  const entry = szseFixture.rows.find((row) => row.categoryLabel === categoryLabel);
  if (!entry) throw new Error(`Missing SZSE fixture row: ${categoryLabel}`);
  return normalizeSzseEtfRow(entry.raw, null, szseFixture.source.snapshotDate);
}

describe('P1 gate 5: official classification real-sample regression', () => {
  it('parses the real SSE JSONP response and keeps the extracted rows verbatim', () => {
    expect(sseFixture.source.endpoint).toBe(SSE_ETF_API_URL);
    expect(sseFixture.source.capturedDate).toBe('2026-12-17');
    expect(sseFixture.source.originalFileSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(sseFixture.source.originalEnvelope.total).toBe(945);
    expect(sseFixture.source.originalEnvelope.rowCount).toBe(945);

    const envelope = sseJsonpEnvelope(sseFixture.rows.map((row) => row.raw));
    const payload = parseSseJsonpResponse(envelope, 'jsonpCB');
    expect(payload).toHaveProperty('pageHelp');

    const page = parseSseEtfPage(envelope, 'jsonpCB');
    expect(page.rows).toHaveLength(sseFixture.rows.length);
    expect(page.rows.map((row) => row.fundCode)).toEqual(sseFixture.rows.map((row) => row.code));
    expect(() => parseSseJsonpResponse(envelope, 'otherCallback')).toThrow(/Unexpected SSE JSONP callback/);
    expect(() => parseSseJsonpResponse('{"pageHelp":{}}')).toThrow(/Invalid SSE JSONP envelope/);
  });

  it('normalizes real SSE rows without inventing unsourced fields', () => {
    for (const { code, raw } of sseFixture.rows) {
      const listing = normalizeSseRow(code);
      expect(listing).toMatchObject({
        assetType: 'etf',
        exchange: 'SSE',
        code,
        shortName: raw.fundAbbr,
        fullName: raw.secNameFull,
        categoryCode: raw.subClass,
        categoryLabel: null,
        listingStatus: 'unknown',
        strategyType: null,
        replicationMethod: null,
        currentScaleText: null,
        navDetailParameter: null,
        sourceEvidence: { endpoint: SSE_ETF_API_URL, queryId: 'FUND_LIST', requestParams: { ...SSE_ETF_QUERY } },
      });
      expect(listing.raw).toBe(raw);
      expect(listing.benchmark).toEqual({
        indexCode: (raw.INDEX_CODE as string) || null,
        indexName: (raw.INDEX_NAME as string) || null,
        provider: null,
        methodologyVersion: null,
        returnType: null,
        currency: null,
        fxHedged: null,
      });
    }
  });

  it('classifies real SSE rows from subClass only, not from code prefix or name', () => {
    expect(normalizeSseRow('510010')).toMatchObject({ assetClass: 'stock', marketScope: 'domestic', etfStyle: 'passive', currencyCategory: 'unknown' });
    expect(normalizeSseRow('510300')).toMatchObject({ assetClass: 'stock', marketScope: 'domestic', etfStyle: 'passive', currencyCategory: 'unknown' });
    expect(normalizeSseRow('517000')).toMatchObject({ assetClass: 'stock', marketScope: 'cross_border', currencyCategory: 'unknown' });
    expect(normalizeSseRow('513000')).toMatchObject({ assetClass: 'unknown', marketScope: 'cross_border', currencyCategory: 'unknown' });

    // 511360 的代码处于货币 ETF 常用号段、简称带“短融”，但官方 subClass=37 只能证实为债券类；
    // 代码前缀与名称都不参与分类，市场范围（沪深/银行间 ≠ 跨境）保持 unknown。
    expect(normalizeSseRow('511360')).toMatchObject({ assetClass: 'bond', marketScope: 'unknown', currencyCategory: 'unknown' });

    // 581000 前缀 58、名称“主动ETF”，分类仍由 subClass=03 决定；无指数字段时保持 null，etfStyle 由 etfApType=1 决定。
    const active = normalizeSseRow('581000');
    expect(active).toMatchObject({ assetClass: 'stock', marketScope: 'domestic', etfStyle: 'active' });
    expect(active.benchmark.indexCode).toBeNull();
    expect(active.benchmark.indexName).toBeNull();

    expect(normalizeSseRow('513000').classificationSource).toEqual({
      exchange: 'SSE',
      field: 'subClass',
      value: '33',
      referenceUrl: 'https://www.sse.com.cn/xhtml/home/2021public/querySearch/search_fund_2021.js',
    });
    expect(classifyOfficialEtfListing(normalizeSseRow('511360'))).toEqual(
      resolveOfficialEtfClassification('SSE', '37', null),
    );
  });

  it('covers SSE subClass 04/05/07 with official field values on field-level constructed rows', () => {
    expect(fieldLevelFixture.officialSource.scriptUrl).toBe('https://www.sse.com.cn/xhtml/home/2021public/querySearch/search_fund_2021.js');
    expect(fieldLevelFixture.officialSource.capturedDate).toBe('2026-12-17');
    expect(fieldLevelFixture.rows.map((row) => row.officialFieldValue)).toEqual(['04', '05', '07']);
    expect(fieldLevelFixture.rows.map((row) => row.officialLabel)).toEqual(['跨境ETF', '交易型货币基金', '交易型货币基金']);
    // 这三类在 2026-12-17 的 SSE 945 行实时响应中为 0 行；下面的行只是字段级载体，不是真实基金。
    for (const row of fieldLevelFixture.rows) expect(row.rowSampleKind).toBe('field-level-constructed');
    for (const absent of ['04', '05', '07', '34', '35', '38']) {
      expect(sseFixture.source.originalSubClassCounts[absent] ?? 0).toBe(0);
    }

    const [sub04, sub05, sub07] = fieldLevelFixture.rows.map((row) => normalizeSseEtfRow(row.raw));

    expect(sub04).toMatchObject({
      code: '000004',
      categoryCode: '04',
      assetClass: 'unknown',
      marketScope: 'cross_border',
      currencyCategory: 'unknown',
      etfStyle: 'unknown',
    });
    expect(sub05).toMatchObject({
      code: '000005',
      categoryCode: '05',
      assetClass: 'money',
      marketScope: 'unknown',
      currencyCategory: 'money_market',
      etfStyle: 'unknown',
    });
    expect(sub07).toMatchObject({
      code: '000007',
      categoryCode: '07',
      assetClass: 'money',
      marketScope: 'unknown',
      currencyCategory: 'money_market',
      etfStyle: 'unknown',
    });

    expect(sub04.classificationSource).toEqual({
      exchange: 'SSE',
      field: 'subClass',
      value: '04',
      referenceUrl: 'https://www.sse.com.cn/xhtml/home/2021public/querySearch/search_fund_2021.js',
    });
    expect(sub07.classificationSource.value).toBe('07');
    for (const listing of [sub04, sub05, sub07]) {
      expect(listing.benchmark).toEqual({
        indexCode: null,
        indexName: null,
        provider: null,
        methodologyVersion: null,
        returnType: null,
        currency: null,
        fxHedged: null,
      });
      expect(listing.listingStatus).toBe('unknown');
      expect(listing.strategyType).toBeNull();
      expect(listing.replicationMethod).toBeNull();
    }
  });

  it('normalizes real SZSE rows and keeps scope/style/index unsourced dimensions unknown or null', () => {
    expect(szseFixture.source.endpoint).toBe(SZSE_ETF_API_URL);
    expect(szseFixture.source.capturedDate).toBe('2026-12-17');
    expect(szseFixture.source.snapshotDate).toBe('2026-12-17');
    for (const page of Object.values(szseFixture.source.originalFiles)) {
      expect(page.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(page.pagecount).toBe(40);
      expect(page.recordcount).toBe(784);
    }

    const expectedByCategory = {
      股票基金: { code: '158000', assetClass: 'stock', currencyCategory: 'unknown', scale: '2,192.58' },
      债券基金: { code: '159110', assetClass: 'bond', currencyCategory: 'unknown', scale: '2,318.70' },
      货币市场基金: { code: '159001', assetClass: 'money', currencyCategory: 'money_market', scale: '4,626.86' },
      其它基金: { code: '158042', assetClass: 'other', currencyCategory: 'unknown', scale: '38,028.15' },
    } as const;

    for (const [categoryLabel, expected] of Object.entries(expectedByCategory)) {
      const listing = normalizeSzseRow(categoryLabel);
      expect(listing).toMatchObject({
        assetType: 'etf',
        exchange: 'SZSE',
        code: expected.code,
        categoryCode: null,
        categoryLabel,
        assetClass: expected.assetClass,
        // 深交所 tzlb 不区分境内/跨境；名称里出现“港股通/恒生”也不推断市场范围。
        marketScope: 'unknown',
        currencyCategory: expected.currencyCategory,
        etfStyle: 'unknown',
        fullName: null,
        fundManager: null,
        trusteeName: null,
        listingStatus: 'unknown',
        strategyType: null,
        replicationMethod: null,
        currentScaleText: expected.scale,
        navDetailParameter: `/ShowReport/data?SHOWTYPE=JSON&CATALOGID=fund_jjjz&TABKEY=tab1&loading=first&txtDm=${expected.code}`,
        sourceEvidence: { endpoint: SZSE_ETF_API_URL, queryId: 'CATALOGID=1000_lf', requestParams: { ...SZSE_ETF_QUERY }, responseSnapshotDate: '2026-12-17' },
      });
      expect(listing.benchmark).toEqual({
        indexCode: null,
        indexName: null,
        provider: null,
        methodologyVersion: null,
        returnType: null,
        currency: null,
        fxHedged: null,
      });
      expect(listing.classificationSource).toEqual({
        exchange: 'SZSE',
        field: 'tzlb',
        value: categoryLabel,
        referenceUrl: 'https://fund.szse.cn/api/report/ShowReport/data',
      });
      expect(classifyOfficialEtfListing(listing)).toEqual(resolveOfficialEtfClassification('SZSE', null, categoryLabel));
    }

    // 名称含“港股通”（跨境语义）的 158000 与含“恒生科技”的 158042 都保持 marketScope=unknown。
    expect(normalizeSzseRow('股票基金').shortName).toBe('港股通金融ETF鹏华');
    expect(normalizeSzseRow('其它基金').shortName).toBe('恒生科技ETF富国');
    expect(normalizeSzseRow('股票基金').marketScope).toBe('unknown');
    expect(normalizeSzseRow('其它基金').marketScope).toBe('unknown');
  });

  it('keeps an official SZSE tzlb option without real rows as UNKNOWN instead of guessing', () => {
    const option = fieldLevelFixture.szseOfficialFieldOption;
    expect(option.officialValue).toBe('混合基金');
    expect(option.sourcePageSha256).toMatch(/^[0-9a-f]{64}$/);

    const listing = normalizeSzseEtfRow(option.carrierRow, null, szseFixture.source.snapshotDate);
    expect(listing).toMatchObject({
      code: '158000',
      categoryLabel: '混合基金',
      assetClass: 'unknown',
      marketScope: 'unknown',
      currencyCategory: 'unknown',
      etfStyle: 'unknown',
    });
    expect(listing.classificationSource).toEqual({
      exchange: 'SZSE',
      field: 'tzlb',
      value: '混合基金',
      referenceUrl: 'https://fund.szse.cn/api/report/ShowReport/data',
    });
  });
});
