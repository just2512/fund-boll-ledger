import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  assertStockTechnicalScreeningAllowed,
  classifySseStockType,
  DEFAULT_STOCK_UNIVERSE_FILTER_POLICY,
  filterStockUniverse,
  normalizeSseStockRow,
  normalizeSzseStockRow,
  parseSseStockPage,
  parseSzseStockPage,
  SSE_STOCK_QUERY,
  STOCK_EXCHANGE_COVERAGE,
  STOCK_TECHNICAL_SCREENING_GATE,
  StockUniverseError,
  SZSE_STOCK_QUERY,
  type OfficialStockListing,
  type StockRowNormalizationContext,
} from './official-stock-universe';

interface SseFixture {
  pageHelp: {
    pageNo: number;
    pageSize: number;
    pageCount: number;
    total: number;
    data: Array<Record<string, unknown>>;
  };
}

type SzseFixture = Array<{ data: Array<Record<string, unknown>> }>;

function loadFixture<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')) as T;
}

const ssePage1 = loadFixture<SseFixture>('sse-stock-page-1.json');
const ssePage3 = loadFixture<SseFixture>('sse-stock-page-3.json');
const szsePage1 = loadFixture<SzseFixture>('szse-stock-page-1.json');

function sseRawByCode(code: string): Record<string, unknown> {
  const row = [...ssePage1.pageHelp.data, ...ssePage3.pageHelp.data]
    .find((item) => item.A_STOCK_CODE === code);
  if (!row) throw new Error(`SSE fixture missing ${code}`);
  return row;
}

function szseRawByCode(code: string): Record<string, unknown> {
  const row = szsePage1[0].data.find((item) => item.agdm === code);
  if (!row) throw new Error(`SZSE fixture missing ${code}`);
  return row;
}

const sseContext: StockRowNormalizationContext = {
  requestedAt: '2026-12-31T00:00:00.000Z',
  requestParams: { ...SSE_STOCK_QUERY },
  responseSnapshotDate: null,
};

const szseContext: StockRowNormalizationContext = {
  requestedAt: '2026-12-31T00:00:00.000Z',
  requestParams: { ...SZSE_STOCK_QUERY, PAGENO: '1' },
  responseSnapshotDate: '2026-12-31',
};

function sseRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    STOCK_TYPE: '1',
    LIST_BOARD: '1',
    A_STOCK_CODE: '600000',
    B_STOCK_CODE: '-',
    SEC_NAME_CN: '浦发银行',
    COMPANY_ABBR: '浦发银行',
    STATE_CODE: '2',
    STATE_CODE_STOCK: '4',
    LIST_DATE: '19991110',
    DELIST_DATE: '-',
    ...overrides,
  };
}

function szseRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    bk: '主板',
    agdm: '000001',
    agjc: "<a href='http://www.szse.cn/x' target='_blank'><u>平安银行</u></a>",
    agssrq: '1991-04-03',
    ...overrides,
  };
}

function captureStockError(action: () => unknown): StockUniverseError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(StockUniverseError);
    return error as StockUniverseError;
  }
  throw new Error('Expected StockUniverseError');
}

describe('stock universe source constants and gates', () => {
  it('defines the official SSE/SZSE stock list endpoints and query parameters', () => {
    expect(SSE_STOCK_QUERY.sqlId).toBe('COMMON_SSE_CP_GPJCTPZ_GPLB_GP_L');
    expect(SSE_STOCK_QUERY.isPagination).toBe('true');
    expect(SZSE_STOCK_QUERY).toEqual({ SHOWTYPE: 'JSON', CATALOGID: '1110', TABKEY: 'tab1' });
    expect(STOCK_EXCHANGE_COVERAGE).toEqual({ SSE: 'SUPPORTED', SZSE: 'SUPPORTED', BSE: 'BLOCKED' });
  });

  it('blocks technical screening and strategy MATCH until the stock adjustment basis is frozen', () => {
    expect(STOCK_TECHNICAL_SCREENING_GATE).toMatchObject({
      adjustmentBasis: 'UNFROZEN',
      technicalScreeningAllowed: false,
      strategyMatchAllowed: false,
    });
    const error = captureStockError(() => assertStockTechnicalScreeningAllowed());
    expect(error.code).toBe('SCREENING_BLOCKED');
    expect(error.message).toContain('复权口径尚未冻结');
  });
});

