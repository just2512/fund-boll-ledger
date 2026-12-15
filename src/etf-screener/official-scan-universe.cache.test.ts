import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OfficialEtfListing } from './official-universe';
import type { SzseIndexSupplementCacheAdapter } from './szse-index-supplement';

const { fetchOfficialEtfUniverseMock } = vi.hoisted(() => ({
  fetchOfficialEtfUniverseMock: vi.fn(),
}));

vi.mock('./official-universe-fetch', () => ({
  fetchOfficialEtfUniverse: fetchOfficialEtfUniverseMock,
}));

vi.mock('../storage', () => ({
  loadSzseIndexSupplementCache: vi.fn(async () => null),
  saveSzseIndexSupplementCache: vi.fn(async () => undefined),
}));

import { fetchOfficialEtfScanUniverse } from './official-scan-universe';

function listing(code = '510300'): OfficialEtfListing {
  return {
    assetType: 'etf',
    exchange: 'SSE',
    code,
    shortName: '沪深300ETF',
    fullName: null,
    listingDate: '2012-05-28',
    managerCompany: null,
    fundManager: null,
    trusteeName: null,
    categoryCode: '01',
    categoryLabel: null,
    etfStyle: 'passive',
    benchmark: {
      indexCode: '000300',
      indexName: '沪深300指数',
      provider: null,
      methodologyVersion: null,
      returnType: null,
      currency: null,
      fxHedged: null,
    },
    currencyCategory: 'unknown',
    assetClass: 'stock',
    marketScope: 'domestic',
    classificationSource: {
      exchange: 'SSE',
      field: 'subClass',
      value: '01',
      referenceUrl: 'https://www.sse.com.cn/reference',
    },
    listingStatus: 'unknown',
    strategyType: null,
    replicationMethod: null,
    currentScaleText: null,
    navDetailParameter: null,
    sourceEvidence: {
      endpoint: 'https://query.sse.com.cn/commonSoaQuery.do',
      queryId: 'FUND_LIST',
      requestParams: { fundType: '00', subClass: '01,02,33' },
      requestedAt: '2026-12-15T00:00:00.000Z',
      responseSnapshotDate: null,
    },
    raw: {},
  };
}

function snapshot(code = '510300') {
  return { rows: [listing(code)] } as never;
}

function customSupplementCache(): SzseIndexSupplementCacheAdapter {
  return {
    load: vi.fn(async () => null),
    save: vi.fn(async () => undefined),
  };
}

describe('same-day official ETF universe cache', () => {
  beforeEach(() => {
    fetchOfficialEtfUniverseMock.mockReset();
    fetchOfficialEtfUniverseMock.mockImplementation(async () => snapshot());
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reuses the official membership within one Shanghai day and returns isolated row objects', async () => {
    vi.setSystemTime(new Date('2026-12-14T16:00:00.000Z')); // 2026-12-15 00:00 Shanghai
    const signal = new AbortController().signal;

    const first = await fetchOfficialEtfScanUniverse(signal);
    first.rows[0].name = 'caller mutation';

    vi.setSystemTime(new Date('2026-12-15T15:59:59.000Z')); // still 2026-12-15 in Shanghai
    const second = await fetchOfficialEtfScanUniverse(signal);

    expect(fetchOfficialEtfUniverseMock).toHaveBeenCalledTimes(1);
    expect(second.rows).toHaveLength(1);
    expect(second.rows[0].name).toBe('沪深300ETF');
    expect(second.rows).not.toBe(first.rows);
    expect(second.rows[0]).not.toBe(first.rows[0]);
  });

  it('refreshes the official list when the Shanghai calendar date changes', async () => {
    const signal = new AbortController().signal;
    vi.setSystemTime(new Date('2026-12-15T15:59:59.000Z')); // 2026-12-15 23:59:59 Shanghai
    await fetchOfficialEtfScanUniverse(signal);

    vi.setSystemTime(new Date('2026-12-15T16:00:00.000Z')); // 2026-12-16 00:00 Shanghai
    await fetchOfficialEtfScanUniverse(signal);

    expect(fetchOfficialEtfUniverseMock).toHaveBeenCalledTimes(2);
  });

  it('keeps currency inclusion variants separate and bypasses the memory cache for custom adapters', async () => {
    const signal = new AbortController().signal;
    vi.setSystemTime(new Date('2026-12-18T04:00:00.000Z'));

    await fetchOfficialEtfScanUniverse(signal);
    await fetchOfficialEtfScanUniverse(signal, { includeCurrencyEtfs: true });
    expect(fetchOfficialEtfUniverseMock).toHaveBeenCalledTimes(2);

    await fetchOfficialEtfScanUniverse(signal, { szseIndexSupplementCache: customSupplementCache() });
    await fetchOfficialEtfScanUniverse(signal, { szseIndexSupplementCache: customSupplementCache() });
    expect(fetchOfficialEtfUniverseMock).toHaveBeenCalledTimes(4);
  });

  it('honors cancellation before serving a cached membership snapshot', async () => {
    const signal = new AbortController();
    signal.abort();
    vi.setSystemTime(new Date('2026-12-20T04:00:00.000Z'));

    await expect(fetchOfficialEtfScanUniverse(signal.signal)).rejects.toThrow('沪深官方 ETF 扫描池获取已取消');
    expect(fetchOfficialEtfUniverseMock).not.toHaveBeenCalled();
  });
});
