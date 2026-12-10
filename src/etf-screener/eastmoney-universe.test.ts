import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchEastmoneyEtfUniverse, parseEastmoneyEtfUniversePage } from './eastmoney-universe';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Eastmoney ETF universe parser', () => {
  it('maps six-digit codes and exchange while keeping unsupported classification unknown', () => {
    const result = parseEastmoneyEtfUniversePage({
      data: {
        total: 2,
        diff: [
          { f12: '510300', f13: 1, f14: '沪深300ETF' },
          { f12: '159915', f13: 0, f14: '创业板ETF' },
        ],
      },
    });
    expect(result.total).toBe(2);
    expect(result.rows.map((row) => [row.code, row.exchange])).toEqual([
      ['510300', 'SH'], ['159915', 'SZ'],
    ]);
    expect(result.rows[0].assetClass).toBe('unknown');
    expect(result.rows[0].marketScope).toBe('unknown');
    expect(result.rows[0].instrumentStatus).toBe('unknown');
  });

  it('uses the Eastmoney ETF delay mirror after primary-host transport failures when explicitly enabled', async () => {
    vi.useFakeTimers();
    const requestedHosts: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const host = new URL(String(input)).hostname;
      requestedHosts.push(host);
      if (host === 'push2.eastmoney.com') throw new TypeError('fetch failed');
      return new Response(JSON.stringify({
        data: { total: 1, diff: [{ f12: '510300', f13: 1, f14: '沪深300ETF' }] },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const pending = fetchEastmoneyEtfUniverse(new AbortController().signal, { allowDelayMirrorFallback: true });
      const assertion = expect(pending).resolves.toMatchObject({
        total: 1, count: 1, pageSize: 100, pageCount: 1,
        snapshotDate: null,
        requestedAt: expect.stringMatching(/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$/),
        endpoint: 'https://push2delay.eastmoney.com/api/qt/clist/get',
      });
      await vi.runAllTimersAsync();
      await assertion;
      expect(requestedHosts).toEqual([
        'push2.eastmoney.com', 'push2.eastmoney.com', 'push2.eastmoney.com', 'push2delay.eastmoney.com',
      ]);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('uses the Eastmoney delay mirror after native reqwest transport failures when explicitly enabled', async () => {
    vi.useFakeTimers();
    const requestedHosts: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const host = new URL(String(input)).hostname;
      requestedHosts.push(host);
      if (host === 'push2.eastmoney.com') {
        throw new Error('error sending request for url (https://push2.eastmoney.com/api/qt/clist/get)');
      }
      return new Response(JSON.stringify({
        data: { total: 1, diff: [{ f12: '510300', f13: 1, f14: '沪深300ETF' }] },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const pending = fetchEastmoneyEtfUniverse(new AbortController().signal, { allowDelayMirrorFallback: true });
      const assertion = expect(pending).resolves.toMatchObject({
        total: 1, count: 1, pageSize: 100, pageCount: 1,
        snapshotDate: null,
        requestedAt: expect.stringMatching(/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$/),
        endpoint: 'https://push2delay.eastmoney.com/api/qt/clist/get',
      });
      await vi.runAllTimersAsync();
      await assertion;
      expect(requestedHosts).toEqual([
        'push2.eastmoney.com', 'push2.eastmoney.com', 'push2.eastmoney.com',
        'push2delay.eastmoney.com',
      ]);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('keeps production-universe fetches on the primary host by default', async () => {
    const requestedHosts: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      requestedHosts.push(new URL(String(input)).hostname);
      return new Response(JSON.stringify({
        data: { total: 1, diff: [{ f12: '510300', f13: 1, f14: '沪深300ETF' }] },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchEastmoneyEtfUniverse(new AbortController().signal);
    expect(result.endpoint).toBe('https://push2.eastmoney.com/api/qt/clist/get');
    expect(result).toMatchObject({
      pageSize: 100,
      pageCount: 1,
      snapshotDate: null,
      requestedAt: expect.stringMatching(/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$/),
    });
    expect(requestedHosts).toEqual(['push2.eastmoney.com']);
  });

  it('rejects unknown exchange codes rather than guessing', () => {
    expect(() => parseEastmoneyEtfUniversePage({
      data: { total: 1, diff: [{ f12: '510300', f13: 2, f14: 'ETF' }] },
    })).toThrow('未知市场代码');
  });

  it('rejects malformed records and invalid total counts', () => {
    expect(() => parseEastmoneyEtfUniversePage({
      data: { total: 1, diff: [{ f12: 'ABC', f13: 1, f14: 'ETF' }] },
    })).toThrow('非法代码');
    expect(() => parseEastmoneyEtfUniversePage({
      data: { total: 0, diff: [] },
    })).toThrow('总数无效');
  });
  it('rejects an incomplete intermediate page instead of masking it with later rows', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const page = Number(new URL(String(input)).searchParams.get('pn'));
      const start = page === 1 ? 0 : page === 2 ? 100 : 101;
      const count = page === 1 ? 100 : 1;
      const diff = Array.from({ length: count }, (_, index) => ({
        f12: String(510000 + start + index).padStart(6, '0'),
        f13: 1,
        f14: `ETF ${start + index}`,
      }));
      return new Response(JSON.stringify({ data: { total: 102, diff } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchEastmoneyEtfUniverse(new AbortController().signal))
      .rejects.toThrow('第 2 页行数不完整：1/2');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('paces every ETF universe page through the shared provider limiter', async () => {
    vi.useFakeTimers();
    const starts: number[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      starts.push(Date.now());
      const page = Number(new URL(String(input)).searchParams.get('pn'));
      const count = page === 1 ? 100 : page === 2 ? 100 : 1;
      const start = page === 1 ? 0 : page === 2 ? 100 : 200;
      const diff = Array.from({ length: count }, (_, index) => ({
        f12: String(510000 + start + index).padStart(6, '0'),
        f13: 1,
        f14: `ETF ${start + index}`,
      }));
      return new Response(JSON.stringify({ data: { total: 201, diff } }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const pending = fetchEastmoneyEtfUniverse(new AbortController().signal);
      const assertion = expect(pending).resolves.toMatchObject({
        total: 201,
        count: 201,
        pageSize: 100,
        pageCount: 3,
        snapshotDate: null,
        requestedAt: expect.stringMatching(/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$/),
      });
      await vi.runAllTimersAsync();
      await assertion;
      expect(starts).toHaveLength(3);
      expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(150);
      expect(starts[2] - starts[1]).toBeGreaterThanOrEqual(150);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('times out a stalled universe page and does not retry the aborted request', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted', 'AbortError'));
        }, { once: true });
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const pending = fetchEastmoneyEtfUniverse(new AbortController().signal);
    const rejected = expect(pending).rejects.toThrow('东方财富 ETF 列表请求超时');
    await vi.advanceTimersByTimeAsync(12_000);
    await rejected;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

});