describe('official stock page parsing', () => {
  it('parses the real SSE page fixtures and validates page metadata', () => {
    const page1 = parseSseStockPage(ssePage1);
    expect(page1).toMatchObject({ pageNo: 1, pageSize: 25, pageCount: 101, total: 2523, snapshotDate: null });
    expect(page1.rows).toHaveLength(25);
    expect(Object.isFrozen(page1)).toBe(true);
    expect(Object.isFrozen(page1.rows)).toBe(true);

    const page3 = parseSseStockPage(ssePage3);
    expect(page3).toMatchObject({ pageNo: 3, pageSize: 25, pageCount: 101, total: 2523 });
    expect(page3.rows.some((row) => row.A_STOCK_CODE === '600079')).toBe(true);
  });

  it('parses the real SZSE 1110 tab1 page fixture', () => {
    const page = parseSzseStockPage(szsePage1);
    expect(page).toMatchObject({
      pageNo: 1, pageSize: 20, pageCount: 146, total: 2907, snapshotDate: '2026-12-31',
    });
    expect(page.rows).toHaveLength(20);
  });

  it('rejects SSE pages whose metadata contradicts the returned rows', () => {
    const payload = (pageHelp: Record<string, unknown>) => ({ pageHelp });
    expect(captureStockError(() => parseSseStockPage({ pageHelp: { pageNo: 1, pageSize: 2, pageCount: 2, total: 5, data: [{}, {}] } })).code)
      .toBe('INVALID_PAGE_METADATA');
    expect(captureStockError(() => parseSseStockPage(payload({ pageNo: 2, pageSize: 2, pageCount: 1, total: 2, data: [{}] }))).code)
      .toBe('INVALID_PAGE_METADATA');
    expect(captureStockError(() => parseSseStockPage(payload({ pageNo: 1, pageSize: 2, pageCount: 1, total: 2, data: [{}] }))).code)
      .toBe('INVALID_PAGE_METADATA');
    expect(captureStockError(() => parseSseStockPage({ pageHelp: { pageNo: 1, pageSize: 25, pageCount: 1, total: 1, data: 'nope' } })).code)
      .toBe('INVALID_OFFICIAL_PAYLOAD');
    expect(captureStockError(() => parseSseStockPage(null)).code).toBe('INVALID_OFFICIAL_PAYLOAD');
  });

  it('rejects SZSE envelopes, wrong reports, and incomplete pages', () => {
    const table = (metadata: Record<string, unknown>, data: unknown[]) => [{
      metadata: { catalogid: '1110', tabkey: 'tab1', pageno: 1, pagesize: 20, pagecount: 1, recordcount: data.length, subname: '2026-12-31 ', ...metadata },
      data,
    }];
    expect(captureStockError(() => parseSzseStockPage([])).code).toBe('INVALID_OFFICIAL_PAYLOAD');
    expect(captureStockError(() => parseSzseStockPage(table({ catalogid: '1000_lf' }, [{}]))).code).toBe('INVALID_OFFICIAL_PAYLOAD');
    expect(captureStockError(() => parseSzseStockPage(table({ tabkey: 'tab2' }, [{}]))).code).toBe('INVALID_OFFICIAL_PAYLOAD');
    expect(captureStockError(() => parseSzseStockPage(table({ recordcount: 2 }, [{}]))).code).toBe('INVALID_PAGE_METADATA');
    expect(captureStockError(() => parseSzseStockPage(table({ pagecount: 2, recordcount: 5, pagesize: 2 }, [{}, {}]))).code)
      .toBe('INVALID_PAGE_METADATA');
  });
});

