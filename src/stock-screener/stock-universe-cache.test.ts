import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  StockUniverseError,
  filterStockUniverse,
  type OfficialStockListing,
  type OfficialStockSourceSnapshot,
  type OfficialStockUniverseSnapshot,
} from './official-stock-universe';
import {
  clearOfficialStockUniverseCache,
  createStockUniverseSnapshotCache,
  isCompleteOfficialStockUniverseSnapshot,
  loadOfficialStockUniverse,
  officialStockUniverseSnapshotDate,
  shanghaiCalendarDateKey,
} from './stock-universe-cache';

const { fetchOfficialStockUniverseMock } = vi.hoisted(() => ({
  fetchOfficialStockUniverseMock: vi.fn(),
}));

vi.mock('./official-stock-universe-fetch', () => ({
  fetchOfficialStockUniverse: fetchOfficialStockUniverseMock,
}));

const SSE_ENDPOINT = 'https://query.sse.com.cn/sseQuery/commonQuery.do';
const SZSE_ENDPOINT = 'https://www.szse.cn/api/report/ShowReport/data';

function listing(exchange: 'SSE' | 'SZSE', code: string): OfficialStockListing {
  return {
    assetType: 'stock',
    exchange,
    code,
    name: `股票${code}`,
    board: 'main',
    listingDate: '2000-01-01',
    listingStatus: 'listed',
    stStatus: 'not_st',
    delistingPeriod: exchange === 'SZSE' ? 'no' : 'unknown',
    suspensionStatus: exchange === 'SSE' ? 'trading' : 'unknown',
    statusEvidence: { listingStatus: null, stStatus: null, delistingPeriod: null, suspensionStatus: null },
    sourceEvidence: {
      exchange,
      endpoint: exchange === 'SSE' ? SSE_ENDPOINT : SZSE_ENDPOINT,
      queryId: exchange === 'SSE' ? 'COMMON_SSE_CP_GPJCTPZ_GPLB_GP_L' : 'CATALOGID=1110&TABKEY=tab1',
      requestParams: {},
      requestedAt: '2026-12-31T02:00:00.000Z',
      responseSnapshotDate: exchange === 'SZSE' ? '2026-12-31' : null,
    },
    raw: {},
  };
}

function sourceSnapshot(
  exchange: 'SSE' | 'SZSE',
  rows: readonly OfficialStockListing[],
  snapshotDate: string | null,
): OfficialStockSourceSnapshot {
  return {
    exchange,
    endpoint: exchange === 'SSE' ? SSE_ENDPOINT : SZSE_ENDPOINT,
    queryId: exchange === 'SSE' ? 'COMMON_SSE_CP_GPJCTPZ_GPLB_GP_L' : 'CATALOGID=1110&TABKEY=tab1',
    requestedAt: '2026-12-31T02:00:00.000Z',
    snapshotDate,
    pageSize: 2000,
    pageCount: 1,
    total: rows.length,
    fetchedRowCount: rows.length,
    excludedNonAShareRowCount: 0,
    rows,
  };
}

interface UniverseOptions {
  fetchedAt?: string;
  sseSnapshotDate?: string | null;
  szseSnapshotDate?: string | null;
}

