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

  it('keeps SSE and SZSE source requests sequential', async () => {
    let activeRequests = 0;
    let maxActiveRequests = 0;
    const request: OfficialUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      activeRequests += 1;
      maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
      try {
        // Longer than the shared scheduler's 150 ms start interval: parallel
        // source acquisition would produce overlapping requests in this test.
        await new Promise((resolve) => setTimeout(resolve, 240));
        if (url.hostname === 'query.sse.com.cn') {
          return new Response('jsonpCallback(' + JSON.stringify({
            pageHelp: { pageNo: 1, pageSize: 25, pageCount: 1, total: 1, data: [sseRow] },
          }) + ');', { status: 200 });
        }
        return new Response(JSON.stringify([{
          metadata: { pageno: 1, pagesize: 20, pagecount: 1, recordcount: 1, subname: '2026-12-04' },
          data: [szseRow],
        }]), { status: 200 });
      } finally {
        activeRequests -= 1;
      }
    });

    const result = await fetchOfficialEtfUniverse(new AbortController().signal, request);

    expect(result.sse.total).toBe(1);
    expect(result.szse.total).toBe(1);
    expect(maxActiveRequests).toBe(1);
  });

  it('rejects an aborted request before reaching either source', async () => {
    const controller = new AbortController();
    controller.abort();
    const request = vi.fn();
    await expect(fetchOfficialEtfUniverse(controller.signal, request as OfficialUniverseRequest))
      .rejects.toThrow('官方 ETF 列表获取已取消');
    expect(request).not.toHaveBeenCalled();
  });

  it('does not start the SZSE request after the required SSE snapshot fails', async () => {
    const requestedHosts: string[] = [];
    const request: OfficialUniverseRequest = vi.fn(async (input) => {
      requestedHosts.push(new URL(String(input)).hostname);
      return new Response('not-jsonp', { status: 200 });
    });

    await expect(fetchOfficialEtfUniverse(new AbortController().signal, request))
      .rejects.toThrow('Invalid SSE JSONP envelope');
    expect(requestedHosts).toEqual(['query.sse.com.cn']);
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

  it('fetches SZSE pages 2..pageCount concurrently after page 1 while preserving row order', async () => {
    const startedPages: number[] = [];
    const gates = new Map<number, () => void>();
    let active = 0;
    let maxActive = 0;
    const rowFor = (code: string) => ({
      ...szseRow,
      sys_key: `<a href='https://fund.szse.cn/marketdata/trade/index.html?code=${code}'><u>${code}</u></a>`,
      jjjcurl: `<a href='https://fund.szse.cn/disclosurelist/index.html?stock=${code}'><u>ETF${code}</u></a>`,
    });
    const request: OfficialUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'query.sse.com.cn') {
        return new Response('jsonpCallback(' + JSON.stringify({
          pageHelp: { pageNo: 1, pageSize: 25, pageCount: 1, total: 1, data: [sseRow] },
        }) + ');', { status: 200 });
      }
      const pageNo = Number(url.searchParams.get('PAGENO'));
      if (pageNo === 1) {
        return new Response(JSON.stringify([{
          metadata: { pageno: 1, pagesize: 1, pagecount: 3, recordcount: 3, subname: '2026-12-04' },
          data: [rowFor('159915')],
        }]), { status: 200 });
      }
      startedPages.push(pageNo);
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        await Promise.race([
          new Promise<void>((resolve) => { gates.set(pageNo, resolve); }),
          new Promise<void>((resolve) => setTimeout(resolve, 2000)),
        ]);
        const code = pageNo === 2 ? '159916' : '159917';
        return new Response(JSON.stringify([{
          metadata: { pageno: pageNo, pagesize: 1, pagecount: 3, recordcount: 3, subname: '2026-12-04' },
          data: [rowFor(code)],
        }]), { status: 200 });
      } finally {
        active -= 1;
      }
    });

    const pending = fetchOfficialEtfUniverse(new AbortController().signal, request);
    const deadline = Date.now() + 1200;
    while (!(startedPages.includes(2) && startedPages.includes(3)) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const concurrentStart = startedPages.includes(2) && startedPages.includes(3) && maxActive >= 2;
    for (const release of gates.values()) release();
    const result = await pending;

    expect(concurrentStart).toBe(true);
    expect(maxActive).toBeLessThanOrEqual(4);
    expect(result.szse.rows.map((row) => row.code)).toEqual(['159915', '159916', '159917']);
    expect(result.szse.rows.map((row) => row.sourceEvidence.requestParams.PAGENO)).toEqual(['1', '2', '3']);
  });

  it('aborts in-flight pages and rejects with the first failure without starting later pages', async () => {
    const requestedPages: number[] = [];
    const abortedPages: number[] = [];
    let resolvePage3Started!: () => void;
    const page3Started = new Promise<void>((resolve) => { resolvePage3Started = resolve; });
    const rowFor = (code: string) => ({
      ...szseRow,
      sys_key: `<a href='https://fund.szse.cn/marketdata/trade/index.html?code=${code}'><u>${code}</u></a>`,
      jjjcurl: `<a href='https://fund.szse.cn/disclosurelist/index.html?stock=${code}'><u>ETF${code}</u></a>`,
    });
    const request: OfficialUniverseRequest = vi.fn(async (input, init) => {
      const url = new URL(String(input));
      if (url.hostname === 'query.sse.com.cn') {
        return new Response('jsonpCallback(' + JSON.stringify({
          pageHelp: { pageNo: 1, pageSize: 25, pageCount: 1, total: 1, data: [sseRow] },
        }) + ');', { status: 200 });
      }
      const pageNo = Number(url.searchParams.get('PAGENO'));
      requestedPages.push(pageNo);
      if (pageNo === 1) {
        return new Response(JSON.stringify([{
          metadata: { pageno: 1, pagesize: 1, pagecount: 5, recordcount: 5, subname: '2026-12-04' },
          data: [rowFor('159915')],
        }]), { status: 200 });
      }
      if (pageNo === 2) {
        await page3Started;
        return new Response(JSON.stringify([{
          metadata: { pageno: 2, pagesize: 1, pagecount: 5, recordcount: 5, subname: '2026-12-05' },
          data: [rowFor('159916')],
        }]), { status: 200 });
      }
      if (pageNo === 3) {
        resolvePage3Started();
        await new Promise<void>((_resolve, reject) => {
          const signal = init?.signal;
          if (!signal) { reject(new Error('missing abort signal')); return; }
          if (signal.aborted) { abortedPages.push(3); reject(new Error('aborted')); return; }
          signal.addEventListener('abort', () => {
            abortedPages.push(3);
            reject(new Error('aborted'));
          }, { once: true });
        });
      }
      return new Response(JSON.stringify([{
        metadata: { pageno: pageNo, pagesize: 1, pagecount: 5, recordcount: 5, subname: '2026-12-04' },
        data: [rowFor('159917')],
      }]), { status: 200 });
    });

    await expect(fetchOfficialEtfUniverse(new AbortController().signal, request))
      .rejects.toThrow('SZSE pagination metadata changed during retrieval');
    expect(abortedPages).toEqual([3]);
    expect(requestedPages).toEqual([1, 2, 3]);
  });
});