describe('SSE stock row normalization', () => {
  it('classifies A-share, B-share and invalid STOCK_TYPE rows', () => {
    expect(classifySseStockType(sseRow())).toBe('a_share');
    expect(classifySseStockType(sseRow({ STOCK_TYPE: '8' }))).toBe('a_share');
    expect(classifySseStockType(sseRow({ STOCK_TYPE: '2', A_STOCK_CODE: '-' }))).toBe('b_share');
    expect(captureStockError(() => classifySseStockType(sseRow({ STOCK_TYPE: '9' }))).code).toBe('INVALID_ROW');
    expect(captureStockError(() => classifySseStockType({})).code).toBe('INVALID_ROW');
    expect(captureStockError(() => normalizeSseStockRow(sseRow({ STOCK_TYPE: '2' }), sseContext)).code).toBe('INVALID_ROW');
  });

  it('normalizes a real main-board listed row from the official SSE fixture', () => {
    const row = normalizeSseStockRow(sseRawByCode('600000'), sseContext);
    expect(row).toMatchObject({
      assetType: 'stock',
      exchange: 'SSE',
      code: '600000',
      name: '浦发银行',
      board: 'main',
      listingDate: '1999-11-10',
      listingStatus: 'listed',
      stStatus: 'not_st',
      delistingPeriod: 'unknown',
      suspensionStatus: 'unknown',
    });
    expect(row.statusEvidence.listingStatus).toEqual({ field: 'STATE_CODE/STATE_CODE_STOCK', value: '2/4' });
    expect(row.statusEvidence.delistingPeriod).toBeNull();
    expect(row.statusEvidence.suspensionStatus).toBeNull();
    expect(row.sourceEvidence).toMatchObject({
      exchange: 'SSE',
      queryId: 'COMMON_SSE_CP_GPJCTPZ_GPLB_GP_L',
      requestedAt: '2026-12-31T00:00:00.000Z',
      responseSnapshotDate: null,
    });
    expect(Object.isFrozen(row)).toBe(true);
    expect(Object.isFrozen(row.sourceEvidence)).toBe(true);
    expect(Object.isFrozen(row.raw)).toBe(true);
  });

  it('normalizes real ST rows from the official SSE fixture', () => {
    const st = normalizeSseStockRow(sseRawByCode('600079'), sseContext);
    expect(st).toMatchObject({ code: '600079', name: 'ST人福', listingStatus: 'listed', stStatus: 'st' });
    const starSt = normalizeSseStockRow(sseRawByCode('600084'), sseContext);
    expect(starSt).toMatchObject({ code: '600084', name: '*ST尼雅', stStatus: 'st' });
  });

  it('normalizes a real delisted row from the official SSE fixture without guessing ST', () => {
    const row = normalizeSseStockRow(sseRawByCode('600001'), sseContext);
    expect(row).toMatchObject({
      code: '600001',
      name: '邯郸钢铁',
      listingStatus: 'delisted',
      stStatus: 'unknown',
      listingDate: '1998-01-22',
    });
    expect(row.statusEvidence.listingStatus).toEqual({ field: 'STATE_CODE/STATE_CODE_STOCK', value: '3/6' });
  });

  it('maps STAR board rows and keeps unknown board codes UNKNOWN', () => {
    const star = normalizeSseStockRow(sseRow({
      STOCK_TYPE: '8', LIST_BOARD: '2', A_STOCK_CODE: '688001', SEC_NAME_CN: '华兴源创', COMPANY_ABBR: '华兴源创', LIST_DATE: '20190722',
    }), sseContext);
    expect(star).toMatchObject({ code: '688001', board: 'star', listingStatus: 'listed', stStatus: 'not_st' });
    const unknownBoard = normalizeSseStockRow(sseRow({ LIST_BOARD: '9' }), sseContext);
    expect(unknownBoard.board).toBe('unknown');
  });

  it('rejects invalid codes, exchange mismatches, missing names and invalid dates', () => {
    expect(captureStockError(() => normalizeSseStockRow(sseRow({ A_STOCK_CODE: '60000' }), sseContext)).code).toBe('INVALID_ROW');
    expect(captureStockError(() => normalizeSseStockRow(sseRow({ A_STOCK_CODE: '000001' }), sseContext)).code).toBe('EXCHANGE_MISMATCH');
    expect(captureStockError(() => normalizeSseStockRow(sseRow({ SEC_NAME_CN: '-', COMPANY_ABBR: '-' }), sseContext)).code).toBe('INVALID_ROW');
    expect(captureStockError(() => normalizeSseStockRow(sseRow({ LIST_DATE: '20260230' }), sseContext)).code).toBe('INVALID_DATE');
    expect(captureStockError(() => normalizeSseStockRow(sseRow({ LIST_DATE: '2026-01-01' }), sseContext)).code).toBe('INVALID_DATE');
  });

  it('keeps status UNKNOWN when official fields conflict or use an unrecognized state code', () => {
    const conflict = normalizeSseStockRow(sseRow({ SEC_NAME_CN: 'ST测试', COMPANY_ABBR: 'ST测试' }), sseContext);
    expect(conflict.listingStatus).toBe('listed');
    expect(conflict.stStatus).toBe('unknown');
    expect(conflict.statusEvidence.stStatus?.value).toBe('2|st_prefix');

    const unknownState = normalizeSseStockRow(sseRow({ STATE_CODE: '5', STATE_CODE_STOCK: '7' }), sseContext);
    expect(unknownState.listingStatus).toBe('unknown');
    expect(unknownState.stStatus).toBe('unknown');
    expect(unknownState.statusEvidence.listingStatus?.value).toBe('5/7');
  });
});