function universeSnapshot(options: UniverseOptions = {}): OfficialStockUniverseSnapshot {
  const sseRows = [listing('SSE', '600000'), listing('SSE', '600001')];
  const szseRows = [listing('SZSE', '000001'), listing('SZSE', '300750')];
  const szseSnapshotDate = options.szseSnapshotDate === undefined ? '2026-12-31' : options.szseSnapshotDate;
  return {
    schemaVersion: 1,
    fetchedAt: options.fetchedAt ?? '2026-12-31T02:00:00.000Z',
    sse: sourceSnapshot('SSE', sseRows, options.sseSnapshotDate ?? null),
    szse: sourceSnapshot('SZSE', szseRows, szseSnapshotDate),
    rows: [...sseRows, ...szseRows],
    exchangeCoverage: { SSE: 'SUPPORTED', SZSE: 'SUPPORTED', BSE: 'BLOCKED' },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('shanghaiCalendarDateKey', () => {
  it('derives the Shanghai calendar day across the UTC boundary', () => {
    expect(shanghaiCalendarDateKey(new Date('2026-12-31T15:59:59.000Z'))).toBe('2026-12-31');
    expect(shanghaiCalendarDateKey(new Date('2026-12-31T16:00:00.000Z'))).toBe('2027-01-01');
  });
});

describe('officialStockUniverseSnapshotDate', () => {
  it('returns the official SZSE snapshotDate only when it is a valid ISO calendar date', () => {
    expect(officialStockUniverseSnapshotDate({ szse: { snapshotDate: '2026-12-31' } })).toBe('2026-12-31');
    expect(officialStockUniverseSnapshotDate({ szse: { snapshotDate: null } })).toBeNull();
    expect(officialStockUniverseSnapshotDate({ szse: { snapshotDate: '' } })).toBeNull();
    expect(officialStockUniverseSnapshotDate({ szse: { snapshotDate: '2026-02-30' } })).toBeNull();
    expect(officialStockUniverseSnapshotDate({ szse: { snapshotDate: '2026/12/31' } })).toBeNull();
  });
});

describe('official stock universe same-day snapshot cache', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fetchOfficialStockUniverseMock.mockReset();
    clearOfficialStockUniverseCache();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reuses a complete snapshot within one Shanghai day and preserves source, snapshotDate, fetchedAt and order', async () => {
    vi.setSystemTime(new Date('2026-12-31T02:00:00.000Z')); // 2026-12-31 10:00 Shanghai
    const snapshot = universeSnapshot();
    fetchOfficialStockUniverseMock.mockResolvedValue(snapshot);
    const signal = new AbortController().signal;

    const first = await loadOfficialStockUniverse(signal);
    vi.setSystemTime(new Date('2026-12-31T15:30:00.000Z')); // 2026-12-31 23:30 Shanghai
    const second = await loadOfficialStockUniverse(signal);

    expect(fetchOfficialStockUniverseMock).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    expect(second.fetchedAt).toBe(first.fetchedAt);
    expect(second.fetchedAt).toBe('2026-12-31T02:00:00.000Z');
    expect(second.szse.snapshotDate).toBe('2026-12-31');
    expect(second.szse.endpoint).toBe(SZSE_ENDPOINT);
    expect(second.sse.endpoint).toBe(SSE_ENDPOINT);
    expect(second.sse.snapshotDate).toBeNull();
    expect(second.rows.map((row) => row.code)).toEqual(['600000', '600001', '000001', '300750']);
  });

  it('invalidates the cached snapshot when the Shanghai calendar date changes', async () => {
    vi.setSystemTime(new Date('2026-12-31T15:59:59.000Z')); // 2026-12-31 23:59:59 Shanghai
    const firstSnapshot = universeSnapshot({
      fetchedAt: '2026-12-31T15:59:59.000Z',
      szseSnapshotDate: '2026-12-31',
    });
    const secondSnapshot = universeSnapshot({
      fetchedAt: '2026-12-31T16:00:00.000Z',
      szseSnapshotDate: '2027-01-01',
    });
    fetchOfficialStockUniverseMock
      .mockResolvedValueOnce(firstSnapshot)
      .mockResolvedValueOnce(secondSnapshot);
    const signal = new AbortController().signal;

    const first = await loadOfficialStockUniverse(signal);
    vi.setSystemTime(new Date('2026-12-31T16:00:00.000Z')); // 2027-01-01 00:00 Shanghai
    const second = await loadOfficialStockUniverse(signal);

    expect(fetchOfficialStockUniverseMock).toHaveBeenCalledTimes(2);
    expect(first).toBe(firstSnapshot);
    expect(second).toBe(secondSnapshot);
    expect(second.fetchedAt).toBe('2026-12-31T16:00:00.000Z');
    expect(second.szse.snapshotDate).toBe('2027-01-01');
  });

  it('deduplicates concurrent same-day loads into one official request', async () => {
    vi.setSystemTime(new Date('2026-12-31T02:00:00.000Z'));
    const gate = deferred<OfficialStockUniverseSnapshot>();
    fetchOfficialStockUniverseMock.mockImplementation(() => gate.promise);
    const signal = new AbortController().signal;

    const first = loadOfficialStockUniverse(signal);
    const second = loadOfficialStockUniverse(signal);
    expect(fetchOfficialStockUniverseMock).toHaveBeenCalledTimes(1);

    const snapshot = universeSnapshot();
    gate.resolve(snapshot);

    await expect(first).resolves.toBe(snapshot);
    await expect(second).resolves.toBe(snapshot);
    await expect(loadOfficialStockUniverse(signal)).resolves.toBe(snapshot);
    expect(fetchOfficialStockUniverseMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the shared request alive when one waiter cancels and serves the remaining waiter', async () => {
    vi.setSystemTime(new Date('2026-12-31T02:00:00.000Z'));
    const gate = deferred<OfficialStockUniverseSnapshot>();
    let requestSignal: AbortSignal | undefined;
    fetchOfficialStockUniverseMock.mockImplementation((signal: AbortSignal) => {
      requestSignal = signal;
      return gate.promise;
    });
    const firstController = new AbortController();
    const secondController = new AbortController();

    const first = loadOfficialStockUniverse(firstController.signal);
    const second = loadOfficialStockUniverse(secondController.signal);
    firstController.abort();

    const firstError = await first.catch((error: unknown) => error);
    expect(firstError).toBeInstanceOf(StockUniverseError);
    expect((firstError as StockUniverseError).code).toBe('ABORTED');
    expect(requestSignal?.aborted).toBe(false);

    const snapshot = universeSnapshot();
    gate.resolve(snapshot);
    await expect(second).resolves.toBe(snapshot);
    expect(fetchOfficialStockUniverseMock).toHaveBeenCalledTimes(1);
  });

  it('aborts the underlying request and caches nothing when the only waiter cancels', async () => {
    vi.setSystemTime(new Date('2026-12-31T02:00:00.000Z'));
    let requestSignal: AbortSignal | undefined;
    fetchOfficialStockUniverseMock.mockImplementation((signal: AbortSignal) => {
      requestSignal = signal;
      return new Promise<OfficialStockUniverseSnapshot>((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(new StockUniverseError('ABORTED', '官方股票列表获取已取消'));
        }, { once: true });
      });
    });
    const controller = new AbortController();
    const pending = loadOfficialStockUniverse(controller.signal);
    controller.abort();

    const error = await pending.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(StockUniverseError);
    expect((error as StockUniverseError).code).toBe('ABORTED');
    expect(requestSignal?.aborted).toBe(true);

    const snapshot = universeSnapshot();
    fetchOfficialStockUniverseMock.mockResolvedValueOnce(snapshot);
    await expect(loadOfficialStockUniverse(new AbortController().signal)).resolves.toBe(snapshot);
    expect(fetchOfficialStockUniverseMock).toHaveBeenCalledTimes(2);
  });

  it('rejects an already-aborted signal without starting an official request', async () => {
    vi.setSystemTime(new Date('2026-12-31T02:00:00.000Z'));
    const controller = new AbortController();
    controller.abort();

    await expect(loadOfficialStockUniverse(controller.signal)).rejects.toMatchObject({ code: 'ABORTED' });
    expect(fetchOfficialStockUniverseMock).not.toHaveBeenCalled();
  });

  it('bypasses cache and in-flight reuse for explicit refresh and replaces the cached snapshot', async () => {
    vi.setSystemTime(new Date('2026-12-31T02:00:00.000Z'));
    const initial = universeSnapshot({ fetchedAt: '2026-12-31T02:00:00.000Z' });
    const refreshed = universeSnapshot({ fetchedAt: '2026-12-31T03:00:00.000Z' });
    fetchOfficialStockUniverseMock
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(refreshed);
    const signal = new AbortController().signal;

    await expect(loadOfficialStockUniverse(signal)).resolves.toBe(initial);
    await expect(loadOfficialStockUniverse(signal)).resolves.toBe(initial);
    expect(fetchOfficialStockUniverseMock).toHaveBeenCalledTimes(1);

    const afterRefresh = await loadOfficialStockUniverse(signal, { refresh: true });
    expect(afterRefresh).toBe(refreshed);
    expect(fetchOfficialStockUniverseMock).toHaveBeenCalledTimes(2);
    expect(afterRefresh.fetchedAt).toBe('2026-12-31T03:00:00.000Z');

    await expect(loadOfficialStockUniverse(signal)).resolves.toBe(refreshed);
    expect(fetchOfficialStockUniverseMock).toHaveBeenCalledTimes(2);
  });

  it('keeps the previous valid cache when an explicit refresh fails without returning stale data as refresh success', async () => {
    vi.setSystemTime(new Date('2026-12-31T02:00:00.000Z'));
    const initial = universeSnapshot();
    fetchOfficialStockUniverseMock
      .mockResolvedValueOnce(initial)
      .mockRejectedValueOnce(new StockUniverseError('HTTP_ERROR', 'SZSE HTTP 503'));
    const signal = new AbortController().signal;

    await expect(loadOfficialStockUniverse(signal)).resolves.toBe(initial);
    await expect(loadOfficialStockUniverse(signal, { refresh: true })).rejects.toMatchObject({ code: 'HTTP_ERROR' });
    expect(fetchOfficialStockUniverseMock).toHaveBeenCalledTimes(2);

    const cached = await loadOfficialStockUniverse(signal);
    expect(cached).toBe(initial);
    expect(cached.fetchedAt).toBe(initial.fetchedAt);
    expect(fetchOfficialStockUniverseMock).toHaveBeenCalledTimes(2);
  });

  it('does not let an older in-flight load overwrite a newer refresh result', async () => {
    vi.setSystemTime(new Date('2026-12-31T02:00:00.000Z'));
    const olderGate = deferred<OfficialStockUniverseSnapshot>();
    const olderSnapshot = universeSnapshot({ fetchedAt: '2026-12-31T02:00:00.000Z' });
    const newerSnapshot = universeSnapshot({ fetchedAt: '2026-12-31T03:00:00.000Z' });
    fetchOfficialStockUniverseMock
      .mockImplementationOnce(() => olderGate.promise)
      .mockResolvedValueOnce(newerSnapshot);
    const signal = new AbortController().signal;

    const normal = loadOfficialStockUniverse(signal);
    const refresh = loadOfficialStockUniverse(signal, { refresh: true });
    await expect(refresh).resolves.toBe(newerSnapshot);
    olderGate.resolve(olderSnapshot);
    await expect(normal).resolves.toBe(olderSnapshot);

    await expect(loadOfficialStockUniverse(signal)).resolves.toBe(newerSnapshot);
    expect(fetchOfficialStockUniverseMock).toHaveBeenCalledTimes(2);
  });

  it('does not cache failed loads', async () => {
    vi.setSystemTime(new Date('2026-12-31T02:00:00.000Z'));
    const snapshot = universeSnapshot();
    fetchOfficialStockUniverseMock
      .mockRejectedValueOnce(new StockUniverseError('HTTP_ERROR', 'SSE HTTP 503'))
      .mockResolvedValueOnce(snapshot);
    const signal = new AbortController().signal;

    await expect(loadOfficialStockUniverse(signal)).rejects.toMatchObject({ code: 'HTTP_ERROR' });
    await expect(loadOfficialStockUniverse(signal)).resolves.toBe(snapshot);
    expect(fetchOfficialStockUniverseMock).toHaveBeenCalledTimes(2);
  });

  it('does not cache incomplete snapshots or snapshots without a valid official snapshot date', async () => {
    vi.setSystemTime(new Date('2026-12-31T02:00:00.000Z'));
    const full = universeSnapshot();
    const truncated: OfficialStockUniverseSnapshot = {
      ...full,
      rows: full.rows.slice(0, 3),
    };
    const invalidDate = universeSnapshot({ szseSnapshotDate: null });
    const complete = universeSnapshot({ fetchedAt: '2026-12-31T04:00:00.000Z' });
    fetchOfficialStockUniverseMock
      .mockResolvedValueOnce(truncated)
      .mockResolvedValueOnce(invalidDate)
      .mockResolvedValueOnce(complete);
    const signal = new AbortController().signal;

    expect(isCompleteOfficialStockUniverseSnapshot(full)).toBe(true);
    expect(isCompleteOfficialStockUniverseSnapshot(truncated)).toBe(false);
    expect(isCompleteOfficialStockUniverseSnapshot(invalidDate)).toBe(false);

    await expect(loadOfficialStockUniverse(signal)).resolves.toBe(truncated);
    await expect(loadOfficialStockUniverse(signal)).resolves.toBe(invalidDate);
    await expect(loadOfficialStockUniverse(signal)).resolves.toBe(complete);
    expect(fetchOfficialStockUniverseMock).toHaveBeenCalledTimes(3);

    await expect(loadOfficialStockUniverse(signal)).resolves.toBe(complete);
    expect(fetchOfficialStockUniverseMock).toHaveBeenCalledTimes(3);
  });

  it('preserves row order and filtering semantics of the cached official universe', async () => {
    vi.setSystemTime(new Date('2026-12-31T02:00:00.000Z'));
    const snapshot = universeSnapshot();
    fetchOfficialStockUniverseMock.mockResolvedValue(snapshot);
    const signal = new AbortController().signal;

    const first = await loadOfficialStockUniverse(signal);
    const second = await loadOfficialStockUniverse(signal);

    expect(second.rows).toBe(first.rows);
    expect(second.rows.map((row) => row.code)).toEqual(first.rows.map((row) => row.code));
    expect(filterStockUniverse(second.rows)).toEqual(filterStockUniverse(first.rows));
  });

  it('supports an injected fetcher/clock and clear() resets the same-day cache', async () => {
    let current = new Date('2026-12-31T02:00:00.000Z');
    const fetcher = vi.fn(async () => universeSnapshot());
    const cache = createStockUniverseSnapshotCache({ fetchSnapshot: fetcher, now: () => current });
    const signal = new AbortController().signal;

    await cache.load(signal);
    await cache.load(signal);
    expect(fetcher).toHaveBeenCalledTimes(1);

    cache.clear();
    await cache.load(signal);
    expect(fetcher).toHaveBeenCalledTimes(2);

    current = new Date('2027-01-01T02:00:00.000Z');
    await cache.load(signal);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