describe('SZSE index-code supplement', () => {
  const supplementRow = {
    sys_key: "<a href='https://fund.szse.cn/marketdata/trade/index.html?code=159915'><u>159915</u></a>",
    kzjcurl: "<a href='#'><u>创业板ETF</u></a>",
    nhzs: '399006 创业板指数 ',
    jjlb: 'ETF',
  };
  const blankSupplementRow = { ...supplementRow, sys_key: "<a href='#'><u>159920</u></a>", nhzs: ' ' };

  function memoryCache(initial?: unknown) {
    let value = initial as unknown;
    return {
      load: async () => value,
      save: async (next: unknown) => { value = next; },
      get value() { return value; },
    };
  }

  function requestMock(options: {
    supplementRows?: unknown[];
    supplementMetadata?: Record<string, unknown>;
    supplementStatus?: number;
    supplementSnapshotDate?: string;
    primarySnapshotDate?: string;
  } = {}) {
    const calls: URL[] = [];
    const supplementRows = options.supplementRows ?? [supplementRow, blankSupplementRow];
    const request: OfficialUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      calls.push(url);
      if (url.hostname === 'query.sse.com.cn') {
        return new Response('jsonpCallback(' + JSON.stringify({
          pageHelp: { pageNo: 1, pageSize: 25, pageCount: 1, total: 1, data: [sseRow] },
        }) + ');', { status: 200 });
      }
      if (url.searchParams.get('CATALOGID') === 'fund_etf') {
        if (options.supplementStatus && options.supplementStatus >= 400) {
          return new Response('upstream error', { status: options.supplementStatus });
        }
        return new Response(JSON.stringify([{
          metadata: options.supplementMetadata ?? {
            pageno: 1,
            pagesize: 10,
            pagecount: 1,
            recordcount: supplementRows.length,
            subname: options.supplementSnapshotDate ?? options.primarySnapshotDate ?? '2026-12-04',
          },
          data: supplementRows,
        }]), { status: 200 });
      }
      return new Response(JSON.stringify([{
        metadata: {
          pageno: 1, pagesize: 20, pagecount: 1, recordcount: 1,
          subname: options.primarySnapshotDate ?? '2026-12-04',
        },
        data: [szseRow],
      }]), { status: 200 });
    });
    return { request, calls, supplementCalls: () => calls.filter((url) => url.searchParams.get('CATALOGID') === 'fund_etf') };
  }

  it('merges fund_etf index codes by ETF code without touching the primary row fields', async () => {
    const { request, supplementCalls } = requestMock();
    const cache = memoryCache();
    const result = await fetchOfficialEtfUniverse(
      new AbortController().signal, request, () => '2026-12-04T00:00:00.000Z',
      { szseIndexSupplementCache: cache },
    );
    const szse = result.rows.find((row) => row.code === '159915')!;
    expect(szse.benchmark.indexCode).toBe('399006');
    expect(szse.benchmark.indexName).toBe('创业板指数');
    expect(szse.shortName).toBe('创业板ETF');
    expect(szse.listingDate).toBe('2011-05-25');
    expect(szse.categoryLabel).toBe('股票基金');
    expect(szse.sourceEvidence.queryId).toBe('CATALOGID=1000_lf');
    expect(result.szseIndexSupplement).toMatchObject({
      cacheHit: false, requestCount: 1, mapped: 1, missing: 0, saved: true,
    });
    expect(supplementCalls()).toHaveLength(1);
    expect(supplementCalls()[0].searchParams.get('CATALOGID')).toBe('fund_etf');
    expect(cache.value).toMatchObject({ schemaVersion: 1, sourceSnapshotDate: '2026-12-04' });
  });

  it('fetches supplement pages 2..pageCount concurrently after page 1 and preserves entry order', async () => {
    const startedPages: number[] = [];
    const gates = new Map<number, () => void>();
    let active = 0;
    let maxActive = 0;
    const supplementRowFor = (code: string, indexCode: string, indexName: string) => ({
      ...supplementRow,
      sys_key: `<a href='https://fund.szse.cn/marketdata/trade/index.html?code=${code}'><u>${code}</u></a>`,
      nhzs: `${indexCode} ${indexName} `,
    });
    const request: OfficialUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'query.sse.com.cn') {
        return new Response('jsonpCallback(' + JSON.stringify({
          pageHelp: { pageNo: 1, pageSize: 25, pageCount: 1, total: 1, data: [sseRow] },
        }) + ');', { status: 200 });
      }
      if (url.searchParams.get('CATALOGID') === 'fund_etf') {
        const pageNo = Number(url.searchParams.get('PAGENO'));
        if (pageNo === 1) {
          return new Response(JSON.stringify([{
            metadata: { pageno: 1, pagesize: 1, pagecount: 3, recordcount: 3, subname: '2026-12-04' },
            data: [supplementRowFor('159915', '399006', '创业板指数')],
          }]), { status: 200 });
        }
        startedPages.push(pageNo);
        active += 1;
        maxActive = Math.max(maxActive, active);
        try {
          await Promise.race([
            new Promise<void>((resolve) => { gates.set(pageNo, resolve); }),
            new Promise<void>((resolve) => setTimeout(resolve, 2000)),
          ]);
          const rows = pageNo === 2
            ? [supplementRowFor('159916', '399001', '深证成指')]
            : [supplementRowFor('159917', '399005', '中小100')];
          return new Response(JSON.stringify([{
            metadata: { pageno: pageNo, pagesize: 1, pagecount: 3, recordcount: 3, subname: '2026-12-04' },
            data: rows,
          }]), { status: 200 });
        } finally {
          active -= 1;
        }
      }
      return new Response(JSON.stringify([{
        metadata: { pageno: 1, pagesize: 20, pagecount: 1, recordcount: 1, subname: '2026-12-04' },
        data: [szseRow],
      }]), { status: 200 });
    });
    let saved: { entries?: Array<{ code: string }> } | undefined;
    const cache = {
      load: async () => undefined,
      save: async (next: unknown) => { saved = next as { entries?: Array<{ code: string }> }; },
    };

    const pending = fetchOfficialEtfUniverse(
      new AbortController().signal, request, () => '2026-12-04T00:00:00.000Z',
      { szseIndexSupplementCache: cache },
    );
    const deadline = Date.now() + 1200;
    while (!(startedPages.includes(2) && startedPages.includes(3)) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const concurrentStart = startedPages.includes(2) && startedPages.includes(3) && maxActive >= 2;
    for (const release of gates.values()) release();
    const result = await pending;

    expect(concurrentStart).toBe(true);
    expect(maxActive).toBeLessThanOrEqual(4);
    expect(result.szseIndexSupplement).toMatchObject({ cacheHit: false, requestCount: 3, mapped: 1, missing: 0, saved: true });
    expect(saved?.entries?.map((entry) => entry.code)).toEqual(['159915', '159916', '159917']);
  });

  it('aborts in-flight supplement pages on failure and never saves a partial cache', async () => {
    const requestedPages: number[] = [];
    const abortedPages: number[] = [];
    let resolvePage3Started!: () => void;
    const page3Started = new Promise<void>((resolve) => { resolvePage3Started = resolve; });
    const request: OfficialUniverseRequest = vi.fn(async (input, init) => {
      const url = new URL(String(input));
      if (url.hostname === 'query.sse.com.cn') {
        return new Response('jsonpCallback(' + JSON.stringify({
          pageHelp: { pageNo: 1, pageSize: 25, pageCount: 1, total: 1, data: [sseRow] },
        }) + ');', { status: 200 });
      }
      if (url.searchParams.get('CATALOGID') === 'fund_etf') {
        const pageNo = Number(url.searchParams.get('PAGENO'));
        requestedPages.push(pageNo);
        if (pageNo === 1) {
          return new Response(JSON.stringify([{
            metadata: { pageno: 1, pagesize: 1, pagecount: 4, recordcount: 4, subname: '2026-12-04' },
            data: [supplementRow],
          }]), { status: 200 });
        }
        if (pageNo === 2) {
          await page3Started;
          return new Response('upstream error', { status: 503 });
        }
        if (pageNo === 3) {
          resolvePage3Started();
          await new Promise<void>((_resolve, reject) => {
            const signal = init?.signal;
            if (!signal) { reject(new Error('missing abort signal')); return; }
            if (signal.aborted) { abortedPages.push(3); reject(new Error('aborted')); return; }
            signal.addEventListener('abort', () => {
              abortedPages.push(3);
              reject(new Error('aborted'));
            }, { once: true });
          });
        }
        return new Response(JSON.stringify([{
          metadata: { pageno: pageNo, pagesize: 1, pagecount: 4, recordcount: 4, subname: '2026-12-04' },
          data: [blankSupplementRow],
        }]), { status: 200 });
      }
      return new Response(JSON.stringify([{
        metadata: { pageno: 1, pagesize: 20, pagecount: 1, recordcount: 1, subname: '2026-12-04' },
        data: [szseRow],
      }]), { status: 200 });
    });
    const save = vi.fn(async () => undefined);
    const cache = { load: async () => undefined, save };

    const result = await fetchOfficialEtfUniverse(
      new AbortController().signal, request, () => '2026-12-04T00:00:00.000Z',
      { szseIndexSupplementCache: cache },
    );

    expect(result.rows.find((row) => row.code === '159915')?.benchmark.indexCode).toBeNull();
    expect(result.szseIndexSupplement).toMatchObject({ failed: true, saved: false });
    expect(save).not.toHaveBeenCalled();
    expect(abortedPages).toEqual([3]);
    expect(requestedPages).toEqual([1, 2, 3]);
  });

  it('reuses the cache for the same snapshot date and issues zero fund_etf requests', async () => {
    const first = requestMock();
    const cache = memoryCache();
    await fetchOfficialEtfUniverse(
      new AbortController().signal, first.request, () => '2026-12-04T00:00:00.000Z',
      { szseIndexSupplementCache: cache },
    );
    expect(first.supplementCalls()).toHaveLength(1);

    const second = requestMock();
    const result = await fetchOfficialEtfUniverse(
      new AbortController().signal, second.request, () => '2026-12-04T01:00:00.000Z',
      { szseIndexSupplementCache: cache },
    );
    expect(second.supplementCalls()).toHaveLength(0);
    expect(result.szseIndexSupplement).toMatchObject({ cacheHit: true, requestCount: 0, mapped: 1 });
  });

  it('refetches and replaces the cache when the primary snapshot date changes', async () => {
    const cache = memoryCache({
      schemaVersion: 1,
      sourceSnapshotDate: '2026-12-03',
      fetchedAt: '2026-12-03T00:00:00.000Z',
      entries: [{ code: '159915', indexCode: 'OLDCODE' }],
    });
    const { request, supplementCalls } = requestMock();
    const result = await fetchOfficialEtfUniverse(
      new AbortController().signal, request, () => '2026-12-04T00:00:00.000Z',
      { szseIndexSupplementCache: cache },
    );
    expect(supplementCalls()).toHaveLength(1);
    expect(result.rows.find((row) => row.code === '159915')?.benchmark.indexCode).toBe('399006');
    expect((cache.value as Record<string, unknown>).sourceSnapshotDate).toBe('2026-12-04');
  });

  it('keeps the primary scan intact when the supplement request fails', async () => {
    const cache = memoryCache();
    const { request } = requestMock({ supplementStatus: 503 });
    const result = await fetchOfficialEtfUniverse(
      new AbortController().signal, request, () => '2026-12-04T00:00:00.000Z',
      { szseIndexSupplementCache: cache },
    );
    expect(result.rows.map((row) => row.code).sort()).toEqual(['159915', '510300']);
    expect(result.rows.find((row) => row.code === '159915')?.benchmark.indexCode).toBeNull();
    expect(result.szseIndexSupplement).toMatchObject({ failed: true, saved: false });
    expect(cache.value).toBeUndefined();
  });

  it('does not save or use a supplement whose source date differs from the primary snapshot', async () => {
    const cache = memoryCache();
    const { request } = requestMock({ primarySnapshotDate: '2026-12-04', supplementSnapshotDate: '2026-12-03' });
    const result = await fetchOfficialEtfUniverse(
      new AbortController().signal, request, () => '2026-12-04T00:00:00.000Z',
      { szseIndexSupplementCache: cache },
    );
    expect(result.rows.find((row) => row.code === '159915')?.benchmark.indexCode).toBeNull();
    expect(cache.value).toBeUndefined();
    expect(result.szseIndexSupplement).toMatchObject({ saved: false });
  });

  it('rejects an incomplete supplement page and never saves it', async () => {
    const cache = memoryCache();
    const { request } = requestMock({
      supplementMetadata: { pageno: 1, pagesize: 10, pagecount: 1, recordcount: 3, subname: '2026-12-04' },
    });
    const result = await fetchOfficialEtfUniverse(
      new AbortController().signal, request, () => '2026-12-04T00:00:00.000Z',
      { szseIndexSupplementCache: cache },
    );
    expect(result.rows.find((row) => row.code === '159915')?.benchmark.indexCode).toBeNull();
    expect(result.szseIndexSupplement).toMatchObject({ failed: true });
    expect(cache.value).toBeUndefined();
  });

  it('does not fetch the supplement when no cache adapter is provided', async () => {
    const { request, supplementCalls } = requestMock();
    const result = await fetchOfficialEtfUniverse(new AbortController().signal, request);
    expect(supplementCalls()).toHaveLength(0);
    expect(result.szseIndexSupplement).toBeUndefined();
    expect(result.rows.find((row) => row.code === '159915')?.benchmark.indexCode).toBeNull();
  });
});