describe('SZSE stock row normalization', () => {
  it('normalizes real listed and ST rows from the official SZSE fixture', () => {
    const normal = normalizeSzseStockRow(szseRawByCode('000001'), szseContext);
    expect(normal).toMatchObject({
      assetType: 'stock',
      exchange: 'SZSE',
      code: '000001',
      name: '平安银行',
      board: 'main',
      listingDate: '1991-04-03',
      listingStatus: 'listed',
      stStatus: 'not_st',
      delistingPeriod: 'unknown',
      suspensionStatus: 'unknown',
    });
    expect(normal.statusEvidence.delistingPeriod).toBeNull();
    expect(normal.statusEvidence.suspensionStatus).toBeNull();
    expect(normal.sourceEvidence).toMatchObject({
      exchange: 'SZSE',
      queryId: 'CATALOGID=1110&TABKEY=tab1',
      responseSnapshotDate: '2026-12-31',
    });
    expect(Object.isFrozen(normal)).toBe(true);
    expect(Object.isFrozen(normal.raw)).toBe(true);

    const st = normalizeSzseStockRow(szseRawByCode('000010'), szseContext);
    expect(st).toMatchObject({ code: '000010', name: '*ST美丽', stStatus: 'st', listingStatus: 'listed' });
  });

  it('normalizes ChiNext rows, decodes HTML entities and keeps unknown boards UNKNOWN', () => {
    const chinext = normalizeSzseStockRow(szseRow({
      bk: '创业板', agdm: '300750', agjc: '<a><u>宁德时代</u></a>', agssrq: '2018-06-11',
    }), szseContext);
    expect(chinext).toMatchObject({ code: '300750', name: '宁德时代', board: 'chinext', listingStatus: 'listed' });

    const entity = normalizeSzseStockRow(szseRow({ agjc: '<a><u>测试&amp;股份</u></a>' }), szseContext);
    expect(entity.name).toBe('测试&股份');

    const unknownBoard = normalizeSzseStockRow(szseRow({ bk: '其他' }), szseContext);
    expect(unknownBoard.board).toBe('unknown');

    const noDate = normalizeSzseStockRow(szseRow({ agssrq: '-' }), szseContext);
    expect(noDate.listingDate).toBeNull();
  });

  it('rejects invalid codes, exchange mismatches, missing names and invalid dates', () => {
    expect(captureStockError(() => normalizeSzseStockRow(szseRow({ agdm: '00001' }), szseContext)).code).toBe('INVALID_ROW');
    expect(captureStockError(() => normalizeSzseStockRow(szseRow({ agdm: '600000' }), szseContext)).code).toBe('EXCHANGE_MISMATCH');
    expect(captureStockError(() => normalizeSzseStockRow(szseRow({ agdm: '830001' }), szseContext)).code).toBe('EXCHANGE_MISMATCH');
    expect(captureStockError(() => normalizeSzseStockRow(szseRow({ agjc: '平安银行' }), szseContext)).code).toBe('INVALID_ROW');
    expect(captureStockError(() => normalizeSzseStockRow(szseRow({ agjc: '' }), szseContext)).code).toBe('INVALID_ROW');
    expect(captureStockError(() => normalizeSzseStockRow(szseRow({ agssrq: '2026-02-30' }), szseContext)).code).toBe('INVALID_DATE');
  });
});

