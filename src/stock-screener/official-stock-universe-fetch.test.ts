import { describe, expect, it, vi } from 'vitest';
import {
  fetchOfficialStockUniverse,
  type OfficialStockUniverseRequest,
} from './official-stock-universe-fetch';
import {
  STOCK_EXCHANGE_COVERAGE,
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

function sseSuspensionPage(
  pageNo: number,
  pageSize: number,
  pageCount: number,
  total: number,
  data: unknown[],
): Response {
  return jsonResponse({ pageHelp: { pageNo, pageSize, pageCount, total, data } });
}

function szseStatusPage(
  tabKey: 'tab1' | 'tab2',
  pageNo: number,
  pagesize: number,
  pagecount: number,
  recordcount: number,
  data: unknown[],
  snapshotDate = '2026-12-31 ',
): Response {
  const table = (key: 'tab1' | 'tab2') => ({
    metadata: key === tabKey
      ? { catalogid: 'fxjsb', tabkey: key, pageno: pageNo, pagesize, pagecount, recordcount, subname: snapshotDate }
      : { catalogid: 'fxjsb', tabkey: key, pageno: 1, pagesize: 20, pagecount: 0, recordcount: 0, subname: snapshotDate },
    data: key === tabKey ? data : [],
  });
  return jsonResponse([table('tab1'), table('tab2')]);
}

function isSseSuspensionRequest(url: URL): boolean {
  return url.hostname === 'query.sse.com.cn' && url.searchParams.get('sqlId') === 'GW_PL_JYTS_TFPXX';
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

/** Minimal valid SZSE side (A-share list + fxjsb reports) so SSE-only failure tests stay deterministic. */
function validSzseResponse(url: URL): Response {
  if (url.searchParams.get('CATALOGID') === 'fxjsb') {
    const tabKey = url.searchParams.get('TABKEY') as 'tab1' | 'tab2';
    if (tabKey === 'tab2') return szseStatusPage('tab2', 1, 20, 0, 0, []);
    return szseStatusPage('tab1', 1, 20, 1, 1, [{ zqdm: '300750', gsjc: '<a><u>宁德时代</u></a>' }]);
  }
  return szsePage(1, 20, 1, 2, [szseRowA, szseRowB]);
}

function abortError(): DOMException {
  return new DOMException('aborted', 'AbortError');
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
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
        if (isSseSuspensionRequest(url)) {
          return sseSuspensionPage(1, 200, 1, 1, [
            { productCode: '600001', startStopDate: '20261201', endStopDate: '' },
          ]);
        }
        const pageNo = Number(url.searchParams.get('pageHelp.pageNo'));
        return pageNo === 1
          ? ssePage(1, 2, 2, 3, [sseListed, sseBShare])
          : ssePage(2, 2, 2, 3, [sseDelisted]);
      }
      if (url.hostname === 'www.szse.cn') {
        if (url.searchParams.get('CATALOGID') === 'fxjsb') {
          const tabKey = url.searchParams.get('TABKEY') as 'tab1' | 'tab2';
          if (tabKey === 'tab1') {
            return szseStatusPage('tab1', 1, 20, 1, 1, [
              { zqdm: '300750', gsjc: '<a><u>宁德时代</u></a>' },
            ]);
          }
          return szseStatusPage('tab2', 1, 20, 0, 0, []);
        }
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
    expect(snapshot.sse.rows[0].suspensionStatus).toBe('trading');
    expect(snapshot.sse.rows[0].statusEvidence.suspensionStatus).toEqual({
      field: 'GW_PL_JYTS_TFPXX', value: '20261231:not_in_suspension_list',
    });
    expect(snapshot.sse.rows[1].suspensionStatus).toBe('unknown');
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
    expect(snapshot.szse.rows[0]).toMatchObject({
      stStatus: 'not_st', delistingPeriod: 'no', suspensionStatus: 'unknown',
    });
    expect(snapshot.szse.rows[1]).toMatchObject({
      stStatus: 'st', delistingPeriod: 'no', suspensionStatus: 'unknown',
    });
    expect(snapshot.szse.rows[1].statusEvidence.stStatus).toEqual({
      field: 'CATALOGID=fxjsb&TABKEY=tab1', value: 'in_list',
    });
    expect(snapshot.rows.map((row) => row.code)).toEqual(['600000', '600001', '000001', '300750']);
    expect(snapshot.exchangeCoverage).toBe(STOCK_EXCHANGE_COVERAGE);
    expect('technicalScreening' in snapshot).toBe(false);
    expect(Object.keys(snapshot).sort()).toEqual([
      'exchangeCoverage', 'fetchedAt', 'rows', 'schemaVersion', 'sse', 'szse',
    ]);

    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.sse)).toBe(true);
    expect(Object.isFrozen(snapshot.szse)).toBe(true);
    expect(Object.isFrozen(snapshot.sse.rows)).toBe(true);
    expect(Object.isFrozen(snapshot.szse.rows)).toBe(true);
    expect(Object.isFrozen(snapshot.rows)).toBe(true);
    expect(Object.isFrozen(snapshot.rows[0])).toBe(true);
    expect(Object.isFrozen(snapshot.rows[0].sourceEvidence)).toBe(true);
    expect(Object.isFrozen(snapshot.rows[0].raw)).toBe(true);

    expect(calls).toHaveLength(7);
    const sseCalls = calls.filter((call) => call.url.hostname === 'query.sse.com.cn');
    const szseCalls = calls.filter((call) => call.url.hostname === 'www.szse.cn');
    expect(sseCalls).toHaveLength(3);
    expect(szseCalls).toHaveLength(4);
    const sseListCalls = sseCalls.filter((call) => !isSseSuspensionRequest(call.url));
    expect(sseListCalls.map((call) => call.url.searchParams.get('pageHelp.pageNo'))).toEqual(['1', '2']);
    const sseCall = sseListCalls[0];
    expect(sseCall.url.searchParams.get('sqlId')).toBe('COMMON_SSE_CP_GPJCTPZ_GPLB_GP_L');
    expect(sseCall.url.searchParams.get('isPagination')).toBe('true');
    expect(sseCall.url.searchParams.get('pageHelp.pageSize')).toBe('2000');
    expect(sseCall.url.searchParams.get('pageHelp.pageNo')).toBe('1');
    expect(sseCall.url.searchParams.get('pageHelp.beginPage')).toBe('1');
    expect(sseCall.url.searchParams.get('pageHelp.endPage')).toBe('1');
    expect(new Headers(sseCall.init.headers).get('referer')).toBe('https://www.sse.com.cn/');
    expect(sseListCalls[1].url.searchParams.get('pageHelp.pageNo')).toBe('2');
    expect(snapshot.sse.rows[1].sourceEvidence.requestParams['pageHelp.pageNo']).toBe('2');

    const suspensionCall = sseCalls.find((call) => isSseSuspensionRequest(call.url));
    expect(suspensionCall).toBeDefined();
    expect(suspensionCall!.url.hostname).toBe('query.sse.com.cn');
    expect(suspensionCall!.url.pathname).toBe('/commonSoaQuery.do');
    expect(suspensionCall!.url.searchParams.get('sqlId')).toBe('GW_PL_JYTS_TFPXX');
    expect(suspensionCall!.url.searchParams.get('isPagination')).toBe('true');
    expect(suspensionCall!.url.searchParams.get('startStopDate')).toBe('20261231');
    expect(suspensionCall!.url.searchParams.get('endStopDate')).toBe('');
    expect(suspensionCall!.url.searchParams.get('pageHelp.pageSize')).toBe('200');
    expect(new Headers(suspensionCall!.init.headers).get('referer')).toBe('https://www.sse.com.cn/');

    const szseListCalls = szseCalls.filter((call) => call.url.searchParams.get('CATALOGID') === '1110');
    expect(szseListCalls.map((call) => call.url.searchParams.get('PAGENO'))).toEqual(['1', '2']);
    const szseCall = szseListCalls[0];
    expect(szseCall.url.searchParams.get('SHOWTYPE')).toBe('JSON');
    expect(szseCall.url.searchParams.get('CATALOGID')).toBe('1110');
    expect(szseCall.url.searchParams.get('TABKEY')).toBe('tab1');
    expect(szseCall.url.searchParams.get('PAGENO')).toBe('1');
    expect(new Headers(szseCall.init.headers).get('referer')).toBe('https://www.szse.cn/');
    expect(szseListCalls[1].url.searchParams.get('PAGENO')).toBe('2');
    expect(snapshot.szse.rows[1].sourceEvidence.requestParams.PAGENO).toBe('2');

    const fxjsbCalls = szseCalls.filter((call) => call.url.searchParams.get('CATALOGID') === 'fxjsb');
    expect(fxjsbCalls.map((call) => call.url.searchParams.get('TABKEY'))).toEqual(['tab1', 'tab2']);
    const riskWarningCall = fxjsbCalls[0];
    expect(riskWarningCall.url.searchParams.get('CATALOGID')).toBe('fxjsb');
    expect(riskWarningCall.url.searchParams.get('TABKEY')).toBe('tab1');
    expect(riskWarningCall.url.searchParams.get('PAGENO')).toBe('1');
    const delistingCall = fxjsbCalls[1];
    expect(delistingCall.url.searchParams.get('CATALOGID')).toBe('fxjsb');
    expect(delistingCall.url.searchParams.get('TABKEY')).toBe('tab2');
    expect(delistingCall.url.searchParams.get('PAGENO')).toBe('1');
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

  it('rejects the entire snapshot when SSE returns an HTTP error instead of returning partial success', async () => {
    const requestedHosts: string[] = [];
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      requestedHosts.push(url.hostname);
      if (url.hostname === 'query.sse.com.cn') return new Response(null, { status: 503 });
      return validSzseResponse(url);
    });
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('HTTP_ERROR');
    expect(error.details.status).toBe(503);
    expect(requestedHosts).toContain('query.sse.com.cn');
    expect(requestedHosts.every((host) => host === 'query.sse.com.cn' || host === 'www.szse.cn')).toBe(true);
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
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'www.szse.cn') return validSzseResponse(url);
      return new Response('not-json', { status: 200 });
    });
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
      if (url.hostname !== 'query.sse.com.cn') return validSzseResponse(url);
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
      if (url.hostname !== 'query.sse.com.cn') return validSzseResponse(url);
      return Number(url.searchParams.get('pageHelp.pageNo')) === 1
        ? ssePage(1, 1, 2, 2, [sseListed])
        : ssePage(2, 1, 2, 2, [sseListed]);
    });
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('DUPLICATE_CODE');
    expect(error.details).toEqual({ exchange: 'SSE', code: '600000' });
  });

  it('rejects unknown SSE STOCK_TYPE rows explicitly', async () => {
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'www.szse.cn') return validSzseResponse(url);
      return ssePage(1, 1, 1, 1, [
        { ...sseListed, STOCK_TYPE: '9' },
      ]);
    });
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('INVALID_ROW');
    expect(error.message).toContain('STOCK_TYPE');
  });

  it('rejects SZSE snapshots without a verifiable snapshot date', async () => {
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (isSseSuspensionRequest(url)) return sseSuspensionPage(1, 200, 0, 0, []);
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
      if (isSseSuspensionRequest(url)) return sseSuspensionPage(1, 200, 0, 0, []);
      if (url.hostname === 'query.sse.com.cn') return ssePage(1, 1, 1, 1, [sseListed]);
      if (url.searchParams.get('CATALOGID') === 'fxjsb') {
        const tabKey = url.searchParams.get('TABKEY') as 'tab1' | 'tab2';
        if (tabKey === 'tab2') return szseStatusPage('tab2', 1, 20, 0, 0, []);
        return szseStatusPage('tab1', 1, 20, 1, 1, [{ zqdm: '000001', gsjc: '<a><u>平安银行</u></a>' }]);
      }
      const pageNo = Number(url.searchParams.get('PAGENO'));
      return pageNo === 1
        ? szsePage(1, 1, 2, 2, [szseRowA])
        : szsePage(2, 1, 2, 2, [szseRowB], '2026-12-30 ');
    });
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('PAGE_SEQUENCE_MISMATCH');
    expect(error.details).toMatchObject({ exchange: 'SZSE', requestedPage: 2 });
  });

  it('paginates the SZSE fxjsb report and applies both pages of official ST codes', async () => {
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'query.sse.com.cn') {
        if (isSseSuspensionRequest(url)) return sseSuspensionPage(1, 200, 0, 0, []);
        return ssePage(1, 1, 1, 1, [sseListed]);
      }
      if (url.searchParams.get('CATALOGID') === 'fxjsb') {
        const tabKey = url.searchParams.get('TABKEY') as 'tab1' | 'tab2';
        if (tabKey === 'tab2') return szseStatusPage('tab2', 1, 20, 0, 0, []);
        const pageNo = Number(url.searchParams.get('PAGENO'));
        return pageNo === 1
          ? szseStatusPage('tab1', 1, 1, 2, 2, [{ zqdm: '300750', gsjc: '<a><u>宁德时代</u></a>' }])
          : szseStatusPage('tab1', 2, 1, 2, 2, [{ zqdm: '000001', gsjc: '<a><u>平安银行</u></a>' }]);
      }
      return szsePage(1, 2, 1, 2, [szseRowA, szseRowB]);
    });

    const snapshot = await fetchOfficialStockUniverse(
      new AbortController().signal,
      request,
      () => '2026-12-31T00:00:00.000Z',
    );
    expect(snapshot.szse.rows.map((row) => [row.code, row.stStatus])).toEqual([
      ['000001', 'st'],
      ['300750', 'st'],
    ]);
  });

  it('rejects fxjsb codes that do not belong to the SZSE A-share list', async () => {
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'query.sse.com.cn') {
        if (isSseSuspensionRequest(url)) return sseSuspensionPage(1, 200, 0, 0, []);
        return ssePage(1, 1, 1, 1, [sseListed]);
      }
      if (url.searchParams.get('CATALOGID') === 'fxjsb') {
        const tabKey = url.searchParams.get('TABKEY') as 'tab1' | 'tab2';
        if (tabKey === 'tab2') return szseStatusPage('tab2', 1, 20, 0, 0, []);
        return szseStatusPage('tab1', 1, 20, 1, 1, [{ zqdm: '300750', gsjc: '<a><u>宁德时代</u></a>' }]);
      }
      return szsePage(1, 20, 1, 1, [szseRowA]);
    });
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('OFFICIAL_STATUS_MISMATCH');
    expect(error.details).toMatchObject({ exchange: 'SZSE', tabKey: 'tab1', code: '300750' });
  });

  it('rejects fxjsb snapshots whose date differs from the SZSE A-share list snapshot date', async () => {
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'query.sse.com.cn') {
        if (isSseSuspensionRequest(url)) return sseSuspensionPage(1, 200, 0, 0, []);
        return ssePage(1, 1, 1, 1, [sseListed]);
      }
      if (url.searchParams.get('CATALOGID') === 'fxjsb') {
        const tabKey = url.searchParams.get('TABKEY') as 'tab1' | 'tab2';
        if (tabKey === 'tab2') return szseStatusPage('tab2', 1, 20, 0, 0, []);
        return szseStatusPage('tab1', 1, 20, 1, 1, [{ zqdm: '000001', gsjc: '<a><u>平安银行</u></a>' }], '2026-12-30 ');
      }
      return szsePage(1, 20, 1, 1, [szseRowA]);
    });
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('OFFICIAL_STATUS_MISMATCH');
    expect(error.details).toMatchObject({
      exchange: 'SZSE', tabKey: 'tab1', aListSnapshotDate: '2026-12-31', statusSnapshotDate: '2026-12-30',
    });
  });

  it('rejects an empty SZSE risk-warning list instead of marking every A share as not ST', async () => {
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'query.sse.com.cn') {
        if (isSseSuspensionRequest(url)) return sseSuspensionPage(1, 200, 0, 0, []);
        return ssePage(1, 1, 1, 1, [sseListed]);
      }
      if (url.searchParams.get('CATALOGID') === 'fxjsb') {
        const tabKey = url.searchParams.get('TABKEY') as 'tab1' | 'tab2';
        return szseStatusPage(tabKey, 1, 20, 0, 0, []);
      }
      return szsePage(1, 20, 1, 1, [szseRowA]);
    });
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('INVALID_OFFICIAL_PAYLOAD');
    expect(error.message).toContain('风险警示股票');
  });

  it('rejects inconsistent SSE suspension pagination metadata', async () => {
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'www.szse.cn') return validSzseResponse(url);
      if (isSseSuspensionRequest(url)) {
        return sseSuspensionPage(1, 200, 1, 2, [{ productCode: '600180', startStopDate: '20261215', endStopDate: '' }]);
      }
      return ssePage(1, 1, 1, 1, [sseListed]);
    });
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('INVALID_PAGE_METADATA');
    expect(error.details).toMatchObject({ label: 'SSE suspension' });
  });

  it('paginates SSE suspension pages in parallel and marks suspended A shares across pages', async () => {
    const requestedPages: number[] = [];
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'www.szse.cn') return validSzseResponse(url);
      if (isSseSuspensionRequest(url)) {
        const pageNo = Number(url.searchParams.get('pageHelp.pageNo'));
        requestedPages.push(pageNo);
        if (pageNo === 1) {
          return sseSuspensionPage(1, 1, 2, 2, [
            { productCode: '600180', startStopDate: '20261215', endStopDate: '' },
          ]);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
        return sseSuspensionPage(2, 1, 2, 2, [
          { productCode: '603359', startStopDate: '20261215', endStopDate: '' },
        ]);
      }
      const pageNo = Number(url.searchParams.get('pageHelp.pageNo'));
      return pageNo === 1
        ? ssePage(1, 1, 2, 2, [sseListed])
        : ssePage(2, 1, 2, 2, [{ ...sseListed, A_STOCK_CODE: '603359', SEC_NAME_CN: '东珠', COMPANY_ABBR: '东珠' }]);
    });
    const snapshot = await fetchOfficialStockUniverse(
      new AbortController().signal,
      request,
      () => '2026-12-31T00:00:00.000Z',
    );
    expect(requestedPages).toEqual([1, 2]);
    expect(snapshot.sse.rows.map((row) => [row.code, row.suspensionStatus])).toEqual([
      ['600000', 'trading'],
      ['603359', 'suspended'],
    ]);
  });

  it('accepts an empty SSE suspension report (pageCount=0) and marks listed rows as trading', async () => {
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'www.szse.cn') return validSzseResponse(url);
      if (isSseSuspensionRequest(url)) return sseSuspensionPage(1, 200, 0, 0, []);
      return ssePage(1, 1, 1, 1, [sseListed]);
    });
    const snapshot = await fetchOfficialStockUniverse(
      new AbortController().signal,
      request,
      () => '2026-12-31T00:00:00.000Z',
    );
    expect(snapshot.sse.rows).toHaveLength(1);
    expect(snapshot.sse.rows[0].suspensionStatus).toBe('trading');
  });

  it('rejects SSE suspension when a sibling page metadata changes between pages', async () => {
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'www.szse.cn') return validSzseResponse(url);
      if (isSseSuspensionRequest(url)) {
        const pageNo = Number(url.searchParams.get('pageHelp.pageNo'));
        return pageNo === 1
          ? sseSuspensionPage(1, 2, 2, 4, [
            { productCode: '600180', startStopDate: '20261215', endStopDate: '' },
            { productCode: '603359', startStopDate: '20261215', endStopDate: '' },
          ])
          : sseSuspensionPage(2, 2, 2, 3, [{ productCode: '600180', startStopDate: '20261215', endStopDate: '' }]);
      }
      return ssePage(1, 1, 1, 1, [sseListed]);
    });
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('PAGE_SEQUENCE_MISMATCH');
    expect(error.details).toMatchObject({ exchange: 'SSE', requestedPage: 2 });
  });

  it('fetches SSE stock pages 2..N in parallel and emits rows in page order despite out-of-order completion', async () => {
    const releases = new Map<number, () => void>();
    const ssePageStarts: number[] = [];
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'www.szse.cn') return validSzseResponse(url);
      if (isSseSuspensionRequest(url)) return sseSuspensionPage(1, 200, 0, 0, []);
      const pageNo = Number(url.searchParams.get('pageHelp.pageNo'));
      ssePageStarts.push(pageNo);
      if (pageNo === 1) return ssePage(1, 1, 3, 3, [sseListed]);
      await new Promise<void>((resolve) => { releases.set(pageNo, resolve); });
      if (pageNo === 2) return ssePage(2, 1, 3, 3, [sseDelisted]);
      return ssePage(3, 1, 3, 3, [{ ...sseListed, A_STOCK_CODE: '600002', SEC_NAME_CN: '齐鲁退市', COMPANY_ABBR: '齐鲁退市' }]);
    });
    const pending = fetchOfficialStockUniverse(
      new AbortController().signal,
      request,
      () => '2026-12-31T00:00:00.000Z',
    );
    await vi.waitFor(() => expect(ssePageStarts).toEqual([1, 2, 3]), { timeout: 5000 });
    releases.get(3)!();
    await new Promise((resolve) => setTimeout(resolve, 20));
    releases.get(2)!();
    const snapshot = await pending;
    expect(snapshot.sse.pageCount).toBe(3);
    expect(snapshot.sse.rows.map((row) => row.code)).toEqual(['600000', '600001', '600002']);
    expect(snapshot.sse.rows[1].sourceEvidence.requestParams['pageHelp.pageNo']).toBe('2');
    expect(snapshot.sse.rows[2].sourceEvidence.requestParams['pageHelp.pageNo']).toBe('3');
  });

  it('rejects an SSE page whose returned page number is missing or duplicated', async () => {
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname !== 'query.sse.com.cn') return validSzseResponse(url);
      if (isSseSuspensionRequest(url)) return sseSuspensionPage(1, 200, 0, 0, []);
      const pageNo = Number(url.searchParams.get('pageHelp.pageNo'));
      if (pageNo === 1) return ssePage(1, 1, 3, 3, [sseListed]);
      if (pageNo === 2) return ssePage(3, 1, 3, 3, [sseDelisted]);
      return ssePage(3, 1, 3, 3, [{ ...sseListed, A_STOCK_CODE: '600002' }]);
    });
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('PAGE_SEQUENCE_MISMATCH');
    expect(error.details).toMatchObject({ exchange: 'SSE', requestedPage: 2, returnedPage: 3 });
  });

  it('rejects a duplicated SSE page number returned for a later requested page', async () => {
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname !== 'query.sse.com.cn') return validSzseResponse(url);
      if (isSseSuspensionRequest(url)) return sseSuspensionPage(1, 200, 0, 0, []);
      const pageNo = Number(url.searchParams.get('pageHelp.pageNo'));
      if (pageNo === 1) return ssePage(1, 1, 3, 3, [sseListed]);
      if (pageNo === 2) return ssePage(2, 1, 3, 3, [sseDelisted]);
      return ssePage(2, 1, 3, 3, [{ ...sseListed, A_STOCK_CODE: '600002' }]);
    });
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('PAGE_SEQUENCE_MISMATCH');
    expect(error.details).toMatchObject({ exchange: 'SSE', requestedPage: 3, returnedPage: 2 });
  });

  it('launches SSE and SZSE acquisition in parallel, bounds in-flight requests to 4 and keeps merged order fixed', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const startedHosts: string[] = [];
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => { releaseGate = resolve; });
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      startedHosts.push(url.hostname);
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      try {
        if (url.hostname === 'query.sse.com.cn') {
          if (isSseSuspensionRequest(url)) return sseSuspensionPage(1, 200, 0, 0, []);
          const pageNo = Number(url.searchParams.get('pageHelp.pageNo'));
          if (pageNo === 1) {
            await gate;
            return ssePage(1, 1, 3, 3, [sseListed]);
          }
          await new Promise((resolve) => setTimeout(resolve, 30));
          if (pageNo === 2) return ssePage(2, 1, 3, 3, [sseDelisted]);
          return ssePage(3, 1, 3, 3, [{ ...sseListed, A_STOCK_CODE: '600002' }]);
        }
        if (url.searchParams.get('CATALOGID') === 'fxjsb') {
          const tabKey = url.searchParams.get('TABKEY') as 'tab1' | 'tab2';
          if (tabKey === 'tab2') return szseStatusPage('tab2', 1, 20, 0, 0, []);
          return szseStatusPage('tab1', 1, 20, 1, 1, [{ zqdm: '300750', gsjc: '<a><u>宁德时代</u></a>' }]);
        }
        const pageNo = Number(url.searchParams.get('PAGENO'));
        if (pageNo === 1) {
          await gate;
          return szsePage(1, 1, 3, 3, [szseRowA]);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (pageNo === 2) return szsePage(2, 1, 3, 3, [szseRowB]);
        return szsePage(3, 1, 3, 3, [{ ...szseRowA, agdm: '000002', agjc: '<a><u>万科A</u></a>' }]);
      } finally {
        inFlight -= 1;
      }
    });
    const pending = fetchOfficialStockUniverse(
      new AbortController().signal,
      request,
      () => '2026-12-31T00:00:00.000Z',
    );
    try {
      await vi.waitFor(() => {
        expect(startedHosts).toContain('query.sse.com.cn');
        expect(startedHosts).toContain('www.szse.cn');
      }, { timeout: 5000 });
      // Both markets issued their first page while the gate held both first-page responses unresolved.
      expect(new Set(startedHosts)).toEqual(new Set(['query.sse.com.cn', 'www.szse.cn']));
    } finally {
      releaseGate();
    }
    const snapshot = await pending;
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
    expect(snapshot.sse.rows.map((row) => row.code)).toEqual(['600000', '600001', '600002']);
    expect(snapshot.szse.rows.map((row) => row.code)).toEqual(['000001', '300750', '000002']);
    expect(snapshot.rows.map((row) => row.code)).toEqual([
      '600000', '600001', '600002', '000001', '300750', '000002',
    ]);
  });

  it('aborts sibling in-flight requests and skips unstarted pages when an SSE page fails', async () => {
    const requestedSsePages: number[] = [];
    const aborted: string[] = [];
    const request: OfficialStockUniverseRequest = vi.fn((input, init) => {
      const url = new URL(String(input));
      const signal = init.signal as AbortSignal;
      if (url.hostname === 'www.szse.cn') {
        return new Promise<Response>((_resolve, reject) => {
          if (signal.aborted) { aborted.push('szse'); reject(abortError()); return; }
          signal.addEventListener('abort', () => { aborted.push('szse'); reject(abortError()); }, { once: true });
        });
      }
      const pageNo = Number(url.searchParams.get('pageHelp.pageNo'));
      requestedSsePages.push(pageNo);
      if (pageNo === 1) return Promise.resolve(ssePage(1, 1, 7, 7, [sseListed]));
      if (pageNo === 2) return Promise.resolve(new Response(null, { status: 503 }));
      return new Promise<Response>((_resolve, reject) => {
        if (signal.aborted) { aborted.push(`sse-${pageNo}`); reject(abortError()); return; }
        signal.addEventListener('abort', () => { aborted.push(`sse-${pageNo}`); reject(abortError()); }, { once: true });
      });
    });
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('HTTP_ERROR');
    expect(error.details.status).toBe(503);
    expect(requestedSsePages).toContain(2);
    expect(requestedSsePages).not.toContain(6);
    expect(requestedSsePages).not.toContain(7);
    expect(aborted).toContain('szse');
    for (const pageNo of requestedSsePages) {
      if (pageNo > 2) expect(aborted).toContain(`sse-${pageNo}`);
    }
  });

  it('stops both markets when the parent signal aborts, starts no new pages and settles in-flight requests', async () => {
    const controller = new AbortController();
    const started: string[] = [];
    const aborted: string[] = [];
    let startedAfterAbort = 0;
    const request: OfficialStockUniverseRequest = vi.fn((input, init) => {
      const url = new URL(String(input));
      const signal = init.signal as AbortSignal;
      const isFxjsb = url.searchParams.get('CATALOGID') === 'fxjsb';
      const tag = url.hostname === 'query.sse.com.cn'
        ? isSseSuspensionRequest(url)
          ? `sse-susp-${url.searchParams.get('pageHelp.pageNo')}`
          : `sse-${url.searchParams.get('pageHelp.pageNo')}`
        : isFxjsb
          ? `szse-fxjsb-${url.searchParams.get('TABKEY')}-${url.searchParams.get('PAGENO')}`
          : `szse-${url.searchParams.get('PAGENO')}`;
      started.push(tag);
      if (controller.signal.aborted) startedAfterAbort += 1;
      if (tag === 'sse-1') return Promise.resolve(ssePage(1, 1, 8, 8, [sseListed]));
      if (tag === 'szse-1') return Promise.resolve(szsePage(1, 1, 8, 8, [szseRowA]));
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () => { aborted.push(tag); reject(abortError()); };
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      });
    });
    const pending = captureStockError(() => fetchOfficialStockUniverse(
      controller.signal,
      request,
      () => '2026-12-31T00:00:00.000Z',
    ));
    await vi.waitFor(() => expect(started.length).toBeGreaterThanOrEqual(4), { timeout: 5000 });
    controller.abort();
    const error = await pending;
    expect(error.code).toBe('ABORTED');
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(startedAfterAbort).toBe(0);
    expect(started).not.toContain('sse-8');
    expect(started).not.toContain('szse-8');
    for (const tag of started) {
      if (tag !== 'sse-1' && tag !== 'szse-1') expect(aborted).toContain(tag);
    }
  });

  it('rejects the whole snapshot when a later SZSE page fails after SSE succeeds', async () => {
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'query.sse.com.cn') {
        if (isSseSuspensionRequest(url)) return sseSuspensionPage(1, 200, 0, 0, []);
        return ssePage(1, 1, 1, 1, [sseListed]);
      }
      if (url.searchParams.get('CATALOGID') === 'fxjsb') {
        const tabKey = url.searchParams.get('TABKEY') as 'tab1' | 'tab2';
        if (tabKey === 'tab2') return szseStatusPage('tab2', 1, 20, 0, 0, []);
        return szseStatusPage('tab1', 1, 20, 1, 1, [{ zqdm: '000001', gsjc: '<a><u>平安银行</u></a>' }]);
      }
      const pageNo = Number(url.searchParams.get('PAGENO'));
      return pageNo === 1
        ? szsePage(1, 1, 2, 2, [szseRowA])
        : new Response(null, { status: 500 });
    });
    const error = await captureStockError(() => fetchOfficialStockUniverse(new AbortController().signal, request));
    expect(error.code).toBe('HTTP_ERROR');
    expect(error.details.status).toBe(500);
  });

  it('starts SSE stock list and suspension report in parallel before either completes', async () => {
    const listGate = deferred();
    const suspensionGate = deferred();
    const startedKinds: string[] = [];
    const resolvedKinds: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      try {
        if (url.hostname === 'www.szse.cn') return validSzseResponse(url);
        if (isSseSuspensionRequest(url)) {
          startedKinds.push('suspension');
          await suspensionGate.promise;
          resolvedKinds.push('suspension');
          return sseSuspensionPage(1, 200, 1, 1, [
            { productCode: '600180', startStopDate: '20261215', endStopDate: '' },
          ]);
        }
        startedKinds.push('list');
        await listGate.promise;
        resolvedKinds.push('list');
        return ssePage(1, 1, 1, 1, [{
          ...sseListed, A_STOCK_CODE: '600180', SEC_NAME_CN: '东珠', COMPANY_ABBR: '东珠',
        }]);
      } finally {
        inFlight -= 1;
      }
    });
    const pending = fetchOfficialStockUniverse(
      new AbortController().signal,
      request,
      () => '2026-12-31T00:00:00.000Z',
    );
    await vi.waitFor(() => {
      expect(startedKinds).toContain('list');
      expect(startedKinds).toContain('suspension');
    }, { timeout: 5000 });
    // Both requests were already started while neither had completed.
    expect(startedKinds.slice(0, 2)).toEqual(['list', 'suspension']);
    expect(resolvedKinds).toEqual([]);
    // The suspension report completes while the stock list is still pending.
    suspensionGate.resolve();
    await vi.waitFor(() => expect(resolvedKinds).toContain('suspension'), { timeout: 5000 });
    expect(resolvedKinds).not.toContain('list');
    listGate.resolve();
    const snapshot = await pending;
    expect(snapshot.sse.rows.map((row) => [row.code, row.suspensionStatus])).toEqual([['600180', 'suspended']]);
    expect(snapshot.sse.total).toBe(1);
    expect(snapshot.sse.snapshotDate).toBeNull();
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
  });

  it('starts SZSE stock list, risk-warning and delisting reports in parallel and keeps order when they complete out of order', async () => {
    const listGate = deferred();
    const page2Gate = deferred();
    const page3Gate = deferred();
    const riskGate = deferred();
    const delistingGate = deferred();
    const started: string[] = [];
    const resolved: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const request: OfficialStockUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      try {
        if (url.hostname === 'query.sse.com.cn') {
          if (isSseSuspensionRequest(url)) return sseSuspensionPage(1, 200, 0, 0, []);
          return ssePage(1, 1, 1, 1, [sseListed]);
        }
        if (url.searchParams.get('CATALOGID') === 'fxjsb') {
          const tabKey = url.searchParams.get('TABKEY') as 'tab1' | 'tab2';
          started.push(`fxjsb:${tabKey}`);
          if (tabKey === 'tab1') {
            await riskGate.promise;
            resolved.push('fxjsb:tab1');
            return szseStatusPage('tab1', 1, 20, 1, 1, [{ zqdm: '300750', gsjc: '<a><u>宁德时代</u></a>' }]);
          }
          await delistingGate.promise;
          resolved.push('fxjsb:tab2');
          return szseStatusPage('tab2', 1, 20, 0, 0, []);
        }
        const pageNo = Number(url.searchParams.get('PAGENO'));
        started.push(`list:${pageNo}`);
        if (pageNo === 1) {
          await listGate.promise;
          resolved.push('list:1');
          return szsePage(1, 1, 3, 3, [szseRowA]);
        }
        if (pageNo === 2) {
          await page2Gate.promise;
          resolved.push('list:2');
          return szsePage(2, 1, 3, 3, [szseRowB]);
        }
        await page3Gate.promise;
        resolved.push('list:3');
        return szsePage(3, 1, 3, 3, [{ ...szseRowA, agdm: '000002', agjc: '<a><u>万科A</u></a>' }]);
      } finally {
        inFlight -= 1;
      }
    });
    const pending = fetchOfficialStockUniverse(
      new AbortController().signal,
      request,
      () => '2026-12-31T00:00:00.000Z',
    );
    await vi.waitFor(() => expect(started).toEqual(['list:1', 'fxjsb:tab1', 'fxjsb:tab2']), { timeout: 5000 });
    // All three SZSE lists were started while none had completed.
    expect(resolved).toEqual([]);
    // Out-of-order completion: delisting -> risk warning -> list page 1 -> page 3 before page 2.
    delistingGate.resolve();
    await vi.waitFor(() => expect(resolved).toEqual(['fxjsb:tab2']), { timeout: 5000 });
    riskGate.resolve();
    await vi.waitFor(() => expect(resolved).toEqual(['fxjsb:tab2', 'fxjsb:tab1']), { timeout: 5000 });
    expect(resolved).not.toContain('list:1');
    listGate.resolve();
    page3Gate.resolve();
    await vi.waitFor(() => expect(resolved).toContain('list:3'), { timeout: 5000 });
    expect(resolved).toContain('list:1');
    expect(resolved).not.toContain('list:2');
    page2Gate.resolve();
    const snapshot = await pending;
    expect(resolved).toEqual(['fxjsb:tab2', 'fxjsb:tab1', 'list:1', 'list:3', 'list:2']);
    expect(started).toEqual(['list:1', 'fxjsb:tab1', 'fxjsb:tab2', 'list:2', 'list:3']);
    expect(snapshot.szse.snapshotDate).toBe('2026-12-31');
    expect(snapshot.szse.pageCount).toBe(3);
    expect(snapshot.szse.total).toBe(3);
    expect(snapshot.szse.rows.map((row) => row.code)).toEqual(['000001', '300750', '000002']);
    expect(snapshot.szse.rows.map((row) => row.stStatus)).toEqual(['not_st', 'st', 'not_st']);
    expect(snapshot.szse.rows.map((row) => row.delistingPeriod)).toEqual(['no', 'no', 'no']);
    expect(snapshot.szse.rows.map((row) => row.sourceEvidence.requestParams.PAGENO)).toEqual(['1', '2', '3']);
    expect(snapshot.rows.map((row) => row.code)).toEqual(['600000', '000001', '300750', '000002']);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(maxInFlight).toBeGreaterThanOrEqual(3);
  });

  it('aborts the in-flight SSE stock list and rejects the snapshot when the parallel suspension report fails', async () => {
    const suspensionGate = deferred();
    const listPage2Started = deferred();
    const aborted: string[] = [];
    const request: OfficialStockUniverseRequest = vi.fn((input, init) => {
      const url = new URL(String(input));
      const signal = init.signal as AbortSignal;
      if (url.hostname === 'www.szse.cn') return Promise.resolve(validSzseResponse(url));
      if (isSseSuspensionRequest(url)) {
        return (async () => {
          await suspensionGate.promise;
          return new Response(null, { status: 503 });
        })();
      }
      const pageNo = Number(url.searchParams.get('pageHelp.pageNo'));
      if (pageNo === 1) return Promise.resolve(ssePage(1, 1, 2, 2, [sseListed]));
      listPage2Started.resolve();
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () => { aborted.push('sse-list-2'); reject(abortError()); };
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      });
    });
    const pending = captureStockError(() => fetchOfficialStockUniverse(
      new AbortController().signal,
      request,
      () => '2026-12-31T00:00:00.000Z',
    ));
    await listPage2Started.promise;
    suspensionGate.resolve();
    const error = await pending;
    expect(error.code).toBe('HTTP_ERROR');
    expect(error.details.status).toBe(503);
    expect(error.details.sourceLabel).toBe('SSE 停复牌信息');
    expect(aborted).toEqual(['sse-list-2']);
  });

  it('aborts in-flight SZSE stock list and delisting report and rejects the snapshot when the risk-warning report fails', async () => {
    const riskGate = deferred();
    const started: string[] = [];
    const aborted: string[] = [];
    const request: OfficialStockUniverseRequest = vi.fn((input, init) => {
      const url = new URL(String(input));
      const signal = init.signal as AbortSignal;
      if (url.hostname === 'query.sse.com.cn') {
        if (isSseSuspensionRequest(url)) return Promise.resolve(sseSuspensionPage(1, 200, 0, 0, []));
        return Promise.resolve(ssePage(1, 1, 1, 1, [sseListed]));
      }
      const pendingUntilAbort = (tag: string) => {
        started.push(tag);
        return new Promise<Response>((_resolve, reject) => {
          const onAbort = () => { aborted.push(tag); reject(abortError()); };
          if (signal.aborted) { onAbort(); return; }
          signal.addEventListener('abort', onAbort, { once: true });
        });
      };
      if (url.searchParams.get('CATALOGID') === 'fxjsb') {
        if (url.searchParams.get('TABKEY') === 'tab1') {
          started.push('szse-fxjsb-tab1');
          return (async () => {
            await riskGate.promise;
            return new Response(null, { status: 503 });
          })();
        }
        return pendingUntilAbort('szse-fxjsb-tab2');
      }
      return pendingUntilAbort('szse-list-1');
    });
    const pending = captureStockError(() => fetchOfficialStockUniverse(
      new AbortController().signal,
      request,
      () => '2026-12-31T00:00:00.000Z',
    ));
    await vi.waitFor(
      () => expect(started).toEqual(['szse-list-1', 'szse-fxjsb-tab1', 'szse-fxjsb-tab2']),
      { timeout: 5000 },
    );
    riskGate.resolve();
    const error = await pending;
    expect(error.code).toBe('HTTP_ERROR');
    expect(error.details.status).toBe(503);
    expect(error.details.sourceLabel).toBe('SZSE 风险警示板 tab1');
    expect(aborted.slice().sort()).toEqual(['szse-fxjsb-tab2', 'szse-list-1']);
  });

  it('cancels all in-flight parallel SZSE lists on parent abort without starting new requests', async () => {
    const controller = new AbortController();
    const started: string[] = [];
    const aborted: string[] = [];
    let startedAfterAbort = 0;
    const request: OfficialStockUniverseRequest = vi.fn((input, init) => {
      const url = new URL(String(input));
      const signal = init.signal as AbortSignal;
      if (url.hostname === 'query.sse.com.cn') {
        if (isSseSuspensionRequest(url)) return Promise.resolve(sseSuspensionPage(1, 200, 0, 0, []));
        return Promise.resolve(ssePage(1, 1, 1, 1, [sseListed]));
      }
      const tag = url.searchParams.get('CATALOGID') === 'fxjsb'
        ? `fxjsb-${url.searchParams.get('TABKEY')}`
        : 'list-1';
      started.push(tag);
      if (controller.signal.aborted) startedAfterAbort += 1;
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () => { aborted.push(tag); reject(abortError()); };
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      });
    });
    const pending = captureStockError(() => fetchOfficialStockUniverse(
      controller.signal,
      request,
      () => '2026-12-31T00:00:00.000Z',
    ));
    await vi.waitFor(() => expect(started).toEqual(['list-1', 'fxjsb-tab1', 'fxjsb-tab2']), { timeout: 5000 });
    controller.abort();
    const error = await pending;
    expect(error.code).toBe('ABORTED');
    expect(aborted.slice().sort()).toEqual(['fxjsb-tab1', 'fxjsb-tab2', 'list-1']);
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(startedAfterAbort).toBe(0);
    expect(started).toEqual(['list-1', 'fxjsb-tab1', 'fxjsb-tab2']);
  });
});
