import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchDailyHistory } from './fetch-history.mjs';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ETF history network adapter input contract', () => {
  it('rejects an invalid exchange instead of silently routing it to Shenzhen', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchDailyHistory({ code: '510300', exchange: 'BJ' })).rejects.toThrow('exchange 必须为 SH 或 SZ');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects invalid code and history depth before requesting the provider', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchDailyHistory({ code: '51030', exchange: 'SH' })).rejects.toThrow('code 必须为 6 位证券代码');
    await expect(fetchDailyHistory({ code: '510300', exchange: 'SH', minBars: 0 })).rejects.toThrow('minBars 必须为正整数');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('enforces Eastmoney page size limit before making a request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchDailyHistory({ code: '510300', exchange: 'SH', maxBarsPerPage: 1001 }))
      .rejects.toThrow('maxBarsPerPage 必须为 1～1000 的整数');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