describe('stock status filtering', () => {
  function buildRows(): OfficialStockListing[] {
    return [
      normalizeSseStockRow(sseRow(), sseContext),
      normalizeSseStockRow(sseRow({
        A_STOCK_CODE: '600079', SEC_NAME_CN: 'ST人福', COMPANY_ABBR: 'ST人福', STATE_CODE: '7', STATE_CODE_STOCK: '8',
      }), sseContext),
      normalizeSseStockRow(sseRow({
        A_STOCK_CODE: '600001', SEC_NAME_CN: '-', COMPANY_ABBR: '邯郸钢铁', STATE_CODE: '3', STATE_CODE_STOCK: '6',
      }), sseContext),
      normalizeSseStockRow(sseRow({
        A_STOCK_CODE: '600002', SEC_NAME_CN: '未知状态', COMPANY_ABBR: '未知状态', STATE_CODE: '5', STATE_CODE_STOCK: '7',
      }), sseContext),
      normalizeSseStockRow(sseRow({
        A_STOCK_CODE: '605001', SEC_NAME_CN: '新股测试', COMPANY_ABBR: '新股测试', LIST_DATE: '20261220',
      }), sseContext),
      normalizeSseStockRow(sseRow({
        A_STOCK_CODE: '605002', SEC_NAME_CN: '无日期', COMPANY_ABBR: '无日期', LIST_DATE: '-',
      }), sseContext),
      normalizeSseStockRow(sseRow({
        A_STOCK_CODE: '605003', SEC_NAME_CN: '边界日', COMPANY_ABBR: '边界日', LIST_DATE: '20261201',
      }), sseContext),
    ];
  }

  it('excludes positively identified ST and delisted rows and reports unknown status counts', () => {
    const rows = buildRows();
    const result = filterStockUniverse(rows);
    expect(result.included.map((row) => row.code)).toEqual(['600000', '600002', '605001', '605002', '605003']);
    expect(result.excluded).toEqual([
      { exchange: 'SSE', code: '600079', name: 'ST人福', reasons: ['st'] },
      { exchange: 'SSE', code: '600001', name: '邯郸钢铁', reasons: ['not_listed'] },
    ]);
    expect(result.unknownStatusCounts).toEqual({
      stStatus: 2,
      delistingPeriod: rows.length,
      suspensionStatus: rows.length,
      listingStatus: 1,
    });
    expect(result.policy).toEqual(DEFAULT_STOCK_UNIVERSE_FILTER_POLICY);
  });

  it('keeps UNKNOWN rows visible by default and can strictly exclude them with reasons', () => {
    const rows = buildRows();
    const strict = filterStockUniverse(rows, { excludeUnknownStatuses: true });
    expect(strict.included).toEqual([]);
    const unknownRow = strict.excluded.find((item) => item.code === '600002');
    expect(unknownRow?.reasons).toEqual([
      'st_status_unknown',
      'delisting_period_status_unknown',
      'suspended_status_unknown',
      'listing_status_unknown',
    ]);
    const listedRow = strict.excluded.find((item) => item.code === '600000');
    expect(listedRow?.reasons).toEqual(['delisting_period_status_unknown', 'suspended_status_unknown']);
  });

  it('excludes new listings within the explicit as-of window and keeps the boundary day', () => {
    const result = filterStockUniverse(buildRows(), { excludeNewListingsWithinDays: 30, asOf: '2026-12-31' });
    expect(result.included.map((row) => row.code)).toEqual(['600000', '600002', '605003']);
    expect(result.excluded.find((item) => item.code === '605001')?.reasons).toEqual(['new_listing']);
    expect(result.excluded.find((item) => item.code === '605002')?.reasons).toEqual(['listing_date_unknown']);
  });

  it('returns frozen results and never mutates input rows or the default policy', () => {
    const rows = buildRows();
    const snapshot = rows.map((row) => row.code);
    const result = filterStockUniverse(rows, { excludeSt: false });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.included)).toBe(true);
    expect(Object.isFrozen(result.excluded)).toBe(true);
    expect(Object.isFrozen(result.excluded[0].reasons)).toBe(true);
    expect(Object.isFrozen(result.unknownStatusCounts)).toBe(true);
    expect(Object.isFrozen(result.policy)).toBe(true);
    expect(rows.map((row) => row.code)).toEqual(snapshot);
    expect(DEFAULT_STOCK_UNIVERSE_FILTER_POLICY).toMatchObject({
      excludeSt: true, excludeDelistingPeriod: true, excludeSuspended: true, excludeDelisted: true,
      excludeNewListingsWithinDays: 0, asOf: null, excludeUnknownStatuses: false,
    });
    expect(result.included.some((row) => row.code === '600079')).toBe(true);
  });

  it('rejects invalid filter policies with INVALID_FILTER diagnostics', () => {
    const rows = buildRows();
    expect(captureStockError(() => filterStockUniverse(rows, { excludeNewListingsWithinDays: -1 })).code).toBe('INVALID_FILTER');
    expect(captureStockError(() => filterStockUniverse(rows, { excludeNewListingsWithinDays: 1.5 })).code).toBe('INVALID_FILTER');
    expect(captureStockError(() => filterStockUniverse(rows, { excludeNewListingsWithinDays: 10 })).code).toBe('INVALID_FILTER');
    expect(captureStockError(() => filterStockUniverse(rows, { asOf: '2026-02-30' })).code).toBe('INVALID_FILTER');
  });
});
