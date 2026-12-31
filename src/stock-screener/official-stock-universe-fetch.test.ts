import { describe, expect, it, vi } from 'vitest';
import {
  fetchOfficialStockUniverse,
  type OfficialStockUniverseRequest,
} from './official-stock-universe-fetch';
import {
  STOCK_EXCHANGE_COVERAGE,
  STOCK_TECHNICAL_SCREENING_GATE,
  StockUniverseError,
} from './official-stock-universe';

const sseListed = {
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
};

const sseBShare = {
  STOCK_TYPE: '2',
  LIST_BOARD: '1',
  A_STOCK_CODE: '600054',
  B_STOCK_CODE: '900942',
  SEC_NAME_CN: '黄山Ｂ股',
  COMPANY_ABBR: '黄山Ｂ股',
  STATE_CODE: '2',
  STATE_CODE_STOCK: '4',
  LIST_DATE: '19960101',
  DELIST_DATE: '-',
};

const sseDelisted = {
  ...sseListed,
  A_STOCK_CODE: '600001',
  SEC_NAME_CN: '-',
  COMPANY_ABBR: '邯郸钢铁',
  STATE_CODE: '3',
  STATE_CODE_STOCK: '6',
  LIST_DATE: '19980122',
};

const szseRowA = {
  bk: '主板',
  agdm: '000001',
  agjc: "<a href='http://www.szse.cn/x'><u>平安银行</u></a>",
  agssrq: '1991-04-03',
};

const szseRowB = {
  bk: '创业板',
  agdm: '300750',
  agjc: "<a href='http://www.szse.cn/x'><u>宁德时代</u></a>",
  agssrq: '2018-06-11',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function ssePage(pageNo: number, pageSize: number, pageCount: number, total: number, data: unknown[]): Response {
  return jsonResponse({ pageHelp: { pageNo, pageSize, pageCount, total, data } });
}

function szsePage(
  pageNo: number,
  pagesize: number,
  pagecount: number,
  recordcount: number,
  data: unknown[],
  snapshotDate = '2026-12-31 ',
): Response {
  return jsonResponse([{
    metadata: {
      catalogid: '1110',
      tabkey: 'tab1',
      pageno: pageNo,
      pagesize,
      pagecount,
      recordcount,
      subname: snapshotDate,
    },
    data,
  }]);
}

async function captureStockError(action: () => Promise<unknown>): Promise<StockUniverseError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(StockUniverseError);
    return error as StockUniverseError;
  }
  throw new Error('Expected StockUniverseError');
}