describe('official universe failure boundaries', () => {
  const secondSzseRow = {
    ...szseRow,
    sys_key: "<a href='https://fund.szse.cn/marketdata/trade/index.html?code=159920'><u>159920</u></a>",
    jjjcurl: "<a href='https://fund.szse.cn/disclosurelist/index.html?stock=159920'><u>恒生ETF</u></a>",
  };

  it('rejects a non-OK exchange response without requesting the next exchange', async () => {
    const hosts: string[] = [];
    const request: OfficialUniverseRequest = vi.fn(async (input) => {
      hosts.push(new URL(String(input)).hostname);
      return new Response('upstream unavailable', { status: 503 });
    });

    await expect(fetchOfficialEtfUniverse(new AbortController().signal, request))
      .rejects.toThrow('SSE ETF 列表 HTTP 503');
    expect(hosts).toEqual(['query.sse.com.cn']);
  });

  it('accepts the current non-paginated SSE envelope when response pageSize covers all rows', async () => {
    const request: OfficialUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'query.sse.com.cn') {
        return new Response('jsonpCallback(' + JSON.stringify({
          pageHelp: {
            pageNo: 1,
            pageSize: 30,
            pageCount: 1,
            total: 2,
            data: [sseRow, { ...sseRow, fundCode: '510500', secNameFull: '中证500ETF', fundAbbr: '中证500ETF' }],
          },
        }) + ');', { status: 200 });
      }
      return new Response(JSON.stringify([{
        metadata: { pageno: 1, pagesize: 20, pagecount: 1, recordcount: 1, subname: '2026-12-18' },
        data: [szseRow],
      }]), { status: 200 });
    });

    const result = await fetchOfficialEtfUniverse(new AbortController().signal, request);

    expect(result.sse.rows.map((row) => row.code)).toEqual(['510300', '510500']);
    expect(result.sse).toMatchObject({ total: 2, pageSize: 30, pageCount: 1 });
  });

  it('rejects SZSE pagination metadata changes during retrieval', async () => {
    const request: OfficialUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'query.sse.com.cn') {
        return new Response('jsonpCallback(' + JSON.stringify({
          pageHelp: { pageNo: 1, pageSize: 25, pageCount: 1, total: 1, data: [sseRow] },
        }) + ');', { status: 200 });
      }
      const page = Number(url.searchParams.get('PAGENO'));
      return new Response(JSON.stringify([{
        metadata: {
          pageno: page,
          pagesize: 1,
          pagecount: 2,
          recordcount: 2,
          subname: page === 1 ? '2026-12-18' : '2026-12-19',
        },
        data: [page === 1 ? szseRow : { ...szseRow, ...secondSzseRow }],
      }]), { status: 200 });
    });

    await expect(fetchOfficialEtfUniverse(new AbortController().signal, request))
      .rejects.toThrow('SZSE pagination metadata changed during retrieval');
  });

  it('rejects an empty SZSE page before the reported total is reached', async () => {
    const request: OfficialUniverseRequest = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'query.sse.com.cn') {
        return new Response('jsonpCallback(' + JSON.stringify({
          pageHelp: { pageNo: 1, pageSize: 25, pageCount: 1, total: 1, data: [sseRow] },
        }) + ');', { status: 200 });
      }
      const page = Number(url.searchParams.get('PAGENO'));
      return new Response(JSON.stringify([{
        metadata: { pageno: page, pagesize: 1, pagecount: 2, recordcount: 2, subname: '2026-12-18' },
        data: page === 1 ? [szseRow] : [],
      }]), { status: 200 });
    });

    await expect(fetchOfficialEtfUniverse(new AbortController().signal, request))
      .rejects.toThrow('SZSE row count does not match page metadata');
  });
});
