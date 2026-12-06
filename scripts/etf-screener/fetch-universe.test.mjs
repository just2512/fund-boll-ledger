import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchUniverse } from './fetch-universe.mjs';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stubPages(pages) {
  const queue = [...pages];
  const fetchMock = vi.fn(async () => {
    const page = queue.shift();
    if (!page) throw new Error('unexpected extra page request');
    return {
      ok: true,
      json: async () => ({ data: page }),
    };
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('Eastmoney ETF universe pagination integrity', () => {
  it('loads all pages and preserves exchange identity', async () => {
    const fetchMock = stubPages([
      {
        total: 3,
        diff: [
          { f12: '510300', f13: '1', f14: '沪深300ETF' },
          { f12: '159915', f13: '0', f14: '创业板ETF' },
        ],
      },
      {
        total: 3,
        diff: [{ f12: '510500', f13: '1', f14: '中证500ETF' }],
      },
    ]);

    const snapshot = await fetchUniverse({ pz: 2 });

    expect(snapshot).toMatchObject({
      source: 'eastmoney-clist',
      parserVersion: 'clist-v2',
      total: 3,
      count: 3,
    });
    expect(snapshot.rows.map((row) => [row.code, row.exchange])).toEqual([
      ['510300', 'SH'],
      ['159915', 'SZ'],
      ['510500', 'SH'],
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects a page sequence whose total changes during pagination', async () => {
    stubPages([
      { total: 3, diff: [{ f12: '510300', f13: '1', f14: '沪深300ETF' }] },
      { total: 4, diff: [{ f12: '510500', f13: '1', f14: '中证500ETF' }] },
    ]);

    await expect(fetchUniverse({ pz: 1 })).rejects.toThrow('分页期间总数变化');
  });

  it('rejects an empty first page for a non-empty universe', async () => {
    stubPages([{ total: 1, diff: [] }]);

    await expect(fetchUniverse()).rejects.toThrow('第 1 页为空');
  });

  it('rejects an empty page before the reported total is reached', async () => {
    stubPages([
      { total: 2, diff: [{ f12: '510300', f13: '1', f14: '沪深300ETF' }] },
      { total: 2, diff: [] },
    ]);

    await expect(fetchUniverse({ pz: 1 })).rejects.toThrow('提前返回空页');
  });

  it('rejects duplicate codes instead of publishing a silently shortened universe', async () => {
    stubPages([
      { total: 2, diff: [{ f12: '510300', f13: '1', f14: '沪深300ETF' }] },
      { total: 2, diff: [{ f12: '510300', f13: '1', f14: '沪深300ETF' }] },
    ]);

    await expect(fetchUniverse({ pz: 1 })).rejects.toThrow('重复 ETF 代码');
  });

  it('rejects unknown market codes instead of assigning them to Shenzhen', async () => {
    stubPages([
      { total: 1, diff: [{ f12: '510300', f13: '9', f14: '沪深300ETF' }] },
    ]);

    await expect(fetchUniverse()).rejects.toThrow('未知市场代码');
  });

  it('rejects invalid page sizes before making a request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchUniverse({ pz: 101 })).rejects.toThrow('pz 必须为 1～100 的整数');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
