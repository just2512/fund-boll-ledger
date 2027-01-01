import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  runManualEtfScan,
  type ManualEtfScanDependencies,
  type ManualEtfScanProgress,
} from './manual-scan';
import { createHistoryCacheRepository, type HistoryCacheDriver } from './history-cache-storage';
import type { HistoryCacheRecord } from './history';
import type { ScanUniverseItem } from './official-scan-universe';
import { defaultFilterConfig } from './presets';
import { fetchNoAdjustTechnicalHistoryFromProvider } from '../market-data';

vi.mock('../market-data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../market-data')>();
  return { ...actual, fetchNoAdjustTechnicalHistoryFromProvider: vi.fn() };
});

const TRADING_DATE = '2026-12-14';
const BLACKLIST_MESSAGE = 'BAOSTOCK_BLACKLISTED: 10001011 黑名单用户，请与管理员联系';
const EASTMONEY_TLS_MESSAGE = '请求失败：EASTMONEY_TLS_BACKEND_UNAVAILABLE: no OpenSSL-compatible curl.exe installed';

function weekdaysEnding(endDate: string, count: number): Array<{ date: string; close: number }> {
  const cursor = new Date(`${endDate}T00:00:00.000Z`);
  const bars: Array<{ date: string; close: number }> = [];
  while (bars.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) bars.unshift({ date: cursor.toISOString().slice(0, 10), close: 3 + bars.length * 0.0001 });
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return bars;
}

function item(code: string, exchange: 'SH' | 'SZ'): ScanUniverseItem {
  return { code, name: code + 'ETF', exchange, assetClass: 'stock', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown' };
}

function coldStratum(): ScanUniverseItem[] {
  return ['510300', '510500', '510700', '510900', '511100', '511300', '511500', '511700', '511900']
    .map((code) => item(code, 'SH'));
}

function quote(target: ScanUniverseItem) {
  return {
    code: target.code,
    name: target.name,
    tradingDate: TRADING_DATE,
    quoteTime: `${TRADING_DATE} 15:00:00（北京时间）`,
    source: '东方财富' as const,
  };
}

function repositoryFixture() {
  const values = new Map<string, unknown>();
  const driver: HistoryCacheDriver = {
    get: vi.fn(async (key: string) => values.get(key)),
    put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
    scan: vi.fn(async (onEntry: (key: string, value: unknown) => void) => {
      for (const [key, value] of values.entries()) onEntry(key, value);
    }),
    getMany: vi.fn(async (keys: readonly string[]) => {
      const found = new Map<string, unknown>();
      for (const key of keys) if (values.has(key)) found.set(key, values.get(key));
      return found;
    }),
  };
  return { values, repository: createHistoryCacheRepository(driver) };
}

function dependencies(
  repository: ReturnType<typeof createHistoryCacheRepository>,
  items: ScanUniverseItem[],
  loadDailyHistory: ManualEtfScanDependencies['loadDailyHistory'],
): ManualEtfScanDependencies {
  return {
    loadUniverse: vi.fn(async () => ({ rows: items })),
    loadInput: vi.fn(async () => { throw new Error('cold sharding must not use loadInput'); }),
    loadQuote: vi.fn(async (target) => quote(target)),
    loadQuotes: vi.fn(async () => new Map(items.map((target) => [`${target.exchange}:${target.code}`, quote(target)]))),
    loadDailyHistory,
    getHistoryCacheRepository: () => repository,
    now: () => `${TRADING_DATE}T08:00:00.000Z`,
  };
}

function providerResult(provider: string, bars: Array<{ date: string; close: number }>) {
  return {
    validity: 'VALID',
    series: {
      interval: 'daily',
      asOfDate: bars[bars.length - 1]?.date ?? TRADING_DATE,
      bars: bars.map((bar) => ({ date: bar.date, close: bar.close })),
      excludedInProgressBar: false,
      source: provider,
    },
  } as never;
}

function completeBars(bars: Array<{ date: string; close: number }>) {
  return bars.map((bar) => ({
    date: bar.date,
    open: bar.close,
    high: bar.close + 0.01,
    low: bar.close - 0.01,
    close: bar.close,
    volume: 1000,
    amount: 100000,
  }));
}

function completeProviderResult(provider: string, bars: Array<{ date: string; close: number }>) {
  return {
    validity: 'VALID',
    series: {
      interval: 'daily',
      asOfDate: bars[bars.length - 1]?.date ?? TRADING_DATE,
      bars: bars.map((bar) => ({ date: bar.date, close: bar.close })),
      excludedInProgressBar: false,
      source: provider,
    },
    sourceBars: completeBars(bars),
  } as never;
}

/**
 * Process-local outages intentionally survive scans. Expire every entry between
 * tests (Date.now = Infinity also clears the process-lifetime BaoStock circuit)
 * via the normal empty-universe path without touching production code.
 */
async function clearProcessProviderOutages(): Promise<void> {
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Number.POSITIVE_INFINITY);
  try {
    const emptyDependencies: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: [] })),
      loadInput: vi.fn(async () => { throw new Error('empty-universe cleanup must not load a symbol'); }),
    };
    await expect(runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      emptyDependencies,
    )).rejects.toThrow('沪深交易所官方 ETF 池为空');
  } finally {
    nowSpy.mockRestore();
  }
}

