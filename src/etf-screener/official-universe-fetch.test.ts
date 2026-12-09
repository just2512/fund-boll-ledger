import { describe, expect, it, vi } from 'vitest';
import {
  fetchOfficialEtfUniverse,
  type OfficialUniverseRequest,
} from './official-universe-fetch';

const sseRow = {
  fundCode: '510300',
  secNameFull: '沪深300ETF',
  fundAbbr: '沪深300ETF',
  subClass: '01',
  etfApType: '0',
  fundType: '00',
  listingDate: '20120528',
  companyName: '测试基金管理有限公司',
  fundManager: '测试经理',
  TRUSTEE_NAME: '测试托管人',
  INDEX_CODE: '000300',
  INDEX_NAME: '沪深300指数',
};

const szseRow = {
  sys_key: "<a href='https://fund.szse.cn/marketdata/trade/index.html?code=159915'><u>159915</u></a>",
  jjjcurl: "<a href='https://fund.szse.cn/disclosurelist/index.html?stock=159915'><u>创业板ETF</u></a>",
  jjlb: 'ETF',
  tzlb: '股票基金',
  ssrq: '2011-05-25',
  glrmc: '测试基金管理有限公司',
};

describe('fetchOfficialEtfUniverse', () => {
  it('fetches audited endpoints, preserves page request evidence and never infers listing status', async () => {
    const calls: Array<{ url: URL; init: RequestInit; label: string }> = [];
    const request: OfficialUniverseRequest = vi.fn(async (input, init, label) => {
      const url = new URL(String(input));
      calls.push({ url, init, label });
      if (url.hostname === 'query.sse.com.cn') {
        return new Response(
          'jsonpCallback(' + JSON.stringify({
            pageHelp: {
              pageNo: 1,
              pageSize: 25,
              pageCount: 1,
              total: 1,
              data: [sseRow],
            },
          }) + ');',
          { status: 200, headers: { 'content-type': 'application/javascript' } },
        );
      }
      return new Response(JSON.stringify([{
        metadata: { pageno: 1, pagesize: 20, pagecount: 1, recordcount: 1, subname: '2026-12-04' },
        data: [szseRow],
      }]), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const now = vi.fn(() => '2026-12-08T00:00:00.000Z');

    const result = await fetchOfficialEtfUniverse(new AbortController().signal, request, now);

    expect(result.rows.map((row) => row.code).sort()).toEqual(['159915', '510300']);
    expect(result.crossExchangeDuplicateCodes).toEqual([]);
    expect(result.sse).toMatchObject({ total: 1, pageCount: 1, snapshotDate: null });
    expect(result.szse).toMatchObject({ total: 1, pageCount: 1, snapshotDate: '2026-12-04' });
    expect(result.rows.every((row) => row.listingStatus === 'unknown')).toBe(true);

    const sseCall = calls.find((call) => call.url.hostname === 'query.sse.com.cn')!;
    expect(sseCall.url.searchParams.get('sqlId')).toBe('FUND_LIST');
    expect(sseCall.url.searchParams.get('fundType')).toBe('00');
    expect(sseCall.url.searchParams.get('subClass')).not.toContain('05');
    expect(sseCall.url.searchParams.get('pageHelp.pageSize')).toBe('25');
    expect(sseCall.url.searchParams.get('pageHelp.pageNo')).toBe('1');
    expect(sseCall.url.searchParams.get('jsonCallBack')).toBe('jsonpCallback');
    expect(new Headers(sseCall.init.headers).get('referer')).toBe('https://www.sse.com.cn/assortment/fund/etf/list/');
    expect(result.rows.find((row) => row.exchange === 'SSE')?.sourceEvidence.requestParams)
      .toMatchObject({ jsonCallBack: 'jsonpCallback', 'pageHelp.pageNo': '1' });

    const szseCall = calls.find((call) => call.url.hostname === 'fund.szse.cn')!;
    expect(szseCall.url.searchParams.get('CATALOGID')).toBe('1000_lf');
    expect(szseCall.url.searchParams.get('PAGENO')).toBe('1');
    expect(new Headers(szseCall.init.headers).get('referer')).toBe('https://fund.szse.cn/marketdata/etf/');
  });

  it('rejects an aborted request before reaching either source', async () => {
    const controller = new AbortController();
    controller.abort();
    const request = vi.fn();
    await expect(fetchOfficialEtfUniverse(controller.signal, request as OfficialUniverseRequest))
      .rejects.toThrow('官方 ETF 列表获取已取消');
    expect(request).not.toHaveBeenCalled();
  });

  it('aborts the sibling exchange request when one official source fails', async () => {
    const siblingSignals: AbortSignal[] = [];
    const request: OfficialUniverseRequest = vi.fn(async (input, init) => {
      const url = new URL(String(input));
      if (url.hostname === 'query.sse.com.cn') {
        // Let the other source pass the shared 150 ms start interval first.
        await new Promise((resolve) => setTimeout(resolve, 300));
        return new Response('not-jsonp', { status: 200 });
      }

      const siblingSignal = init.signal as AbortSignal;
      siblingSignals.push(siblingSignal);
      return await new Promise<Response>((_resolve, reject) => {
        const onAbort = () => reject(new DOMException('sibling request aborted', 'AbortError'));
        if (siblingSignal.aborted) onAbort();
        else siblingSignal.addEventListener('abort', onAbort, { once: true });
      });
    });

    await expect(fetchOfficialEtfUniverse(new AbortController().signal, request))
      .rejects.toThrow('Invalid SSE JSONP envelope');
    expect(siblingSignals).toHaveLength(1);
    expect(siblingSignals[0].aborted).toBe(true);
  });

  it('rejects duplicate codes within an official exchange snapshot instead of returning a partial universe', async () => {
    const duplicate = { ...sseRow };
    const request: OfficialUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'query.sse.com.cn') {
        return new Response('jsonpCallback(' + JSON.stringify({
          pageHelp: { pageNo: 1, pageSize: 25, pageCount: 1, total: 2, data: [sseRow, duplicate] },
        }) + ');', { status: 200 });
      }
      return new Response(JSON.stringify([{
        metadata: { pageno: 1, pagesize: 20, pagecount: 1, recordcount: 1, subname: '2026-12-04' },
        data: [szseRow],
      }]), { status: 200 });
    });

    await expect(fetchOfficialEtfUniverse(new AbortController().signal, request))
      .rejects.toThrow('SSE duplicate ETF code: 510300');
  });
const currencySseRow = {
  ...sseRow,
  fundCode: '511990',
  secNameFull: '华宝添益交易型开放式货币市场基金',
  fundAbbr: '华宝添益ETF',
  subClass: '05',
};


  it('excludes currency ETFs by default and includes them only after explicit opt-in', async () => {
    const sseSubclasses: string[] = [];
    const request: OfficialUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'query.sse.com.cn') {
        const subclasses = url.searchParams.get('subClass') ?? '';
        sseSubclasses.push(subclasses);
        const includeCurrency = subclasses.split(',').includes('05');
        const data = includeCurrency ? [sseRow, currencySseRow] : [sseRow];
        return new Response('jsonpCallback(' + JSON.stringify({
          pageHelp: {
            pageNo: 1, pageSize: 25, pageCount: 1, total: data.length, data,
          },
        }) + ');', { status: 200 });
      }
      return new Response(JSON.stringify([{
        metadata: { pageno: 1, pagesize: 20, pagecount: 1, recordcount: 1, subname: '2026-12-09' },
        data: [szseRow],
      }]), { status: 200 });
    });

    const defaultSnapshot = await fetchOfficialEtfUniverse(
      new AbortController().signal, request, () => '2026-12-09T00:00:00.000Z',
    );
    expect(defaultSnapshot.sse.total).toBe(1);
    expect(defaultSnapshot.rows.some((row) => row.code === '511990')).toBe(false);
    expect(sseSubclasses[0].split(',')).not.toContain('05');

    const inclusiveSnapshot = await fetchOfficialEtfUniverse(
      new AbortController().signal,
      request,
      () => '2026-12-09T00:00:00.000Z',
      { includeCurrencyEtfs: true },
    );
    const currency = inclusiveSnapshot.rows.find((row) => row.code === '511990');
    expect(inclusiveSnapshot.sse.total).toBe(2);
    expect(currency).toMatchObject({
      currencyCategory: 'money_market',
      listingStatus: 'unknown',
    });
    expect(currency?.sourceEvidence.requestParams.subClass.split(',')).toContain('05');
    expect(sseSubclasses[1].split(',')).toContain('05');
  });
});