describe('fetchOfficialStockUniverse', () => {
  it('fetches both official exchanges, validates pagination, excludes B-share rows explicitly and freezes the snapshot', async () => {
    const calls: Array<{ url: URL; init: RequestInit; label: string }> = [];
    const request: OfficialStockUniverseRequest = vi.fn(async (input, init, label) => {
      const url = new URL(String(input));
      calls.push({ url, init, label });
      if (url.hostname === 'query.sse.com.cn') {
        const pageNo = Number(url.searchParams.get('pageHelp.pageNo'));
        return pageNo === 1
          ? ssePage(1, 2, 2, 3, [sseListed, sseBShare])
          : ssePage(2, 2, 2, 3, [sseDelisted]);
      }
      if (url.hostname === 'www.szse.cn') {
        const pageNo = Number(url.searchParams.get('PAGENO'));
        return pageNo === 1
          ? szsePage(1, 1, 2, 2, [szseRowA])
          : szsePage(2, 1, 2, 2, [szseRowB]);
      }
      throw new Error(`Unexpected host: ${url.hostname}`);
    });

    const snapshot = await fetchOfficialStockUniverse(
      new AbortController().signal,
      request,
      () => '2026-12-31T00:00:00.000Z',
    );

    expect(snapshot.schemaVersion).toBe(1);
    expect(snapshot.fetchedAt).toBe('2026-12-31T00:00:00.000Z');
    expect(snapshot.sse).toMatchObject({
      exchange: 'SSE',
      endpoint: 'https://query.sse.com.cn/sseQuery/commonQuery.do',
      queryId: 'COMMON_SSE_CP_GPJCTPZ_GPLB_GP_L',
      requestedAt: '2026-12-31T00:00:00.000Z',
      snapshotDate: null,
      pageSize: 2,
      pageCount: 2,
      total: 3,
      fetchedRowCount: 3,
      excludedNonAShareRowCount: 1,
    });
    expect(snapshot.sse.rows.map((row) => row.code)).toEqual(['600000', '600001']);
    expect(snapshot.szse).toMatchObject({
      exchange: 'SZSE',
      endpoint: 'https://www.szse.cn/api/report/ShowReport/data',
      queryId: 'CATALOGID=1110&TABKEY=tab1',
      snapshotDate: '2026-12-31',
      pageSize: 1,
      pageCount: 2,
      total: 2,
      fetchedRowCount: 2,
      excludedNonAShareRowCount: 0,
    });
    expect(snapshot.szse.rows.map((row) => row.code)).toEqual(['000001', '300750']);
    expect(snapshot.rows.map((row) => row.code)).toEqual(['600000', '600001', '000001', '300750']);
    expect(snapshot.exchangeCoverage).toBe(STOCK_EXCHANGE_COVERAGE);
    expect(snapshot.technicalScreening).toBe(STOCK_TECHNICAL_SCREENING_GATE);
    expect(snapshot.technicalScreening).toMatchObject({
      adjustmentBasis: 'UNFROZEN',
      technicalScreeningAllowed: false,
      strategyMatchAllowed: false,
    });

    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.sse)).toBe(true);
    expect(Object.isFrozen(snapshot.szse)).toBe(true);
    expect(Object.isFrozen(snapshot.sse.rows)).toBe(true);
    expect(Object.isFrozen(snapshot.szse.rows)).toBe(true);
    expect(Object.isFrozen(snapshot.rows)).toBe(true);
    expect(Object.isFrozen(snapshot.rows[0])).toBe(true);
    expect(Object.isFrozen(snapshot.rows[0].sourceEvidence)).toBe(true);
    expect(Object.isFrozen(snapshot.rows[0].raw)).toBe(true);

    expect(calls).toHaveLength(4);
    expect(calls.map((call) => call.url.hostname)).toEqual([
      'query.sse.com.cn', 'query.sse.com.cn', 'www.szse.cn', 'www.szse.cn',
    ]);
    const sseCall = calls[0];
    expect(sseCall.url.searchParams.get('sqlId')).toBe('COMMON_SSE_CP_GPJCTPZ_GPLB_GP_L');
    expect(sseCall.url.searchParams.get('isPagination')).toBe('true');
    expect(sseCall.url.searchParams.get('pageHelp.pageSize')).toBe('2000');
    expect(sseCall.url.searchParams.get('pageHelp.pageNo')).toBe('1');
    expect(sseCall.url.searchParams.get('pageHelp.beginPage')).toBe('1');
    expect(sseCall.url.searchParams.get('pageHelp.endPage')).toBe('1');
    expect(new Headers(sseCall.init.headers).get('referer')).toBe('https://www.sse.com.cn/');
    expect(calls[1].url.searchParams.get('pageHelp.pageNo')).toBe('2');
    expect(snapshot.sse.rows[1].sourceEvidence.requestParams['pageHelp.pageNo']).toBe('2');

    const szseCall = calls[2];
    expect(szseCall.url.searchParams.get('SHOWTYPE')).toBe('JSON');
    expect(szseCall.url.searchParams.get('CATALOGID')).toBe('1110');
    expect(szseCall.url.searchParams.get('TABKEY')).toBe('tab1');
    expect(szseCall.url.searchParams.get('PAGENO')).toBe('1');
    expect(new Headers(szseCall.init.headers).get('referer')).toBe('https://www.szse.cn/');
    expect(calls[3].url.searchParams.get('PAGENO')).toBe('2');
    expect(snapshot.szse.rows[1].sourceEvidence.requestParams.PAGENO).toBe('2');
  });

  it('rejects an aborted signal before reaching either source', async () => {
    const controller = new AbortController();
    controller.abort();
    const request = vi.fn();
    const error = await captureStockError(() => fetchOfficialStockUniverse(
      controller.signal,
      request as unknown as OfficialStockUniverseRequest,
    ));
    expect(error.code).toBe('ABORTED');
    expect(request).not.toHaveBeenCalled();
  });

  it('stops on an SSE HTTP error and does not return partial success', async () => {
    const requestedHosts: string[] = [];
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      requestedHosts.push(new URL(String(input)).hostname);
      return new Response(null, { status: 503 });
    });
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('HTTP_ERROR');
    expect(error.details.status).toBe(503);
    expect(requestedHosts).toEqual(['query.sse.com.cn']);
  });

  it('wraps transport errors carrying an HTTP status as diagnostic HTTP_ERROR', async () => {
    const request: OfficialStockUniverseRequest = vi.fn(async (_input, _init, label) => {
      throw new Error(`${label} HTTP 502`);
    });
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('HTTP_ERROR');
    expect(error.details.status).toBe(502);
    expect(error.message).toContain('502');
  });

  it('rejects non-JSON official responses with INVALID_OFFICIAL_PAYLOAD', async () => {
    const request: OfficialStockUniverseRequest = vi.fn(async () => new Response('not-json', { status: 200 }));
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('INVALID_OFFICIAL_PAYLOAD');
    expect(error.message).toContain('SSE 股票列表');
  });

  it('rejects incomplete pages instead of returning partial pagination', async () => {
    const request: OfficialStockUniverseRequest = vi.fn(async () => ssePage(1, 2, 2, 3, [sseListed]));
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('INVALID_PAGE_METADATA');
    expect(error.details).toMatchObject({ label: 'SSE stock', rowCount: 1, expectedRows: 2 });
  });

  it('rejects pagination metadata that changes between SSE pages', async () => {
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname !== 'query.sse.com.cn') throw new Error('SZSE must not be requested after SSE failure');
      return Number(url.searchParams.get('pageHelp.pageNo')) === 1
        ? ssePage(1, 1, 2, 2, [sseListed])
        : ssePage(2, 2, 2, 4, [sseListed, sseDelisted]);
    });
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('PAGE_SEQUENCE_MISMATCH');
    expect(error.details).toMatchObject({ exchange: 'SSE', requestedPage: 2 });
  });

  it('rejects duplicate stock codes within an exchange', async () => {
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname !== 'query.sse.com.cn') throw new Error('unexpected SZSE request');
      return Number(url.searchParams.get('pageHelp.pageNo')) === 1
        ? ssePage(1, 1, 2, 2, [sseListed])
        : ssePage(2, 1, 2, 2, [sseListed]);
    });
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('DUPLICATE_CODE');
    expect(error.details).toEqual({ exchange: 'SSE', code: '600000' });
  });

  it('rejects unknown SSE STOCK_TYPE rows explicitly', async () => {
    const request: OfficialStockUniverseRequest = vi.fn(async () => ssePage(1, 1, 1, 1, [
      { ...sseListed, STOCK_TYPE: '9' },
    ]));
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('INVALID_ROW');
    expect(error.message).toContain('STOCK_TYPE');
  });

  it('rejects SZSE snapshots without a verifiable snapshot date', async () => {
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'query.sse.com.cn') return ssePage(1, 1, 1, 1, [sseListed]);
      return szsePage(1, 20, 1, 1, [szseRowA], 'not-a-date');
    });
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('INVALID_OFFICIAL_PAYLOAD');
    expect(error.message).toContain('快照日期');
  });

  it('rejects SZSE pagination metadata that changes between pages', async () => {
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'query.sse.com.cn') return ssePage(1, 1, 1, 1, [sseListed]);
      const pageNo = Number(url.searchParams.get('PAGENO'));
      return pageNo === 1
        ? szsePage(1, 1, 2, 2, [szseRowA])
        : szsePage(2, 1, 2, 2, [szseRowB], '2026-12-30 ');
    });
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('PAGE_SEQUENCE_MISMATCH');
    expect(error.details).toMatchObject({ exchange: 'SZSE', requestedPage: 2 });
  });
});