describe('process-local provider account circuit breaker', () => {
  beforeEach(() => {
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await clearProcessProviderOutages();
  });

  it('A: stops queued BaoStock requests in the same scan after BAOSTOCK_BLACKLISTED', async () => {
    const items = coldStratum();
    const deep = weekdaysEnding(TRADING_DATE, 2400);
    const baostockCalls: string[] = [];
    const tencentCalls: string[] = [];
    const loadDailyHistory = vi.fn(async () => { throw new Error('Eastmoney cold failure'); });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (request, _quote, provider) => {
        if (provider === 'BaoStock') {
          baostockCalls.push(request.code);
          throw new Error(BLACKLIST_MESSAGE);
        }
        tencentCalls.push(request.code);
        return providerResult(provider, deep);
      },
    );
    const progress: ManualEtfScanProgress[] = [];

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      (value) => progress.push(value),
      dependencies(repositoryFixture().repository, items, loadDailyHistory),
      defaultFilterConfig(),
    );

    // Only the first concurrent batch may reach BaoStock (510500, and at most the
    // next BaoStock cohort item 511100); queued symbols are skipped by the shared
    // scan-level circuit and never attempt another login.
    expect(baostockCalls.length).toBeGreaterThanOrEqual(1);
    expect(baostockCalls.length).toBeLessThanOrEqual(2);
    expect(baostockCalls).toContain('510500');
    expect(baostockCalls.every((code) => code === '510500' || code === '511100')).toBe(true);
    expect(tencentCalls.length).toBeGreaterThan(0);
    expect(snapshot.rows).toHaveLength(items.length);
    for (const row of snapshot.rows) expect(row.historySource).toBe('腾讯行情');
    // Local circuit skips are not counted as provider network attempts.
    expect(progress.at(-1)?.providerDiagnostics?.BaoStock.attempts).toBe(baostockCalls.length);
  });

  it('B: keeps BaoStock tripped across scans after 15 minutes and 24 hours in the same process', async () => {
    let now = Date.now() + 60 * 60 * 1000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const items = ['510300', '510500', '510700'].map((code) => item(code, 'SH'));
    const deep = weekdaysEnding(TRADING_DATE, 2400);
    const baostockCalls: string[] = [];
    const tencentCalls: string[] = [];
    let blacklisted = true;
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (request, _quote, provider) => {
        if (provider === 'BaoStock') {
          baostockCalls.push(request.code);
          if (blacklisted) throw new Error(BLACKLIST_MESSAGE);
          return completeProviderResult('BaoStock', deep);
        }
        tencentCalls.push(request.code);
        return providerResult(provider, deep);
      },
    );
    const loadDailyHistory = vi.fn(async () => { throw new Error('Eastmoney cold failure'); });
    const runFreshScan = () => runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repositoryFixture().repository, items, loadDailyHistory),
      defaultFilterConfig(),
    );

    try {
      const first = await runFreshScan();
      expect(first.rows).toHaveLength(items.length);
      // 3-item cohort: only the BaoStock-assigned 510500 touches BaoStock.
      expect(baostockCalls).toEqual(['510500']);
      expect(tencentCalls.length).toBeGreaterThan(0);

      now += 15 * 60 * 1000 + 1;
      // The provider would accept requests again, but the process circuit holds.
      blacklisted = false;
      const tencentBeforeSecond = tencentCalls.length;
      const second = await runFreshScan();
      expect(second.rows).toHaveLength(items.length);
      expect(baostockCalls).toEqual(['510500']);
      expect(tencentCalls.length).toBeGreaterThan(tencentBeforeSecond);

      now += 24 * 60 * 60 * 1000;
      const tencentBeforeThird = tencentCalls.length;
      const third = await runFreshScan();
      expect(third.rows).toHaveLength(items.length);
      expect(baostockCalls).toEqual(['510500']);
      expect(tencentCalls.length).toBeGreaterThan(tencentBeforeThird);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('C: keeps Eastmoney and Tencent carrying their normal history duties after BaoStock is tripped', async () => {
    let now = Date.now() + 60 * 60 * 1000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const items = coldStratum();
    const deep = weekdaysEnding(TRADING_DATE, 2400);
    const deepComplete = completeBars(deep);
    const baostockCalls: string[] = [];
    const tencentCalls: string[] = [];
    let eastmoneySucceedsOn: string[] = [];
    const loadDailyHistory = vi.fn(async (target: ScanUniverseItem) => {
      if (eastmoneySucceedsOn.includes(target.code)) return deepComplete;
      throw new Error('Eastmoney cold failure');
    });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (request, _quote, provider) => {
        if (provider === 'BaoStock') {
          baostockCalls.push(request.code);
          throw new Error(BLACKLIST_MESSAGE);
        }
        tencentCalls.push(request.code);
        return providerResult(provider, deep);
      },
    );
    try {
      await runManualEtfScan(
        new AbortController().signal,
        () => undefined,
        dependencies(repositoryFixture().repository, items, loadDailyHistory),
        defaultFilterConfig(),
      );
      expect(baostockCalls.length).toBeGreaterThanOrEqual(1);
      const baostockAfterTrip = [...baostockCalls];

      now += 60 * 60 * 1000;
      // Eastmoney-assigned codes (every third code in key order) now return a sufficient series.
      eastmoneySucceedsOn = ['510300', '510900', '511500'];
      const tencentBefore = tencentCalls.length;
      const snapshot = await runManualEtfScan(
        new AbortController().signal,
        () => undefined,
        dependencies(repositoryFixture().repository, items, loadDailyHistory),
        defaultFilterConfig(),
      );

      expect(baostockCalls).toEqual(baostockAfterTrip);
      expect(tencentCalls.length).toBeGreaterThan(tencentBefore);
      expect(snapshot.rows).toHaveLength(items.length);
      const eastmoneyRows = snapshot.rows.filter((row) => row.historySource === '东方财富');
      const tencentRows = snapshot.rows.filter((row) => row.historySource === '腾讯行情');
      expect(eastmoneyRows.map((row) => row.code).sort()).toEqual(['510300', '510900', '511500']);
      expect(eastmoneyRows.every((row) => row.periods.daily.status === 'ready')).toBe(true);
      expect(tencentRows.length).toBeGreaterThan(0);
      for (const row of snapshot.rows) {
        expect(['东方财富', '腾讯行情']).toContain(row.historySource);
      }
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('D: keeps ordinary BaoStock failures, timeouts and per-ETF data errors retryable on the next scan', async () => {
    const deep = weekdaysEnding(TRADING_DATE, 2400);
    const items = ['510300', '510500', '510700'].map((code) => item(code, 'SH'));
    const loadDailyHistory = vi.fn(async () => { throw new Error('Eastmoney cold failure'); });
    const failureModes = [
      { kind: 'throw' as const, message: 'BaoStock 历史接口 HTTP 503' },
      { kind: 'throw' as const, message: 'BaoStock 全量历史请求超时' },
      { kind: 'invalid' as const, message: 'BaoStock 未返回可用的 ETF 日线历史' },
    ];
    for (const failure of failureModes) {
      const baostockCalls: string[] = [];
      vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
        async (request, _quote, provider) => {
          if (provider === 'BaoStock') {
            baostockCalls.push(request.code);
            if (failure.kind === 'throw') throw new Error(failure.message);
            return { validity: 'INVALID', reason: failure.message } as never;
          }
          return providerResult(provider, deep);
        },
      );
      const runFreshScan = () => runManualEtfScan(
        new AbortController().signal,
        () => undefined,
        dependencies(repositoryFixture().repository, items, loadDailyHistory),
        defaultFilterConfig(),
      );
      await runFreshScan();
      const firstScanCalls = baostockCalls.length;
      expect(firstScanCalls).toBeGreaterThan(0);
      await runFreshScan();
      expect(baostockCalls.length).toBeGreaterThan(firstScanCalls);
    }
  });

  it('E: does not treat a cancelled BaoStock request as an account blacklist', async () => {
    const controller = new AbortController();
    const items = ['510300', '510500', '510700'].map((code) => item(code, 'SH'));
    const deep = weekdaysEnding(TRADING_DATE, 2400);
    const cancelledCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (request, _quote, provider) => {
        if (provider === 'BaoStock') {
          cancelledCalls.push(request.code);
          controller.abort();
          throw new Error('行情请求已取消');
        }
        return providerResult(provider, deep);
      },
    );
    const loadDailyHistory = vi.fn(async () => { throw new Error('Eastmoney cold failure'); });

    await expect(runManualEtfScan(
      controller.signal,
      () => undefined,
      dependencies(repositoryFixture().repository, items, loadDailyHistory),
      defaultFilterConfig(),
    )).rejects.toThrow('ETF 扫描已取消');
    expect(cancelledCalls.length).toBeGreaterThanOrEqual(1);

    const retryBaostockCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (request, _quote, provider) => {
        if (provider === 'BaoStock') {
          retryBaostockCalls.push(request.code);
          return completeProviderResult('BaoStock', deep);
        }
        return providerResult(provider, deep);
      },
    );
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repositoryFixture().repository, items, loadDailyHistory),
      defaultFilterConfig(),
    );
    expect(retryBaostockCalls.length).toBeGreaterThan(0);
    expect(snapshot.rows.some((row) => row.historySource === 'BaoStock')).toBe(true);
  });

  it('F: keeps the Eastmoney TLS backend outage tripped for the rest of the process while fallback providers fill', async () => {
    let now = Date.now() + 60 * 60 * 1000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const items = [item('510300', 'SH')];
    const deep = weekdaysEnding(TRADING_DATE, 2400);
    const eastmoneyCalls: string[] = [];
    const fallbackCalls: string[] = [];
    const loadDailyHistory = vi.fn(async (target: ScanUniverseItem) => {
      eastmoneyCalls.push(target.code);
      throw new Error(EASTMONEY_TLS_MESSAGE);
    });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        fallbackCalls.push(provider);
        return completeProviderResult(provider, deep);
      },
    );
    const run = () => runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repositoryFixture().repository, items, loadDailyHistory),
      defaultFilterConfig(),
    );
    try {
      const first = await run();
      expect(eastmoneyCalls).toHaveLength(1);
      expect(fallbackCalls.length).toBeGreaterThan(0);
      expect(first.rows[0]?.periods.daily.status).toBe('ready');
      expect(first.rows[0]?.historySource).not.toBe('东方财富');

      now += 15 * 60 * 1000 + 1;
      const fallbackBeforeSecond = fallbackCalls.length;
      const second = await run();
      expect(eastmoneyCalls).toHaveLength(1);
      expect(fallbackCalls.length).toBeGreaterThan(fallbackBeforeSecond);
      expect(second.rows[0]?.periods.daily.status).toBe('ready');

      now += 24 * 60 * 60 * 1000;
      const third = await run();
      expect(eastmoneyCalls).toHaveLength(1);
      expect(third.rows).toHaveLength(items.length);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('F2: keeps ordinary Eastmoney transport failures retryable on the next scan', async () => {
    const deep = weekdaysEnding(TRADING_DATE, 2400);
    const items = [item('510300', 'SH')];
    const failureModes = [
      'Eastmoney 历史接口 HTTP 503',
      'curl: (52) Empty reply from server',
      'Eastmoney 历史请求超时',
    ];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => completeProviderResult(provider, deep),
    );
    for (const message of failureModes) {
      const eastmoneyCalls: string[] = [];
      const loadDailyHistory = vi.fn(async (target: ScanUniverseItem) => {
        eastmoneyCalls.push(target.code);
        throw new Error(message);
      });
      const run = () => runManualEtfScan(
        new AbortController().signal,
        () => undefined,
        dependencies(repositoryFixture().repository, items, loadDailyHistory),
        defaultFilterConfig(),
      );
      const first = await run();
      expect(eastmoneyCalls).toHaveLength(1);
      expect(first.rows[0]?.periods.daily.status).toBe('ready');
      expect(first.rows[0]?.historySource).not.toBe('东方财富');
      const second = await run();
      expect(eastmoneyCalls).toHaveLength(2);
      expect(second.rows[0]?.periods.daily.status).toBe('ready');
    }
  });

  it('G2: re-probes the Eastmoney TLS backend after a fresh module load (restart)', async () => {
    let now = Date.now() + 60 * 60 * 1000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const deep = weekdaysEnding(TRADING_DATE, 2400);
    const items = [item('510300', 'SH')];
    const eastmoneyCalls: string[] = [];
    const loadDailyHistory = vi.fn(async (target: ScanUniverseItem) => {
      eastmoneyCalls.push(target.code);
      throw new Error(EASTMONEY_TLS_MESSAGE);
    });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => completeProviderResult(provider, deep),
    );

    try {
      const first = await runManualEtfScan(
        new AbortController().signal,
        () => undefined,
        dependencies(repositoryFixture().repository, items, loadDailyHistory),
        defaultFilterConfig(),
      );
      expect(eastmoneyCalls).toHaveLength(1);
      expect(first.rows[0]?.periods.daily.status).toBe('ready');
      expect(first.rows[0]?.historySource).not.toBe('东方财富');

      // Same process: the TLS backend outage stays tripped past 15 minutes.
      now += 15 * 60 * 1000 + 1;
      const second = await runManualEtfScan(
        new AbortController().signal,
        () => undefined,
        dependencies(repositoryFixture().repository, items, loadDailyHistory),
        defaultFilterConfig(),
      );
      expect(eastmoneyCalls).toHaveLength(1);
      expect(second.rows[0]?.periods.daily.status).toBe('ready');

      // Application restart: a fresh module instance probes the backend again.
      vi.resetModules();
      vi.doMock('../market-data', async (importOriginal) => {
        const actual = await importOriginal<typeof import('../market-data')>();
        return {
          ...actual,
          fetchNoAdjustTechnicalHistoryFromProvider: vi.fn(
            async (_request: unknown, _quote: unknown, provider: string) => completeProviderResult(provider, deep),
          ),
        };
      });
      const fresh = await import('./manual-scan');
      const freshSnapshot = await fresh.runManualEtfScan(
        new AbortController().signal,
        () => undefined,
        dependencies(repositoryFixture().repository, items, loadDailyHistory),
        defaultFilterConfig(),
      );
      expect(eastmoneyCalls).toHaveLength(2);
      expect(freshSnapshot.rows[0]?.periods.daily.status).toBe('ready');
    } finally {
      vi.doUnmock('../market-data');
      vi.resetModules();
      nowSpy.mockRestore();
    }
  });

  it('G: keeps the blacklist circuit in process memory only and clears it on a fresh module load (restart)', async () => {
    let now = Date.now() + 60 * 60 * 1000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const deep = weekdaysEnding(TRADING_DATE, 2400);
    const items = ['510300', '510500', '510700'].map((code) => item(code, 'SH'));
    const { values, repository } = repositoryFixture();
    const baostockCalls: string[] = [];
    const loadDailyHistory = vi.fn(async () => { throw new Error('Eastmoney cold failure'); });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (request, _quote, provider) => {
        if (provider === 'BaoStock') {
          baostockCalls.push(request.code);
          throw new Error(BLACKLIST_MESSAGE);
        }
        return providerResult(provider, deep);
      },
    );

    await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, items, loadDailyHistory),
      defaultFilterConfig(),
    );
    expect(baostockCalls).toEqual(['510500']);

    // Runtime-only state: the cache store holds normal history records only and
    // no outage marker is persisted anywhere.
    const stored = [...values.values()] as Array<Record<string, unknown>>;
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.every((record) => Array.isArray(record.bars) && typeof record.provider === 'string')).toBe(true);

    // Simulate an application restart: a fresh module instance starts with an empty map.
    vi.resetModules();
    const freshBaostockCalls: string[] = [];
    let freshBlacklisted = true;
    vi.doMock('../market-data', async (importOriginal) => {
      const actual = await importOriginal<typeof import('../market-data')>();
      return {
        ...actual,
        fetchNoAdjustTechnicalHistoryFromProvider: vi.fn(
          async (request: { code: string }, _quote: unknown, provider: string) => {
            if (provider === 'BaoStock') {
              freshBaostockCalls.push(request.code);
              if (freshBlacklisted) throw new Error(BLACKLIST_MESSAGE);
              return completeProviderResult('BaoStock', deep);
            }
            return completeProviderResult(provider, deep);
          },
        ),
      };
    });
    try {
      const fresh = await import('./manual-scan');
      const freshScan = () => fresh.runManualEtfScan(
        new AbortController().signal,
        () => undefined,
        dependencies(repositoryFixture().repository, items, loadDailyHistory),
        defaultFilterConfig(),
      );
      // The restarted process probes BaoStock again because its in-memory map is empty.
      const freshSnapshot = await freshScan();
      expect(freshBaostockCalls).toEqual(['510500']);
      expect(freshSnapshot.rows).toHaveLength(items.length);

      // The fresh process then keeps its own lifetime circuit past 15 minutes.
      freshBlacklisted = false;
      now += 15 * 60 * 1000 + 1;
      const freshSecond = await freshScan();
      expect(freshSecond.rows).toHaveLength(items.length);
      expect(freshBaostockCalls).toEqual(['510500']);
    } finally {
      vi.doUnmock('../market-data');
      vi.resetModules();
      nowSpy.mockRestore();
    }
  });
});
