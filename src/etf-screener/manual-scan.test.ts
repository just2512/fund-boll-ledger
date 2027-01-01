import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHistoryCacheRecord, historyIncrementalStartDate } from './history';
import { hasRequiredEtfProductionStrategyHistory } from './etf-production-strategies';
import {
  isHistoryCacheFreshForQuote,
  resolveItemScanQuote,
  runManualEtfScan,
  type ManualEtfScanDependencies,
  type ManualEtfScanPerformance,
  type ManualEtfScanProgress,
  type QuoteResolutionScope,
} from './manual-scan';
import * as scanEngine from './scan-engine';
import type { EastmoneyEtfDailyHistoryRequest, EastmoneyEtfScanQuote } from './eastmoney-scan-source';
import {
  createHistoryCacheRepository,
  historyCacheIdentityKey,
  type HistoryCacheDriver,
} from './history-cache-storage';
import type { HistoryCacheRecord } from './history';
import type { ScanUniverseItem } from './official-scan-universe';
import type { ScanInputRow } from './scan-engine';
import { emptyFilterConfig } from './presets';
import { RPS_STRATEGY_ID } from './types';
import {
  fetchLatestFallbackQuote,
  fetchNoAdjustTechnicalHistoryFromProvider,
  hasSufficientTechnicalHistory,
  type MarketQuote,
} from '../market-data';

vi.mock('../market-data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../market-data')>();
  return {
    ...actual,
    fetchNoAdjustTechnicalHistoryFromProvider: vi.fn(),
    fetchLatestFallbackQuote: vi.fn(async () => {
      throw new Error('fetchLatestFallbackQuote test stub is not configured');
    }),
  };
});

const universeRows: ScanUniverseItem[] = [
  { code: '510300', name: '沪深300ETF', exchange: 'SH', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown' },
  { code: '159915', name: '创业板ETF', exchange: 'SZ', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown' },
];

function completeBar(date: string, close: number) {
  return {
    date,
    open: close,
    high: close + 0.01,
    low: close - 0.01,
    close,
    volume: 1000,
    amount: 100_000,
  };
}

function input(item: ScanUniverseItem): ScanInputRow {
  const daily = Array.from({ length: 220 }, (_, index) => {
    const date = new Date(Date.UTC(2025, 0, 1 + index));
    return completeBar(date.toISOString().slice(0, 10), 3 + index * 0.002);
  }).filter((bar) => {
    const day = new Date(`${bar.date}T00:00:00.000Z`).getUTCDay();
    return day !== 0 && day !== 6;
  });
  const tradingDate = daily[daily.length - 1].date;
  return {
    code: item.code,
    name: item.name,
    exchange: item.exchange,
    assetClass: 'unknown',
    marketScope: 'unknown',
    instrumentStatus: 'unknown',
    daily,
    historySource: '东方财富',
    quoteSource: '东方财富',
    quoteTime: `${tradingDate} 15:00:00（北京时间）`,
    tradingDate,
  };
}

function dependencies(loadInput: ManualEtfScanDependencies['loadInput']): ManualEtfScanDependencies {
  return {
    loadUniverse: vi.fn(async () => ({ rows: universeRows })),
    loadInput,
  };
}

describe('manual ETF scan orchestration', () => {
  it('rejects an empty official exchange universe with source-accurate diagnostics', async () => {
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: [] })),
      loadInput: vi.fn(async () => { throw new Error('must not load a symbol'); }),
    };
    await expect(runManualEtfScan(new AbortController().signal, () => undefined, deps))
      .rejects.toThrow('沪深交易所官方 ETF 池为空，拒绝生成空扫描结果');
    expect(deps.loadInput).not.toHaveBeenCalled();
  });

  it('builds one confirmed snapshot from same-source ETF rows and reports progress', async () => {
    const onProgress = vi.fn();
    const deps = dependencies(async (item) => input(item));
    const snapshot = await runManualEtfScan(new AbortController().signal, onProgress, deps);

    expect(snapshot.mode).toBe('confirmed');
    expect(snapshot.adjustment).toBe('none');
    expect(snapshot.rows.map((row) => row.code)).toEqual(['510300', '159915']);
    expect(snapshot.rows.every((row) => row.periods.daily.status === 'ready')).toBe(true);
    expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({ completed: 2, total: 2, failed: 0, cacheHits: 0, cacheMisses: 0, cacheErrors: 0 }));
  });

  it('keeps a failed ETF visible as an unavailable row with its error reason', async () => {
    const onProgress = vi.fn();
    const deps = dependencies(async (item) => {
      if (item.code === '159915') throw new Error('HTTP 503');
      return input(item);
    });
    const snapshot = await runManualEtfScan(new AbortController().signal, onProgress, deps);

    expect(snapshot.rows).toHaveLength(2);
    expect(snapshot.rows[1].periods.daily.status).toBe('unavailable');
    expect(snapshot.rows[1].issues).toEqual(['HTTP 503']);
    expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({ completed: 2, total: 2, failed: 1, cacheHits: 0, cacheMisses: 0, cacheErrors: 0 }));
  });

  it('does not turn an all-failed pool into an empty successful scan', async () => {
    const deps = dependencies(async (item) => { throw new Error(`${item.code} unavailable`); });
    await expect(runManualEtfScan(new AbortController().signal, () => undefined, deps))
      .rejects.toThrow('ETF 行情全部不可用');
  });

  it('reuses validated history and requests only an overlapping incremental page on the next run', async () => {
    const values = new Map<string, unknown>();
    const driver: HistoryCacheDriver = {
      get: vi.fn(async (key: string) => values.get(key)),
      put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
    };
    const repository = createHistoryCacheRepository(driver);
    const item = universeRows[0];
    const firstBars = [
      { date: '2026-12-02', close: 4.1 },
      { date: '2026-12-03', close: 4.15 },
      { date: '2026-12-04', close: 4.2 },
    ];
    const quote = vi.fn(async (_item: ScanUniverseItem, _signal: AbortSignal) => ({
      code: item.code, name: item.name, tradingDate: '2026-12-04', quoteTime: '2026-12-04 15:00:00（北京时间）',
    }));
    const daily = vi.fn(async (_item: ScanUniverseItem, _signal: AbortSignal, request?: EastmoneyEtfDailyHistoryRequest) =>
      typeof request === 'string' ? [
        { date: '2026-12-04', close: 4.2 },
        { date: '2026-12-07', close: 4.3 },
      ] : firstBars,
    );
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: [item] })),
      loadInput: vi.fn(async () => input(item)),
      loadQuote: quote,
      loadDailyHistory: daily,
      getHistoryCacheRepository: () => repository,
      now: () => now,
    };
    let now = '2026-12-04T10:00:00.000Z';

    const firstProgress = vi.fn();
    await runManualEtfScan(new AbortController().signal, firstProgress, deps);
    expect(daily).toHaveBeenLastCalledWith(
      item, expect.any(AbortSignal), expect.objectContaining({ onCheckpoint: expect.any(Function) }),
    );
    expect(firstProgress).toHaveBeenLastCalledWith(expect.objectContaining({
      completed: 1, total: 1, failed: 0, cacheHits: 0, cacheMisses: 3, cacheErrors: 0,
    }));

    quote.mockResolvedValue({
      code: item.code, name: item.name, tradingDate: '2026-12-07', quoteTime: '2026-12-07 15:00:00（北京时间）',
    });
    now = '2026-12-07T10:00:00.000Z';
    const secondProgress = vi.fn();
    const second = await runManualEtfScan(new AbortController().signal, secondProgress, deps);
    expect(daily).toHaveBeenLastCalledWith(item, expect.any(AbortSignal), '2026-12-03');
    expect(second.rows[0].periods.daily.close).toBe(4.3);
    expect(secondProgress).toHaveBeenLastCalledWith(expect.objectContaining({
      completed: 1, total: 1, failed: 0, cacheHits: expect.any(Number), cacheErrors: 0,
    }));
    expect(secondProgress.mock.lastCall?.[0].cacheHits).toBeGreaterThanOrEqual(1);
    expect(driver.put).toHaveBeenCalledTimes(2);
  });

  it('uses a same-trading-day pre-close cache without requesting per-symbol quotes or history', async () => {
    const values = new Map<string, unknown>();
    const driver: HistoryCacheDriver = {
      get: vi.fn(async (key: string) => values.get(key)),
      put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
    };
    const repository = createHistoryCacheRepository(driver);
    const item = universeRows[0];
    const base = input(item);
    const tradingDate = base.daily[base.daily.length - 1].date;
    const fetchedAt = `${tradingDate}T04:00:00.000Z`; // 12:00 Shanghai
    await repository.save(createHistoryCacheRecord({
      identity: {
        assetType: 'etf', code: item.code, exchange: item.exchange,
        provider: 'eastmoney', adjustment: 'none', timeframe: '1d',
        schemaVersion: 1, parserVersion: 'eastmoney-kline-v2',
      },
      fetchedAt,
      bars: base.daily,
    }));

    const loadQuote = vi.fn(async () => {
      throw new Error('single-symbol quote must not run when the batch is present');
    });
    const loadDailyHistory = vi.fn(async () => {
      throw new Error('same-day fresh cache must not request history');
    });
    const quote = {
      code: item.code,
      name: item.name,
      tradingDate,
      quoteTime: `${tradingDate} 14:59:00（北京时间）`,
      source: '腾讯行情' as const,
    };
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: [item] })),
      loadInput: vi.fn(async () => input(item)),
      loadQuote,
      loadQuotes: vi.fn(async () => new Map([[ `SH:${item.code}`, quote ]])),
      loadDailyHistory,
      getHistoryCacheRepository: () => repository,
    };
    const progress = vi.fn();
    const snapshot = await runManualEtfScan(new AbortController().signal, progress, deps, emptyFilterConfig());

    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].quoteSource).toBe('腾讯行情');
    expect(loadQuote).not.toHaveBeenCalled();
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(deps.loadQuotes).toHaveBeenCalledTimes(1);
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({
      completed: 1, total: 1, failed: 0, cacheHits: 1, cacheMisses: 0, cacheErrors: 0,
    }));
  });

  it('forces one after-close history refresh until the cache contains the same-day confirmed bar', async () => {
    const values = new Map<string, unknown>();
    const driver: HistoryCacheDriver = {
      get: vi.fn(async (key: string) => values.get(key)),
      put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
    };
    const repository = createHistoryCacheRepository(driver);
    const item = universeRows[0];
    const base = input(item);
    const oldBars = base.daily;
    const oldLast = oldBars[oldBars.length - 1];
    const tradingDate = new Date(`${oldLast.date}T00:00:00.000Z`);
    tradingDate.setUTCDate(tradingDate.getUTCDate() + 1);
    const currentDate = tradingDate.toISOString().slice(0, 10);
    await repository.save(createHistoryCacheRecord({
      identity: {
        assetType: 'etf', code: item.code, exchange: item.exchange,
        provider: 'eastmoney', adjustment: 'none', timeframe: '1d',
        schemaVersion: 1, parserVersion: 'eastmoney-kline-v2',
      },
      fetchedAt: `${currentDate}T02:00:00.000Z`, // 10:00 Shanghai, before close
      bars: oldBars,
    }));

    const quote = {
      code: item.code,
      name: item.name,
      tradingDate: currentDate,
      quoteTime: `${currentDate} 15:00:00（北京时间）`,
    };
    const loadDailyHistory = vi.fn(async (_item: ScanUniverseItem, _signal: AbortSignal, request?: EastmoneyEtfDailyHistoryRequest) => {
      expect(request).toBe(historyIncrementalStartDate(oldLast.date));
      return [oldLast, { date: currentDate, close: oldLast.close + 0.1 }];
    });
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: [item] })),
      loadInput: vi.fn(async () => input(item)),
      loadQuote: vi.fn(async () => { throw new Error('batch quote should be used'); }),
      loadQuotes: vi.fn(async () => new Map([[ `SH:${item.code}`, quote ]])),
      loadDailyHistory,
      getHistoryCacheRepository: () => repository,
      now: () => `${currentDate}T08:00:00.000Z`, // 16:00 Shanghai, after close
    };

    const snapshot = await runManualEtfScan(new AbortController().signal, () => undefined, deps, emptyFilterConfig());
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(snapshot.rows[0].periods.daily.lastBarDate).toBe(currentDate);
  });

  it('falls back to the full live scan when the independent cache cannot be opened', async () => {
    const loadInput = vi.fn(async (item: ScanUniverseItem) => input(item));
    const onProgress = vi.fn();
    const deps: ManualEtfScanDependencies = {
      ...dependencies(loadInput),
      getHistoryCacheRepository: () => { throw new Error('IndexedDB unavailable'); },
    };
    await runManualEtfScan(new AbortController().signal, onProgress, deps);
    expect(loadInput).toHaveBeenCalledTimes(2);
    expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({
      completed: 2, total: 2, failed: 0, cacheHits: 0, cacheMisses: 0, cacheErrors: 1,
    }));
  });

  it('does not start the live fallback when cache loading fails after cancellation', async () => {
    const controller = new AbortController();
    const item = universeRows[0];
    const driver: HistoryCacheDriver = {
      get: vi.fn(async () => {
        controller.abort();
        throw new Error('cache read failed');
      }),
      put: vi.fn(async () => undefined),
    };
    const repository = createHistoryCacheRepository(driver);
    const loadInput = vi.fn(async () => input(item));
    const loadQuote = vi.fn(async () => {
      throw new Error('取消后不应继续请求报价');
    });
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: [item] })),
      loadInput,
      loadQuote,
      loadDailyHistory: vi.fn(async () => []),
      getHistoryCacheRepository: () => repository,
    };

    await expect(runManualEtfScan(controller.signal, () => undefined, deps))
      .rejects.toThrow('ETF 扫描已取消');
    expect(driver.get).toHaveBeenCalledTimes(1);
    expect(loadInput).not.toHaveBeenCalled();
    expect(loadQuote).not.toHaveBeenCalled();
  });

  it('does not publish a partial snapshot after cancellation', async () => {
    const controller = new AbortController();
    const deps = dependencies(async (item) => {
      if (item.code === '510300') {
        controller.abort();
        return input(item);
      }
      return input(item);
    });
    await expect(runManualEtfScan(controller.signal, () => undefined, deps))
      .rejects.toThrow('ETF 扫描已取消');
  });
  it('reuses successfully cached ETF history after cancellation on the next manual refresh', async () => {
    const values = new Map<string, unknown>();
    const driver: HistoryCacheDriver = {
      get: vi.fn(async (key: string) => values.get(key)),
      put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
    };
    const repository = createHistoryCacheRepository(driver);
    const item = universeRows[0];
    const firstBars = [
      { date: '2026-12-02', close: 4.1 },
      { date: '2026-12-03', close: 4.15 },
      { date: '2026-12-04', close: 4.2 },
    ];
    const quote = vi.fn(async () => ({
      code: item.code, name: item.name, tradingDate: '2026-12-04', quoteTime: '2026-12-04 15:00:00（北京时间）',
    }));
    const daily = vi.fn(async (_item: ScanUniverseItem, _signal: AbortSignal, request?: EastmoneyEtfDailyHistoryRequest) =>
      typeof request === 'string' ? [
        { date: '2026-12-04', close: 4.2 },
        { date: '2026-12-07', close: 4.3 },
      ] : firstBars,
    );
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: [item] })),
      loadInput: vi.fn(async () => input(item)),
      loadQuote: quote,
      loadDailyHistory: daily,
      getHistoryCacheRepository: () => repository,
      now: () => now,
    };
    let now = '2026-12-04T10:00:00.000Z';
    const controller = new AbortController();

    await expect(runManualEtfScan(controller.signal, (progress) => {
      if (progress.completed === 1) controller.abort();
    }, deps)).rejects.toThrow('ETF 扫描已取消');
    expect(driver.put).toHaveBeenCalledTimes(1);

    quote.mockResolvedValue({
      code: item.code, name: item.name, tradingDate: '2026-12-07', quoteTime: '2026-12-07 15:00:00（北京时间）',
    });
    now = '2026-12-07T10:00:00.000Z';
    const resumed = await runManualEtfScan(new AbortController().signal, () => undefined, deps);

    expect(daily).toHaveBeenLastCalledWith(item, expect.any(AbortSignal), '2026-12-03');
    expect(resumed.rows[0].periods.daily.close).toBe(4.3);
    expect(driver.put).toHaveBeenCalledTimes(2);
  });

  it('persists each verified history page and resumes from its saved older-page cursor after cancellation', async () => {
    const values = new Map<string, unknown>();
    const driver: HistoryCacheDriver = {
      get: vi.fn(async (key: string) => values.get(key)),
      put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
    };
    const repository = createHistoryCacheRepository(driver);
    const item = universeRows[0];
    const firstPage = [
      { date: '2026-12-02', close: 4.1 },
      { date: '2026-12-03', close: 4.15 },
      { date: '2026-12-04', close: 4.2 },
    ];
    const completeBars = [
      { date: '2026-11-30', close: 4.0 },
      ...firstPage,
      { date: '2026-12-07', close: 4.3 },
    ];
    const quote = vi.fn(async () => ({
      code: item.code, name: item.name, tradingDate: '2026-12-07', quoteTime: '2026-12-07 15:00:00（北京时间）',
    }));
    const controller = new AbortController();
    const daily = vi.fn(async (_item: ScanUniverseItem, _signal: AbortSignal, request?: EastmoneyEtfDailyHistoryRequest) => {
      if (typeof request === 'object' && request.resume) {
        expect(request.resume.bars).toEqual(firstPage);
        expect(request.resume.nextPageEnd).toBe('20261201');
        await request.onCheckpoint?.({ bars: completeBars, historyComplete: true });
        return completeBars;
      }
      if (typeof request === 'object') {
        await request.onCheckpoint?.({ bars: firstPage, historyComplete: false, nextPageEnd: '20261201' });
      }
      controller.abort();
      throw new Error('ETF 扫描已取消');
    });
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: [item] })),
      loadInput: vi.fn(async () => input(item)),
      loadQuote: quote,
      loadDailyHistory: daily,
      getHistoryCacheRepository: () => repository,
      now: () => '2026-12-07T10:00:00.000Z',
    };

    await expect(runManualEtfScan(controller.signal, () => undefined, deps))
      .rejects.toThrow('ETF 扫描已取消');
    const stored = [...values.values()][0] as HistoryCacheRecord;
    expect(stored.historyComplete).toBe(false);
    expect(stored.nextPageEnd).toBe('20261201');
    expect(stored.bars).toEqual(firstPage);

    const resumed = await runManualEtfScan(new AbortController().signal, () => undefined, deps);
    expect(daily).toHaveBeenCalledTimes(2);
    expect(daily.mock.calls[1][2]).toMatchObject({
      resume: { bars: firstPage, nextPageEnd: '20261201' },
    });
    expect(resumed.rows[0].periods.daily.close).toBe(4.3);
    expect(([...values.values()][0] as HistoryCacheRecord).historyComplete).toBe(true);
  });


  it('passes only enabled period minBars into the current manual scan', async () => {
    const loadInput = vi.fn(async (item: ScanUniverseItem) => input(item));
    const deps = dependencies(loadInput);
    const config = emptyFilterConfig();
    config.monthly.enabled = true;
    config.monthly.minBars = 100;
    config.weekly.enabled = false;
    config.daily.enabled = false;

    await runManualEtfScan(new AbortController().signal, () => undefined, deps, config);

    expect(loadInput).toHaveBeenCalledWith(
      universeRows[0],
      expect.any(AbortSignal),
      { minimumMonthlyBars: 100 },
    );
  });

  it('adds the RPS 121-bar daily requirement only when selected and merges it with custom MACD minBars', async () => {
    const loadInput = vi.fn(async (item: ScanUniverseItem) => input(item));
    const deps = dependencies(loadInput);

    const rpsConfig = emptyFilterConfig();
    rpsConfig.strategies = [RPS_STRATEGY_ID];
    rpsConfig.daily = { enabled: true, minBars: 80, combine: 'and', rules: [] };
    await runManualEtfScan(new AbortController().signal, () => undefined, deps, rpsConfig);
    expect(loadInput).toHaveBeenCalledWith(
      universeRows[0],
      expect.any(AbortSignal),
      { minimumDailyBars: 121 },
    );

    loadInput.mockClear();
    const higherConfig = emptyFilterConfig();
    higherConfig.strategies = [RPS_STRATEGY_ID];
    higherConfig.daily = { enabled: true, minBars: 160, combine: 'and', rules: [] };
    await runManualEtfScan(new AbortController().signal, () => undefined, deps, higherConfig);
    expect(loadInput).toHaveBeenCalledWith(
      universeRows[0],
      expect.any(AbortSignal),
      { minimumDailyBars: 160 },
    );

    loadInput.mockClear();
    const nonRpsConfig = emptyFilterConfig();
    nonRpsConfig.daily = { enabled: true, minBars: 80, combine: 'and', rules: [] };
    await runManualEtfScan(new AbortController().signal, () => undefined, deps, nonRpsConfig);
    expect(loadInput).toHaveBeenCalledWith(
      universeRows[0],
      expect.any(AbortSignal),
      { minimumDailyBars: 80 },
    );
  });

  it('reuses previous-session complete caches before close when every source is insufficient', async () => {
    const values = new Map<string, unknown>();
    const driver: HistoryCacheDriver = {
      get: vi.fn(async (key: string) => values.get(key)),
      put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
    };
    const repository = createHistoryCacheRepository(driver);
    const item = universeRows[0];
    const base = input(item);
    const tradingDate = '2026-12-14';
    const lastBarDate = '2026-12-11';
    let cursor = new Date(lastBarDate + 'T00:00:00.000Z');
    const bars = [...base.daily].reverse().map((bar) => {
      while (cursor.getUTCDay() === 0 || cursor.getUTCDay() === 6) {
        cursor.setUTCDate(cursor.getUTCDate() - 1);
      }
      const result = { date: cursor.toISOString().slice(0, 10), close: bar.close };
      cursor.setUTCDate(cursor.getUTCDate() - 1);
      return result;
    }).reverse();
    const fetchedAt = `${lastBarDate}T08:00:00.000Z`; // Friday 16:00 Shanghai; Monday pre-close may reuse it.
    const cacheIdentities = [
      { provider: 'eastmoney', parserVersion: 'eastmoney-kline-v2' },
      { provider: 'BaoStock', parserVersion: 'baostock-rust-v2' },
      { provider: '腾讯行情', parserVersion: 'tencent-kline-v2' },
    ] as const;
    for (const cache of cacheIdentities) {
      await repository.save(createHistoryCacheRecord({
        identity: {
          assetType: 'etf',
          code: item.code,
          exchange: item.exchange,
          provider: cache.provider,
          adjustment: 'none',
          timeframe: '1d',
          schemaVersion: 1,
          parserVersion: cache.parserVersion,
        },
        fetchedAt,
        bars,
      }));
    }

    const quote = {
      code: item.code,
      name: item.name,
      tradingDate,
      quoteTime: `${tradingDate} 10:05:00（北京时间）`,
    };
    // Prove that the previous confirmed session remains eligible before today's close.
    for (const cache of cacheIdentities) {
      const validation = await repository.load({
        assetType: 'etf',
        code: item.code,
        exchange: item.exchange,
        provider: cache.provider,
        adjustment: 'none',
        timeframe: '1d',
        schemaVersion: 1,
        parserVersion: cache.parserVersion,
      });
      expect(validation.valid, 'cache identity ' + cache.provider).toBe(true);
      if (validation.valid) {
        expect(validation.record.historyComplete).toBe(true);
        expect(validation.record.lastBarDate).toBe(lastBarDate);
        expect(isHistoryCacheFreshForQuote(validation.record, {
          tradingDate,
          quotedAt: quote.quoteTime,
        })).toBe(true);
        const fetchedParts = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Shanghai',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hourCycle: 'h23',
        }).formatToParts(new Date(validation.record.fetchedAt));
        expect(fetchedParts.find((part) => part.type === 'hour')?.value).toBe('16');
        expect(validation.record.fetchedAt.slice(0, 10)).toBe(lastBarDate);
        expect(isHistoryCacheFreshForQuote(validation.record, {
          tradingDate: '2026-12-16',
          quotedAt: '2026-12-16 10:05:00（北京时间）',
        })).toBe(false);
        expect(isHistoryCacheFreshForQuote(validation.record, {
          tradingDate,
          quotedAt: '2026-12-14 15:00:00（北京时间）',
        })).toBe(false);
      }
    }

    const loadQuote = vi.fn(async () => {
      throw new Error('batch quote should be used');
    });
    const loadDailyHistory = vi.fn(async () => {
      throw new Error('fresh complete cache must not request history');
    });
    const loadInput = vi.fn(async () => {
      throw new Error('fresh complete cache must not use the cold scan path');
    });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset();

    const config = emptyFilterConfig();
    config.monthly.enabled = true;
    config.monthly.minBars = 100;
    config.weekly.enabled = false;
    config.daily.enabled = false;
    const progress = vi.fn();
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: [item] })),
      loadInput,
      loadQuote,
      loadQuotes: vi.fn(async () => new Map([[ 'SH:' + item.code, quote ]])),
      loadDailyHistory,
      getHistoryCacheRepository: () => repository,
    };

    const snapshot = await runManualEtfScan(new AbortController().signal, progress, deps, config);

    expect(snapshot.rows[0].historySource).toBe('东方财富');
    expect(snapshot.rows[0].periods.monthly.status).toBe('insufficient_history');
    expect(loadQuote).not.toHaveBeenCalled();
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(loadInput).not.toHaveBeenCalled();
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({
      completed: 1, total: 1, failed: 0, cacheHits: 1, cacheMisses: 0, cacheErrors: 0,
    }));
  });

  it('refreshes only the dominant complete stale provider when every source remains below minBars', async () => {
    const values = new Map<string, unknown>();
    const driver: HistoryCacheDriver = {
      get: vi.fn(async (key: string) => values.get(key)),
      put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
    };
    const repository = createHistoryCacheRepository(driver);
    const item = universeRows[0];
    const tradingDate = '2026-12-14';
    const previousDate = '2026-12-11';
    const fetchedAt = '2026-12-11T08:00:00.000Z'; // 16:00 Shanghai; prior confirmed close.
    const cacheSeeds = [
      { provider: 'eastmoney', parserVersion: 'eastmoney-kline-v2', count: 70 },
      { provider: 'BaoStock', parserVersion: 'baostock-rust-v2', count: 90 },
      { provider: '腾讯行情', parserVersion: 'tencent-kline-v2', count: 80 },
    ] as const;
    const lastCloseByProvider = new Map<string, number>();

    for (const seed of cacheSeeds) {
      const bars = Array.from({ length: seed.count }, (_, index) => {
        const date = new Date(Date.UTC(2016, index, 15));
        return completeBar(date.toISOString().slice(0, 10), 4 + index * 0.001);
      });
      const lastClose = 4.5 + seed.count * 0.001;
      bars.push(completeBar(previousDate, lastClose));
      lastCloseByProvider.set(seed.provider, lastClose);
      await repository.save(createHistoryCacheRecord({
        identity: {
          assetType: 'etf',
          code: item.code,
          exchange: item.exchange,
          provider: seed.provider,
          adjustment: 'none',
          timeframe: '1d',
          schemaVersion: 1,
          parserVersion: seed.parserVersion,
        },
        fetchedAt,
        bars,
      }));
    }

    const quote = {
      code: item.code,
      name: item.name,
      tradingDate,
      quoteTime: tradingDate + ' 15:00:00（北京时间）',
    };
    const providerCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset();
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        providerCalls.push(provider);
        const overlapClose = lastCloseByProvider.get(provider)!;
        const sourceBars = [
          completeBar(previousDate, overlapClose),
          completeBar(tradingDate, overlapClose + 0.01),
        ];
        return {
          validity: 'VALID',
          series: {
            interval: 'daily',
            asOfDate: tradingDate,
            bars: sourceBars.map((bar) => ({ date: bar.date, close: bar.close })),
            excludedInProgressBar: false,
            source: provider,
          },
          sourceBars,
        } as never;
      },
    );

    const loadQuote = vi.fn(async () => {
      throw new Error('batch quote should be used');
    });
    const loadDailyHistory = vi.fn(async () => {
      throw new Error('non-dominant Eastmoney history must not be requested');
    });
    const loadInput = vi.fn(async () => {
      throw new Error('complete caches must not use the cold scan path');
    });
    const config = emptyFilterConfig();
    config.monthly.enabled = true;
    config.monthly.minBars = 100;
    config.weekly.enabled = false;
    config.daily.enabled = false;
    const progress = vi.fn();
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: [item] })),
      loadInput,
      loadQuote,
      loadQuotes: vi.fn(async () => new Map([[ 'SH:' + item.code, quote ]])),
      loadDailyHistory,
      getHistoryCacheRepository: () => repository,
      now: () => '2026-12-14T08:01:00.000Z',
    };

    const snapshot = await runManualEtfScan(new AbortController().signal, progress, deps, config);

    expect(providerCalls).toEqual(['BaoStock']);
    expect(loadQuote).not.toHaveBeenCalled();
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(loadInput).not.toHaveBeenCalled();
    expect(snapshot.rows[0].historySource).toBe('BaoStock');
    // Snapshot readiness uses the MACD formula floor; the user's 100-month
    // FilterConfig qualification is evaluated separately and must stay insufficient.
    expect(snapshot.rows[0].periods.monthly.status).toBe('ready');
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({
      completed: 1, total: 1, failed: 0, cacheHits: 1, cacheMisses: 0, cacheErrors: 0,
    }));

    const updated = await repository.load({
      assetType: 'etf',
      code: item.code,
      exchange: item.exchange,
      provider: 'BaoStock',
      adjustment: 'none',
      timeframe: '1d',
      schemaVersion: 1,
      parserVersion: 'baostock-rust-v2',
    });
    expect(updated.valid).toBe(true);
    if (updated.valid) {
      expect(updated.record.lastBarDate).toBe(tradingDate);
      expect(updated.record.barCount).toBe(cacheSeeds[1].count + 2);
      expect(hasSufficientTechnicalHistory(
        updated.record.bars,
        { tradingDate, quotedAt: quote.quoteTime },
        { minimumMonthlyBars: 100 },
      )).toBe(false);
    }
  });

  it('races Eastmoney, BaoStock and Tencent histories and cancels the slower incomplete sources', async () => {
    const values = new Map<string, unknown>();
    const driver: HistoryCacheDriver = {
      get: vi.fn(async (key: string) => values.get(key)),
      put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
    };
    const repository = createHistoryCacheRepository(driver);
    const item = universeRows[0];
    const tradingDate = '2026-12-11';
    const quote = vi.fn(async () => ({
      code: item.code,
      name: item.name,
      tradingDate,
      quoteTime: '2026-12-11 15:00:00（北京时间）',
    }));
    const monthBars = (startYear: number, count: number) => {
      const bars = Array.from({ length: count }, (_, index) => {
        const date = new Date(Date.UTC(startYear, index, 15));
        return completeBar(date.toISOString().slice(0, 10), 4 + index * 0.001);
      });
      bars.push(completeBar(tradingDate, 4.5));
      return bars;
    };
    const deepBaoStock = monthBars(2016, 120);
    let eastmoneySignal: AbortSignal | undefined;
    let notifyEastmoneyStarted!: () => void;
    const eastmoneyStarted = new Promise<void>((resolve) => { notifyEastmoneyStarted = resolve; });
    const loadDailyHistory = vi.fn(async (_item: ScanUniverseItem, signal: AbortSignal) => {
      eastmoneySignal = signal;
      notifyEastmoneyStarted();
      return new Promise<never>((_resolve, reject) => {
        if (signal.aborted) reject(new Error('Eastmoney history was cancelled'));
        else signal.addEventListener('abort', () => reject(new Error('Eastmoney history was cancelled')), { once: true });
      });
    });
    let releaseBaoStock!: () => void;
    let notifyBothStarted!: () => void;
    const bothProvidersStarted = new Promise<void>((resolve) => { notifyBothStarted = resolve; });
    const started = new Set<string>();
    const normalized = (provider: string, bars: Array<{ date: string; close: number }>) => {
      const sourceBars = bars.map((bar) => completeBar(bar.date, bar.close));
      return {
        validity: 'VALID' as const,
        series: {
          interval: 'daily' as const,
          asOfDate: tradingDate,
          bars: sourceBars.map((bar) => ({ date: bar.date, close: bar.close })),
          excludedInProgressBar: false,
          source: provider,
        },
        sourceBars,
      };
    };
    let tencentSignal: AbortSignal | undefined;
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider, signal) => {
        started.add(provider);
        if (started.size === 2) notifyBothStarted();
        if (provider === 'BaoStock') {
          return new Promise((resolve) => {
            releaseBaoStock = () => resolve(normalized('BaoStock', deepBaoStock) as never);
          });
        }
        return new Promise((_resolve, reject) => {
          tencentSignal = signal;
          if (signal?.aborted) reject(new Error('Tencent fallback was cancelled'));
          else signal?.addEventListener('abort', () => reject(new Error('Tencent fallback was cancelled')), { once: true });
        }) as never;
      },
    );

    const config = emptyFilterConfig();
    config.monthly.enabled = true;
    config.monthly.minBars = 100;
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: [item] })),
      loadInput: vi.fn(async () => input(item)),
      loadQuote: quote,
      loadDailyHistory,
      getHistoryCacheRepository: () => repository,
      now: () => '2026-12-11T08:00:00.000Z',
    };

    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockClear();
    const scan = runManualEtfScan(new AbortController().signal, () => undefined, deps, config);
    await Promise.all([bothProvidersStarted, eastmoneyStarted]);
    expect([...started]).toEqual(['BaoStock', '腾讯行情']);
    expect(eastmoneySignal?.aborted).toBe(false);
    releaseBaoStock();

    const snapshot = await scan;
    expect(snapshot.rows[0].historySource).toBe('BaoStock');
    expect(snapshot.rows[0].periods.monthly.status).toBe('ready');
    expect(fetchNoAdjustTechnicalHistoryFromProvider).toHaveBeenCalledTimes(2);
    expect(tencentSignal?.aborted).toBe(true);
    expect(eastmoneySignal?.aborted).toBe(true);
  });

  it('reuses BaoStock history under its own cache identity after shallow P1 Eastmoney history', async () => {
    const values = new Map<string, unknown>();
    const driver: HistoryCacheDriver = {
      get: vi.fn(async (key: string) => values.get(key)),
      put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
    };
    const repository = createHistoryCacheRepository(driver);
    const item = universeRows[0];
    const tradingDate = '2026-12-11';
    const quote = vi.fn(async () => ({
      code: item.code,
      name: item.name,
      tradingDate,
      quoteTime: '2026-12-11 15:00:00（北京时间）',
    }));
    const monthBars = (startYear: number, count: number, finalDate: string) => {
      const bars = Array.from({ length: count }, (_, index) => {
        const date = new Date(Date.UTC(startYear, index, 15));
        return completeBar(date.toISOString().slice(0, 10), 4 + index * 0.001);
      });
      bars.push(completeBar(finalDate, 4.5));
      return bars;
    };
    const shallowEastmoney = monthBars(2020, 80, tradingDate);
    const deepBaoStock = monthBars(2016, 120, tradingDate);
    const loadInput = vi.fn(async () => input(item));
    const loadDailyHistory = vi.fn(async () => shallowEastmoney);
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: [item] })),
      loadInput,
      loadQuote: quote,
      loadDailyHistory,
      getHistoryCacheRepository: () => repository,
      now: () => '2026-12-11T08:00:00.000Z',
    };
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockClear();
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider, signal) => {
        if (provider === '腾讯行情') {
          return new Promise((_resolve, reject) => {
            if (signal?.aborted) reject(new Error('Tencent fallback was cancelled'));
            else signal?.addEventListener(
              'abort',
              () => reject(new Error('Tencent fallback was cancelled')),
              { once: true },
            );
          }) as never;
        }
        const sourceBars = deepBaoStock.map((bar) => completeBar(bar.date, bar.close));
        return {
          validity: 'VALID',
          series: {
            interval: 'daily',
            asOfDate: deepBaoStock[deepBaoStock.length - 1].date,
            bars: sourceBars.map((bar) => ({ date: bar.date, close: bar.close })),
            excludedInProgressBar: false,
            source: provider,
          },
          sourceBars,
        } as never;
      },
    );

    const config = emptyFilterConfig();
    config.monthly.enabled = true;
    config.monthly.minBars = 100;
    const first = await runManualEtfScan(new AbortController().signal, () => undefined, deps, config);
    expect(first.rows[0].historySource).toBe('BaoStock');
    expect(first.rows[0].quoteSource).toBe('东方财富');
    expect(first.rows[0].periods.monthly.status).toBe('ready');
    expect(vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mock.calls.some((call) => call[2] === 'BaoStock')).toBe(true);

    const providerCache = [...values.values()].find(
      (value) => (value as HistoryCacheRecord).provider === 'BaoStock',
    ) as HistoryCacheRecord | undefined;
    expect(providerCache).toBeDefined();
    expect(providerCache?.parserVersion).toBe('baostock-rust-v2');

    const callsBeforeSecondScan = vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mock.calls.length;
    const second = await runManualEtfScan(new AbortController().signal, () => undefined, deps, config);
    expect(second.rows[0].historySource).toBe('BaoStock');
    const providerCalls = vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mock.calls.slice(callsBeforeSecondScan);
    // The same-day after-close BaoStock record already contains the confirmed final bar.
    // The warmed refresh reuses that one cache rather than re-racing Tencent and BaoStock.
    expect(providerCalls).toHaveLength(0);
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(loadInput).not.toHaveBeenCalled();
  });


  it('compacts each symbol before a slower sibling completes', async () => {
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>((resolve) => { releaseSecond = resolve; });
    const buildSpy = vi.spyOn(scanEngine, 'buildEtfScanRow');
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: universeRows })),
      loadInput: vi.fn(async (item) => {
        if (item.code === '159915') await secondGate;
        return input(item);
      }),
    };

    const running = runManualEtfScan(new AbortController().signal, () => undefined, deps);
    try {
      await vi.waitFor(() => expect(buildSpy).toHaveBeenCalledTimes(1));
      expect(deps.loadInput).toHaveBeenCalledTimes(2);
    } finally {
      releaseSecond();
      buildSpy.mockRestore();
    }
    const snapshot = await running;
    expect(snapshot.rows).toHaveLength(2);
  });

  it('preserves global asOf rejection when symbols return different quote dates', async () => {
    const makeDatedInput = (item: ScanUniverseItem, tradingDate: string): ScanInputRow => {
      const original = input(item);
      const daily = original.daily.slice();
      daily[daily.length - 1] = { ...daily[daily.length - 1], date: tradingDate };
      return {
        ...original,
        daily,
        tradingDate,
        quoteTime: tradingDate + ' 15:00:00（北京时间）',
      };
    };
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: universeRows })),
      loadInput: vi.fn(async (item) => makeDatedInput(
        item,
        item.code === '510300' ? '2026-12-04' : '2026-12-07',
      )),
    };

    const snapshot = await runManualEtfScan(new AbortController().signal, () => undefined, deps);
    const older = snapshot.rows.find((row) => row.code === '510300')!;
    const latest = snapshot.rows.find((row) => row.code === '159915')!;
    expect(snapshot.asOf).toBe('2026-12-07');
    expect(older.periods.monthly.status).toBe('unavailable');
    expect(older.periods.weekly.status).toBe('unavailable');
    expect(older.periods.daily.status).toBe('unavailable');
    expect(older.periods.daily.reason).toBe('报价交易日期与扫描快照 asOf 不一致，拒绝确认该序列');
    expect(latest.periods.daily.status).toBe('ready');
  });

});

describe('overnight pre-open cache freshness', () => {
  function recordEnding(lastBarDate: string, fetchedAt: string): HistoryCacheRecord {
    return createHistoryCacheRecord({
      identity: {
        assetType: 'etf', code: '510300', exchange: 'SH',
        provider: '腾讯行情', adjustment: 'none', timeframe: '1d',
        schemaVersion: 1, parserVersion: 'tencent-kline-v2',
      },
      fetchedAt,
      bars: [
        { date: lastBarDate === '2026-12-16' ? '2026-12-15' : '2026-12-14', close: 3 },
        { date: lastBarDate, close: 3.1 },
      ],
    });
  }

  const previousCloseQuote = {
    tradingDate: '2026-12-16',
    quotedAt: '2026-12-16 16:14:41（北京时间）',
  };

  it('accepts the next morning pre-open fetch of the quoted confirmed session', () => {
    expect(isHistoryCacheFreshForQuote(
      recordEnding('2026-12-16', '2026-12-16T23:37:00.000Z'),
      previousCloseQuote,
    )).toBe(true);
  });

  it('rejects a later-morning fetch, a stale tail, and a mismatched quoted date', () => {
    expect(isHistoryCacheFreshForQuote(
      recordEnding('2026-12-16', '2026-12-17T02:00:00.000Z'),
      previousCloseQuote,
    )).toBe(false);
    expect(isHistoryCacheFreshForQuote(
      recordEnding('2026-12-15', '2026-12-16T23:37:00.000Z'),
      previousCloseQuote,
    )).toBe(false);
    expect(isHistoryCacheFreshForQuote(
      recordEnding('2026-12-16', '2026-12-16T23:37:00.000Z'),
      { tradingDate: '2026-12-16', quotedAt: '2026-12-17 07:37:00（北京时间）' },
    )).toBe(false);
  });
});

describe('bounded per-ETF cache reads (manifest + batch)', () => {
  const target = universeRows[0];
  const TRADING = '2026-12-14';

  beforeEach(() => {
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset();
  });

  function weekdayDatesEnding(endDate: string, count: number): string[] {
    const cursor = new Date(`${endDate}T00:00:00.000Z`);
    const dates: string[] = [];
    while (dates.length < count) {
      const day = cursor.getUTCDay();
      if (day !== 0 && day !== 6) dates.unshift(cursor.toISOString().slice(0, 10));
      cursor.setUTCDate(cursor.getUTCDate() - 1);
    }
    return dates;
  }

  function historyBars(endDate: string, count: number, offset = 0) {
    return weekdayDatesEnding(endDate, count).map((date, index) => completeBar(date, 3 + offset + index * 0.01));
  }

  function providerIdentity(item: ScanUniverseItem, provider: 'eastmoney' | 'BaoStock' | '腾讯行情') {
    return {
      assetType: 'etf' as const,
      code: item.code,
      exchange: item.exchange,
      provider,
      adjustment: 'none' as const,
      timeframe: '1d' as const,
      schemaVersion: 1,
      parserVersion: provider === 'eastmoney'
        ? 'eastmoney-kline-v2'
        : provider === 'BaoStock' ? 'baostock-rust-v2' : 'tencent-kline-v2',
    };
  }

  function fixture() {
    const values = new Map<string, unknown>();
    const get = vi.fn(async (key: string) => values.get(key));
    const put = vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); });
    const scan = vi.fn(async (onEntry: (key: string, value: unknown) => void) => {
      for (const [key, value] of values.entries()) onEntry(key, value);
    });
    const getMany = vi.fn(async (keys: readonly string[]) => {
      const found = new Map<string, unknown>();
      for (const key of keys) if (values.has(key)) found.set(key, values.get(key));
      return found;
    });
    const driver: HistoryCacheDriver = { get, put, scan, getMany };
    return { values, driver: { get, put, scan, getMany }, repository: createHistoryCacheRepository(driver) };
  }

  function quoteMap(item: ScanUniverseItem) {
    return new Map([[`${item.exchange}:${item.code}`, {
      code: item.code,
      name: item.name,
      tradingDate: TRADING,
      quoteTime: `${TRADING} 15:00:00（北京时间）`,
      source: '东方财富' as const,
    }]]);
  }

  function deps(
    repository: ReturnType<typeof createHistoryCacheRepository>,
    item: ScanUniverseItem,
    loadDailyHistory: ManualEtfScanDependencies['loadDailyHistory'],
  ): ManualEtfScanDependencies {
    return {
      loadUniverse: vi.fn(async () => ({ rows: [item] })),
      loadInput: vi.fn(async () => { throw new Error('warm cache must not use loadInput'); }),
      loadQuote: vi.fn(async () => { throw new Error('batch quote should be used'); }),
      loadQuotes: vi.fn(async () => quoteMap(item)),
      loadDailyHistory,
      getHistoryCacheRepository: () => repository,
      now: () => `${TRADING}T08:00:00.000Z`,
    };
  }

  async function seedProvider(
    repository: ReturnType<typeof createHistoryCacheRepository>,
    item: ScanUniverseItem,
    provider: 'eastmoney' | 'BaoStock' | '腾讯行情',
    bars: Array<{ date: string; close: number }>,
  ) {
    await repository.save(createHistoryCacheRecord({
      identity: providerIdentity(item, provider),
      fetchedAt: `${TRADING}T07:30:00.000Z`,
      bars,
    }));
  }

  it('reads a three-provider warm cache through the manifest and per-ETF batch with zero history requests', async () => {
    const { driver, repository } = fixture();
    const bars = historyBars(TRADING, 60);
    await seedProvider(repository, target, 'eastmoney', bars);
    await seedProvider(repository, target, 'BaoStock', bars);
    await seedProvider(repository, target, '腾讯行情', bars.map(({ date, close }) => ({ date, close })));
    const loadDailyHistory = vi.fn(async () => { throw new Error('fresh warm cache must not request history'); });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(async () => {
      throw new Error('fresh warm cache must not request fallback history');
    });

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      deps(repository, target, loadDailyHistory),
      emptyFilterConfig(),
    );

    expect(snapshot.rows[0].historySource).toBe('东方财富');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    expect(driver.scan).toHaveBeenCalledTimes(1);
    // Primary fresh fast path: only the eastmoney record is batch-read; fallback
    // provider histories stay unread and no per-record get is issued.
    expect(driver.getMany).toHaveBeenCalledTimes(1);
    expect(driver.getMany).toHaveBeenCalledWith([historyCacheIdentityKey(providerIdentity(target, 'eastmoney'))]);
    expect(driver.get).not.toHaveBeenCalled();
  });

  it('rejects a cache whose header claims completion while a bar is corrupted', async () => {
    const { values, driver, repository } = fixture();
    const bars = historyBars(TRADING, 60);
    const good = createHistoryCacheRecord({
      identity: providerIdentity(target, 'eastmoney'),
      fetchedAt: `${TRADING}T07:30:00.000Z`,
      bars,
    });
    // Header (barCount, dates, cacheKey, historyComplete) stays valid; one bar body is corrupted.
    values.set(historyCacheIdentityKey(providerIdentity(target, 'eastmoney')), {
      ...good,
      bars: good.bars.map((bar, index) => (index === 0 ? { ...bar, close: 0 } : bar)),
    });
    const fresh = historyBars(TRADING, 60, 1);
    const loadDailyHistory = vi.fn(async () => fresh);
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(async () => {
      throw new Error('fallback provider unavailable');
    });

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      deps(repository, target, loadDailyHistory),
      emptyFilterConfig(),
    );

    // The manifest claimed completion, but loadMany fully re-validated the record and rejected it.
    expect(driver.getMany).toHaveBeenCalled();
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(loadDailyHistory).toHaveBeenCalledWith(
      target, expect.any(AbortSignal), expect.objectContaining({ onCheckpoint: expect.any(Function) }),
    );
    expect(snapshot.rows[0].historySource).toBe('东方财富');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].periods.daily.close).toBe(fresh[fresh.length - 1]!.close);
  });

  it('re-reads and re-validates changed bars on the next scan instead of holding a long-lived validation', async () => {
    const { values, repository } = fixture();
    const firstBars = historyBars(TRADING, 60);
    await seedProvider(repository, target, 'eastmoney', firstBars);
    const loadDailyHistory = vi.fn(async () => { throw new Error('fresh warm cache must not request history'); });
    const scanDeps = deps(repository, target, loadDailyHistory);

    const first = await runManualEtfScan(new AbortController().signal, () => undefined, scanDeps, emptyFilterConfig());
    expect(first.rows[0].periods.daily.close).toBe(firstBars[firstBars.length - 1]!.close);

    // Same header fields (fetchedAt, barCount, bounds, cacheKey, historyComplete) with a new
    // bar body: a module-level validation memo keyed by header metadata would keep returning
    // the old copy, but every scan must re-read and re-validate the stored record.
    const key = historyCacheIdentityKey(providerIdentity(target, 'eastmoney'));
    const stored = values.get(key) as HistoryCacheRecord;
    const nextBars = historyBars(TRADING, 60, 1);
    values.set(key, { ...stored, bars: nextBars.map((bar) => ({ ...bar })) });

    const second = await runManualEtfScan(new AbortController().signal, () => undefined, scanDeps, emptyFilterConfig());
    expect(second.rows[0].periods.daily.close).toBe(nextBars[nextBars.length - 1]!.close);
    expect(second.rows[0].periods.daily.close).not.toBe(firstBars[firstBars.length - 1]!.close);
  });

  it('reads only the assigned provider cache for cold cohorts (BaoStock and Tencent) including phase-2 retries', async () => {
    const { driver, repository } = fixture();
    const coldPool: ScanUniverseItem[] = [
      { code: '510300', name: '沪深300ETF', exchange: 'SH', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown' },
      { code: '510500', name: '中证500ETF', exchange: 'SH', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown' },
      { code: '510700', name: '中证700ETF', exchange: 'SH', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown' },
    ];
    const loadDailyHistory = vi.fn(async () => historyBars(TRADING, 60));
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(async (_request, _quote, provider) => {
      const bars = historyBars(TRADING, 60);
      const closeOnly = bars.map((bar) => ({ date: bar.date, close: bar.close }));
      const sourceBars = provider === 'BaoStock' ? bars : closeOnly;
      return {
        validity: 'VALID',
        series: {
          interval: 'daily', asOfDate: TRADING, bars: closeOnly,
          excludedInProgressBar: false, source: provider,
        },
        sourceBars,
      } as never;
    });
    const poolDeps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: coldPool })),
      loadInput: vi.fn(async () => { throw new Error('cold cohorts must not use loadInput'); }),
      loadQuote: vi.fn(async () => { throw new Error('batch quote should be used'); }),
      loadQuotes: vi.fn(async () => new Map(coldPool.map((item) => [`${item.exchange}:${item.code}`, {
        code: item.code, name: item.name, tradingDate: TRADING,
        quoteTime: `${TRADING} 15:00:00（北京时间）`, source: '东方财富' as const,
      }]))),
      loadDailyHistory,
      getHistoryCacheRepository: () => repository,
      now: () => `${TRADING}T08:00:00.000Z`,
    };

    const snapshot = await runManualEtfScan(new AbortController().signal, () => undefined, poolDeps, emptyFilterConfig());

    expect(snapshot.rows).toHaveLength(3);
    // Cold cohorts rotate 东方财富 -> BaoStock -> 腾讯行情 in key order within the SH|unknown stratum.
    const reads = driver.getMany.mock.calls.map(([keys]) => [...keys]);
    const readsFor = (code: string) => reads.filter((keys) => keys.some((key) => key.includes(`|${code}|`)));
    expect(readsFor('510300')).toEqual([[historyCacheIdentityKey(providerIdentity(coldPool[0]!, 'eastmoney'))]]);
    expect(readsFor('510500')).toEqual([[historyCacheIdentityKey(providerIdentity(coldPool[1]!, 'BaoStock'))]]);
    // The Tencent close-only row stays insufficient, so phase 2 retries it with the
    // ranked fallback provider (Eastmoney) — again a single-identity read.
    expect(readsFor('510700')).toEqual([
      [historyCacheIdentityKey(providerIdentity(coldPool[2]!, '腾讯行情'))],
      [historyCacheIdentityKey(providerIdentity(coldPool[2]!, 'eastmoney'))],
    ]);
    // No cold-cohort read ever batches both fallback provider identities.
    expect(reads.every((keys) => keys.length === 1)).toBe(true);
  });

  it('batch-reads both fallback provider identities in one transaction on the warm path', async () => {
    const { driver, repository } = fixture();
    const bars = historyBars(TRADING, 60);
    const staleFetchedAt = '2026-12-11T08:00:00.000Z';
    await repository.save(createHistoryCacheRecord({
      identity: providerIdentity(target, 'eastmoney'), fetchedAt: staleFetchedAt, bars,
    }));
    await repository.save(createHistoryCacheRecord({
      identity: providerIdentity(target, 'BaoStock'), fetchedAt: staleFetchedAt, bars,
    }));
    await repository.save(createHistoryCacheRecord({
      identity: providerIdentity(target, '腾讯行情'), fetchedAt: staleFetchedAt,
      bars: bars.map(({ date, close }) => ({ date, close })),
    }));
    const loadDailyHistory = vi.fn(async () => historyBars(TRADING, 60));
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(async (_request, _quote, provider) => {
      const fresh = historyBars(TRADING, 60);
      const closeOnly = fresh.map((bar) => ({ date: bar.date, close: bar.close }));
      return {
        validity: 'VALID',
        series: {
          interval: 'daily', asOfDate: TRADING, bars: closeOnly,
          excludedInProgressBar: false, source: provider,
        },
        sourceBars: provider === 'BaoStock' ? fresh : closeOnly,
      } as never;
    });

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      deps(repository, target, loadDailyHistory),
      emptyFilterConfig(),
    );

    const emKey = historyCacheIdentityKey(providerIdentity(target, 'eastmoney'));
    const baoKey = historyCacheIdentityKey(providerIdentity(target, 'BaoStock'));
    const tencentKey = historyCacheIdentityKey(providerIdentity(target, '腾讯行情'));
    expect(driver.getMany.mock.calls[0]![0]).toEqual([emKey]);
    expect(driver.getMany.mock.calls.map(([keys]) => [...keys])).toContainEqual([baoKey, tencentKey]);
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
  });

  it('does not treat a record stored under another provider key as a completed cache', async () => {
    const { values, driver, repository } = fixture();
    const bars = historyBars(TRADING, 60);
    const good = createHistoryCacheRecord({
      identity: providerIdentity(target, 'eastmoney'),
      fetchedAt: `${TRADING}T07:30:00.000Z`,
      bars,
    });
    // A well-formed eastmoney record filed under the BaoStock storage key.
    values.set(historyCacheIdentityKey(providerIdentity(target, 'BaoStock')), good);
    const fresh = historyBars(TRADING, 60, 1);
    const loadDailyHistory = vi.fn(async () => fresh);
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(async () => {
      throw new Error('fallback provider unavailable');
    });

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      deps(repository, target, loadDailyHistory),
      emptyFilterConfig(),
    );

    // The misplaced entry is excluded from the manifest, so the item stays cold and
    // only its assigned Eastmoney cohort identity is read, never the BaoStock key.
    const readKeys = driver.getMany.mock.calls.flatMap(([keys]) => [...keys]);
    expect(readKeys).toEqual([historyCacheIdentityKey(providerIdentity(target, 'eastmoney'))]);
    expect(snapshot.rows[0].historySource).toBe('东方财富');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].periods.daily.close).toBe(fresh[fresh.length - 1]!.close);
  });

  function chunkPool(count: number): ScanUniverseItem[] {
    return Array.from({ length: count }, (_, index): ScanUniverseItem => ({
      code: String(510000 + index).padStart(6, '0'),
      name: `ETF${index}`,
      exchange: 'SH',
      assetClass: 'unknown',
      marketScope: 'unknown',
      listingDate: 'unknown',
      instrumentStatus: 'unknown',
    }));
  }

  function poolDeps(
    repository: ReturnType<typeof createHistoryCacheRepository>,
    pool: ScanUniverseItem[],
    loadDailyHistory: ManualEtfScanDependencies['loadDailyHistory'],
  ): ManualEtfScanDependencies {
    return {
      loadUniverse: vi.fn(async () => ({ rows: pool })),
      loadInput: vi.fn(async () => { throw new Error('warm cache must not use loadInput'); }),
      loadQuote: vi.fn(async () => { throw new Error('batch quote should be used'); }),
      loadQuotes: vi.fn(async () => new Map(pool.map((item) => [`${item.exchange}:${item.code}`, {
        code: item.code,
        name: item.name,
        tradingDate: TRADING,
        quoteTime: `${TRADING} 15:00:00（北京时间）`,
        source: '东方财富' as const,
      }]))),
      loadDailyHistory,
      getHistoryCacheRepository: () => repository,
      now: () => `${TRADING}T08:00:00.000Z`,
    };
  }

  it('batches primary cache reads into bounded chunks on a warm scan without touching fallback histories', async () => {
    const { driver, repository } = fixture();
    const pool = chunkPool(70);
    const bars = historyBars(TRADING, 60);
    for (const item of pool) await seedProvider(repository, item, 'eastmoney', bars);
    const loadDailyHistory = vi.fn(async () => { throw new Error('fresh warm cache must not request history'); });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(async () => {
      throw new Error('fresh warm cache must not request fallback history');
    });

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      poolDeps(repository, pool, loadDailyHistory),
      emptyFilterConfig(),
    );

    expect(snapshot.rows.map((row) => row.code)).toEqual(pool.map((item) => item.code));
    expect(snapshot.rows.every((row) => row.historySource === '东方财富' && row.periods.daily.status === 'ready')).toBe(true);
    const reads = driver.getMany.mock.calls.map(([keys]) => [...keys]);
    expect(reads.map((keys) => keys.length)).toEqual([32, 32, 6]);
    expect(reads.flat().every((key) => key.includes('|eastmoney|'))).toBe(true);
    expect(new Set(reads.flat()).size).toBe(70);
    expect(driver.get).not.toHaveBeenCalled();
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
  });

  it('falls back to per-item primary reads when a chunked batch read fails', async () => {
    const { driver, repository } = fixture();
    const pool = chunkPool(40);
    const bars = historyBars(TRADING, 60);
    for (const item of pool) await seedProvider(repository, item, 'eastmoney', bars);
    const baseGetMany = driver.getMany.getMockImplementation()!;
    driver.getMany.mockImplementation(async (keys: readonly string[]) => {
      if (keys.length > 1) throw new Error('chunked batch read failed');
      return baseGetMany(keys);
    });
    const loadDailyHistory = vi.fn(async () => { throw new Error('fresh warm cache must not request history'); });

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      poolDeps(repository, pool, loadDailyHistory),
      emptyFilterConfig(),
    );

    expect(snapshot.rows.map((row) => row.code)).toEqual(pool.map((item) => item.code));
    expect(snapshot.rows.every((row) => row.historySource === '东方财富' && row.periods.daily.status === 'ready')).toBe(true);
    const keyCounts = driver.getMany.mock.calls.map(([keys]) => keys.length);
    expect(keyCounts.filter((count) => count > 1)).toEqual([32, 8]);
    expect(keyCounts.filter((count) => count === 1)).toHaveLength(40);
    expect(keyCounts.reduce((sum, count) => sum + count, 0)).toBe(80);
  });

  async function seedStaleThreeProviders(
    repository: ReturnType<typeof createHistoryCacheRepository>,
    item: ScanUniverseItem,
    bars: Array<{ date: string; close: number }>,
  ) {
    const staleFetchedAt = '2026-12-11T08:00:00.000Z';
    await repository.save(createHistoryCacheRecord({
      identity: providerIdentity(item, 'eastmoney'), fetchedAt: staleFetchedAt, bars,
    }));
    await repository.save(createHistoryCacheRecord({
      identity: providerIdentity(item, 'BaoStock'), fetchedAt: staleFetchedAt, bars,
    }));
    await repository.save(createHistoryCacheRecord({
      identity: providerIdentity(item, '腾讯行情'), fetchedAt: staleFetchedAt,
      bars: bars.map(({ date, close }) => ({ date, close })),
    }));
  }

  function stubFreshFallbackProviders() {
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(async (_request, _quote, provider) => {
      const fresh = historyBars(TRADING, 60);
      const closeOnly = fresh.map((bar) => ({ date: bar.date, close: bar.close }));
      return {
        validity: 'VALID',
        series: {
          interval: 'daily', asOfDate: TRADING, bars: closeOnly,
          excludedInProgressBar: false, source: provider,
        },
        sourceBars: provider === 'BaoStock' ? fresh : closeOnly,
      } as never;
    });
  }

  it('batches fallback provider cache reads into bounded chunks on a stale warm scan', async () => {
    const { driver, repository } = fixture();
    const pool = chunkPool(70);
    const bars = historyBars(TRADING, 60);
    for (const item of pool) await seedStaleThreeProviders(repository, item, bars);
    stubFreshFallbackProviders();
    const loadDailyHistory = vi.fn(async () => historyBars(TRADING, 60));

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      poolDeps(repository, pool, loadDailyHistory),
      emptyFilterConfig(),
    );

    expect(snapshot.rows.map((row) => row.code)).toEqual(pool.map((item) => item.code));
    expect(snapshot.rows.every((row) => row.periods.daily.status === 'ready')).toBe(true);
    const reads = driver.getMany.mock.calls.map(([keys]) => [...keys]);
    const isFallbackKey = (key: string) => key.includes('|BaoStock|') || key.includes('|腾讯行情|');
    const primaryReads = reads.filter((keys) => keys.every((key) => key.includes('|eastmoney|')));
    const fallbackReads = reads.filter((keys) => keys.every(isFallbackKey));
    expect(primaryReads.map((keys) => keys.length)).toEqual([32, 32, 6]);
    // Only the fallback identities these stale warm items actually requested are
    // read; concurrent item requests merge into bounded batches without duplicates.
    const fallbackFlat = fallbackReads.flat();
    expect(fallbackFlat).toHaveLength(70 * 2);
    expect(new Set(fallbackFlat).size).toBe(70 * 2);
    expect(fallbackReads.length).toBeLessThan(70);
    expect(fallbackReads.every((keys) => keys.length <= 64)).toBe(true);
    expect(reads.flat()).toHaveLength(70 * 3);
    expect(new Set(reads.flat()).size).toBe(70 * 3);
    expect(reads.every((keys) => keys.length <= 64)).toBe(true);
    expect(driver.get).not.toHaveBeenCalled();
  });

  it('produces identical rows when the chunk fallback batch fails and degrades to per-item reads', async () => {
    const pool = chunkPool(70);
    const bars = historyBars(TRADING, 60);
    const isFallbackKey = (key: string) => key.includes('|BaoStock|') || key.includes('|腾讯行情|');
    const scan = async (failLargeFallbackBatch: boolean) => {
      const { driver, repository } = fixture();
      for (const item of pool) await seedStaleThreeProviders(repository, item, bars);
      if (failLargeFallbackBatch) {
        const baseGetMany = driver.getMany.getMockImplementation()!;
        driver.getMany.mockImplementation(async (keys: readonly string[]) => {
          if (keys.length > 2 && keys.every(isFallbackKey)) throw new Error('chunk fallback batch failed');
          return baseGetMany(keys);
        });
      }
      stubFreshFallbackProviders();
      const loadDailyHistory = vi.fn(async () => historyBars(TRADING, 60));
      const snapshot = await runManualEtfScan(
        new AbortController().signal,
        () => undefined,
        poolDeps(repository, pool, loadDailyHistory),
        emptyFilterConfig(),
      );
      return { driver, snapshot };
    };

    const batched = await scan(false);
    const degraded = await scan(true);

    const comparable = (rows: readonly typeof batched.snapshot.rows[number][]) =>
      JSON.stringify(rows.map((row) => ({ ...row, fetchedAt: undefined })));
    expect(comparable(degraded.snapshot.rows)).toBe(comparable(batched.snapshot.rows));
    expect(degraded.snapshot.rows.every((row) => row.periods.daily.status === 'ready')).toBe(true);
    const degradedCalls = degraded.driver.getMany.mock.calls.map(([keys]) => [...keys]);
    const degradedPrimary = degradedCalls.filter((keys) => keys.every((key) => key.includes('|eastmoney|')));
    const degradedFallback = degradedCalls.filter((keys) => keys.every(isFallbackKey));
    expect(degradedPrimary.map((keys) => keys.length)).toEqual([32, 32, 6]);
    // The failed merged fallback batches fall back to the existing per-item 2-key reads.
    expect(degradedFallback.filter((keys) => keys.length > 2).length).toBeGreaterThan(0);
    expect(degradedFallback.filter((keys) => keys.length === 2)).toHaveLength(70);
    expect(degraded.driver.get).not.toHaveBeenCalled();
  });

  it('keeps cold cohorts out of the chunk fallback batch', async () => {
    const { driver, repository } = fixture();
    const pool = chunkPool(3);
    const bars = historyBars(TRADING, 60);
    for (const item of pool.slice(0, 2)) await seedStaleThreeProviders(repository, item, bars);
    stubFreshFallbackProviders();
    const loadDailyHistory = vi.fn(async () => historyBars(TRADING, 60));

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      poolDeps(repository, pool, loadDailyHistory),
      emptyFilterConfig(),
    );

    expect(snapshot.rows.map((row) => row.code)).toEqual(pool.map((item) => item.code));
    expect(snapshot.rows.every((row) => row.periods.daily.status === 'ready')).toBe(true);
    const coldCode = pool[2]!.code;
    const reads = driver.getMany.mock.calls.map(([keys]) => [...keys]);
    const fallbackReads = reads.filter((keys) => keys.every((key) =>
      key.includes('|BaoStock|') || key.includes('|腾讯行情|')));
    expect(fallbackReads).toHaveLength(1);
    expect(fallbackReads[0]).toHaveLength(4);
    expect(fallbackReads[0]!.every((key) => !key.includes(`|${coldCode}|`))).toBe(true);
    // The cold cohort still reads only its assigned provider identity.
    const coldReads = reads.flat().filter((key) => key.includes(`|${coldCode}|`));
    expect(coldReads).toHaveLength(1);
    expect(driver.get).not.toHaveBeenCalled();
  });

  it('reads only the fallback identities requested by mixed fresh and stale items in one chunk', async () => {
    const { driver, repository } = fixture();
    const pool = chunkPool(4);
    const bars = historyBars(TRADING, 60);
    const freshFetchedAt = `${TRADING}T07:30:00.000Z`;
    // Two fresh primary items take the same-day fast path and never request fallback providers.
    for (const item of pool.slice(0, 2)) {
      await repository.save(createHistoryCacheRecord({
        identity: providerIdentity(item, 'eastmoney'), fetchedAt: freshFetchedAt, bars,
      }));
    }
    // Two stale primary items must read their own fallback provider caches.
    for (const item of pool.slice(2)) await seedStaleThreeProviders(repository, item, bars);
    stubFreshFallbackProviders();
    const loadDailyHistory = vi.fn(async () => historyBars(TRADING, 60));

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      poolDeps(repository, pool, loadDailyHistory),
      emptyFilterConfig(),
    );

    expect(snapshot.rows.map((row) => row.code)).toEqual(pool.map((item) => item.code));
    expect(snapshot.rows.every((row) => row.periods.daily.status === 'ready')).toBe(true);
    const isFallbackKey = (key: string) => key.includes('|BaoStock|') || key.includes('|腾讯行情|');
    const fallbackKeys = driver.getMany.mock.calls
      .flatMap(([keys]) => [...keys])
      .filter(isFallbackKey);
    const expectedFallbackKeys = pool.slice(2).flatMap((item) => [
      historyCacheIdentityKey(providerIdentity(item, 'BaoStock')),
      historyCacheIdentityKey(providerIdentity(item, '腾讯行情')),
    ]);
    expect(fallbackKeys).toHaveLength(expectedFallbackKeys.length);
    expect(new Set(fallbackKeys)).toEqual(new Set(expectedFallbackKeys));
    // Fresh-primary rows never trigger fallback cache reads for their own identities.
    for (const item of pool.slice(0, 2)) {
      expect(fallbackKeys.some((key) => key.includes(`|${item.code}|`))).toBe(false);
    }
    const fallbackBatches = driver.getMany.mock.calls
      .map(([keys]) => [...keys])
      .filter((keys) => keys.every(isFallbackKey));
    expect(fallbackBatches).toHaveLength(1);
  });

  it('deduplicates fallback identities shared by items in the same chunk', async () => {
    const { driver, repository } = fixture();
    const bars = historyBars(TRADING, 60);
    const duplicate = chunkPool(1)[0]!;
    const pool = [duplicate, { ...duplicate }];
    await seedStaleThreeProviders(repository, duplicate, bars);
    stubFreshFallbackProviders();
    const loadDailyHistory = vi.fn(async () => historyBars(TRADING, 60));

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      poolDeps(repository, pool, loadDailyHistory),
      emptyFilterConfig(),
    );

    expect(snapshot.rows.every((row) => row.periods.daily.status === 'ready')).toBe(true);
    const fallbackKeys = driver.getMany.mock.calls
      .flatMap(([keys]) => [...keys])
      .filter((key) => key.includes('|BaoStock|') || key.includes('|腾讯行情|'));
    // Both rows request the same two fallback identities; the chunk batcher reads each once.
    expect(fallbackKeys).toHaveLength(2);
    expect(new Set(fallbackKeys).size).toBe(2);
  });

  it('fully validates a corrupt fallback cache record and keeps the provider fallback', async () => {
    const { values, driver, repository } = fixture();
    const item = chunkPool(1)[0]!;
    const bars = historyBars(TRADING, 60);
    const stored = createHistoryCacheRecord({
      identity: providerIdentity(item, 'BaoStock'),
      fetchedAt: `${TRADING}T07:30:00.000Z`,
      bars,
    });
    await repository.save(stored);
    const key = historyCacheIdentityKey(providerIdentity(item, 'BaoStock'));
    const corrupt = values.get(key) as HistoryCacheRecord;
    values.set(key, {
      ...corrupt,
      bars: corrupt.bars.map((bar, index) => (index === 5 ? { ...bar, close: -1 } : bar)),
    });
    const loadDailyHistory = vi.fn(async () => { throw new Error('Eastmoney TLS unavailable'); });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(async (_request, _quote, provider) => {
      if (provider === 'BaoStock') throw new Error('unexpected corrupt fallback reuse');
      const fresh = historyBars(TRADING, 60);
      const closeOnly = fresh.map((bar) => ({ date: bar.date, close: bar.close }));
      return {
        validity: 'VALID',
        series: {
          interval: 'daily', asOfDate: TRADING, bars: closeOnly,
          excludedInProgressBar: false, source: provider,
        },
        sourceBars: closeOnly,
      } as never;
    });

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      poolDeps(repository, [item], loadDailyHistory),
      emptyFilterConfig(),
    );

    // The header claimed completion, but the on-demand fallback batch fully validated
    // the record, rejected the corrupt bars, and the scan fell through to providers.
    expect(driver.getMany.mock.calls.flatMap(([keys]) => [...keys])).toContain(key);
    expect(fetchNoAdjustTechnicalHistoryFromProvider).toHaveBeenCalled();
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].historySource).toBe('腾讯行情');
  });

  it('falls back to providers and counts cache errors when fallback cache reads throw', async () => {
    const { driver, repository } = fixture();
    const item = chunkPool(1)[0]!;
    const bars = historyBars(TRADING, 60);
    const staleFetchedAt = '2026-12-11T08:00:00.000Z';
    await repository.save(createHistoryCacheRecord({
      identity: providerIdentity(item, 'BaoStock'), fetchedAt: staleFetchedAt, bars,
    }));
    await repository.save(createHistoryCacheRecord({
      identity: providerIdentity(item, '腾讯行情'), fetchedAt: staleFetchedAt,
      bars: bars.map(({ date, close }) => ({ date, close })),
    }));
    const baseGetMany = driver.getMany.getMockImplementation()!;
    driver.getMany.mockImplementation(async (keys: readonly string[]) => {
      if (keys.every((key) => key.includes('|BaoStock|') || key.includes('|腾讯行情|'))) {
        throw new Error('fallback cache read failed');
      }
      return baseGetMany(keys);
    });
    const baseGet = driver.get.getMockImplementation()!;
    driver.get.mockImplementation(async (key: string) => {
      if (key.includes('|BaoStock|') || key.includes('|腾讯行情|')) {
        throw new Error('fallback cache read failed');
      }
      return baseGet(key);
    });
    const loadDailyHistory = vi.fn(async () => {
      throw new Error('Eastmoney history unavailable');
    });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(async (_request, _quote, provider) => {
      if (provider === 'BaoStock') throw new Error('BaoStock history unavailable');
      const fresh = historyBars(TRADING, 60);
      const closeOnly = fresh.map((bar) => ({ date: bar.date, close: bar.close }));
      return {
        validity: 'VALID',
        series: {
          interval: 'daily', asOfDate: TRADING, bars: closeOnly,
          excludedInProgressBar: false, source: provider,
        },
        sourceBars: closeOnly,
      } as never;
    });
    const progress = vi.fn();

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      progress,
      poolDeps(repository, [item], loadDailyHistory),
      emptyFilterConfig(),
    );

    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].historySource).toBe('腾讯行情');
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({
      failed: 0,
    }));
    expect(progress.mock.lastCall?.[0]?.cacheErrors).toBeGreaterThan(0);
    // Every attempted fallback read stayed within this item's own provider identities.
    const itemCode = item.code;
    expect(driver.getMany.mock.calls.flatMap(([keys]) => [...keys])
      .every((key) => key.includes(`|${itemCode}|`))).toBe(true);
  });

  it('leaves no pending fallback batch work when the scan is cancelled', async () => {
    const { driver, repository } = fixture();
    const pool = chunkPool(2);
    const bars = historyBars(TRADING, 60);
    for (const item of pool) await seedStaleThreeProviders(repository, item, bars);
    stubFreshFallbackProviders();
    const loadDailyHistory = vi.fn(async () => historyBars(TRADING, 60));
    const controller = new AbortController();
    let releaseGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { releaseGate = resolve; });
    let releaseInFlight: () => void = () => undefined;
    const inFlight = new Promise<void>((resolve) => { releaseInFlight = resolve; });
    let fallbackBatchCalls = 0;
    const baseGetMany = driver.getMany.getMockImplementation()!;
    driver.getMany.mockImplementation(async (keys: readonly string[]) => {
      if (keys.every((key) => key.includes('|BaoStock|') || key.includes('|腾讯行情|'))) {
        fallbackBatchCalls += 1;
        controller.abort();
        releaseInFlight();
        await gate;
      }
      return baseGetMany(keys);
    });

    const scan = runManualEtfScan(
      controller.signal,
      () => undefined,
      poolDeps(repository, pool, loadDailyHistory),
      emptyFilterConfig(),
    );
    await inFlight;
    releaseGate();
    await expect(scan).rejects.toThrow('ETF 扫描已取消');
    expect(fallbackBatchCalls).toBe(1);
    await Promise.resolve();
    await Promise.resolve();
    expect(fallbackBatchCalls).toBe(1);
    expect(driver.get).not.toHaveBeenCalled();
  });
});

describe('single-scan quote resolution reuse (QuoteResolutionScope)', () => {
  const TRADING = '2026-12-14';
  const DEFAULT_FALLBACK_FAILURE = '备用报价源不可用';
  const coldPool: ScanUniverseItem[] = [
    { code: '510300', name: '沪深300ETF', exchange: 'SH', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown' },
    { code: '510500', name: '中证500ETF', exchange: 'SH', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown' },
    { code: '510700', name: '中证700ETF', exchange: 'SH', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown' },
  ];

  beforeEach(() => {
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset();
    vi.mocked(fetchLatestFallbackQuote).mockReset();
    vi.mocked(fetchLatestFallbackQuote).mockRejectedValue(new Error(DEFAULT_FALLBACK_FAILURE));
  });

  function weekdayDatesEnding(endDate: string, count: number): string[] {
    const cursor = new Date(`${endDate}T00:00:00.000Z`);
    const dates: string[] = [];
    while (dates.length < count) {
      const day = cursor.getUTCDay();
      if (day !== 0 && day !== 6) dates.unshift(cursor.toISOString().slice(0, 10));
      cursor.setUTCDate(cursor.getUTCDate() - 1);
    }
    return dates;
  }

  function historyBars(endDate: string, count: number, offset = 0) {
    return weekdayDatesEnding(endDate, count).map((date, index) => completeBar(date, 3 + offset + index * 0.01));
  }

  function fixture() {
    const values = new Map<string, unknown>();
    const get = vi.fn(async (key: string) => values.get(key));
    const put = vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); });
    const scan = vi.fn(async (onEntry: (key: string, value: unknown) => void) => {
      for (const [key, value] of values.entries()) onEntry(key, value);
    });
    const getMany = vi.fn(async (keys: readonly string[]) => {
      const found = new Map<string, unknown>();
      for (const key of keys) if (values.has(key)) found.set(key, values.get(key));
      return found;
    });
    const driver: HistoryCacheDriver = { get, put, scan, getMany };
    return { values, driver: { get, put, scan, getMany }, repository: createHistoryCacheRepository(driver) };
  }

  function quoteFor(item: ScanUniverseItem): EastmoneyEtfScanQuote {
    return {
      code: item.code,
      name: item.name,
      tradingDate: TRADING,
      quoteTime: `${TRADING} 15:00:00（北京时间）`,
      source: '东方财富',
    };
  }

  function fallbackQuoteFor(code: string, name: string, quotedAt: string): MarketQuote {
    return {
      code,
      name,
      price: '1.234',
      previousClose: '1.230',
      changePercent: 0.33,
      source: '腾讯行情',
      tradingDate: TRADING,
      quotedAt,
      fetchedAt: `${TRADING}T06:57:00.000Z`,
    };
  }

  function poolDeps(
    repository: ReturnType<typeof createHistoryCacheRepository>,
    loadDailyHistory: ManualEtfScanDependencies['loadDailyHistory'],
    loadQuote: ManualEtfScanDependencies['loadQuote'],
    loadQuotes: ManualEtfScanDependencies['loadQuotes'],
  ): ManualEtfScanDependencies {
    return {
      loadUniverse: vi.fn(async () => ({ rows: coldPool })),
      loadInput: vi.fn(async () => { throw new Error('quote reuse tests must not use loadInput'); }),
      loadQuote,
      loadQuotes,
      loadDailyHistory,
      getHistoryCacheRepository: () => repository,
      now: () => `${TRADING}T08:00:00.000Z`,
    };
  }

  function mockColdProviderHistory() {
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(async (_request, _quote, provider) => {
      const bars = historyBars(TRADING, 60);
      const closeOnly = bars.map((bar) => ({ date: bar.date, close: bar.close }));
      return {
        validity: 'VALID',
        series: {
          interval: 'daily', asOfDate: TRADING, bars: closeOnly,
          excludedInProgressBar: false, source: provider,
        },
        sourceBars: provider === 'BaoStock' ? bars : closeOnly,
      } as never;
    });
  }

  it('reuses a phase-1 quote success in the phase-2 retry and keeps source, trading date and quote time', async () => {
    const { repository } = fixture();
    const loadQuote = vi.fn(async (item: ScanUniverseItem) => {
      if (item.code === '510700') throw new Error('东财单只 HTTP 503');
      return quoteFor(item);
    });
    const fallbackQuoteTime = '2026-12-14 14:56:59（北京时间）';
    vi.mocked(fetchLatestFallbackQuote).mockImplementation(async (request) =>
      fallbackQuoteFor(request.code, '中证700ETF', fallbackQuoteTime));
    mockColdProviderHistory();
    const loadDailyHistory = vi.fn(async (_item: ScanUniverseItem, _signal: AbortSignal) => historyBars(TRADING, 60));

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      poolDeps(repository, loadDailyHistory, loadQuote, vi.fn(async () => new Map())),
      emptyFilterConfig(),
    );

    // Per quote-provider mock call counts, not HTTP requests.
    const loadQuoteCodes = loadQuote.mock.calls.map(([item]) => item.code);
    expect(loadQuoteCodes.filter((code) => code === '510300')).toHaveLength(1);
    expect(loadQuoteCodes.filter((code) => code === '510500')).toHaveLength(1);
    expect(loadQuoteCodes.filter((code) => code === '510700')).toHaveLength(1);
    expect(loadQuoteCodes).toHaveLength(3);
    const fallbackCodes = vi.mocked(fetchLatestFallbackQuote).mock.calls.map(([request]) => request.code);
    expect(fallbackCodes).toEqual(['510700']);

    // Phase 2 really ran for 510700: its assigned Tencent history was close-only,
    // so the retry loaded Eastmoney history through loadDailyHistory.
    expect(loadDailyHistory.mock.calls.map(([item]) => item.code).sort()).toEqual(['510300', '510700']);
    const providerCalls = vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mock.calls
      .map(([request, , provider]) => `${request.code}:${provider}`)
      .sort();
    expect(providerCalls).toEqual(['510500:BaoStock', '510700:腾讯行情']);

    const row = snapshot.rows.find((entry) => entry.code === '510700')!;
    expect(row.historySource).toBe('东方财富');
    expect(row.periods.daily.status).toBe('ready');
    expect(row.quoteSource).toBe('腾讯行情');
    expect(row.tradingDate).toBe(TRADING);
    expect(row.quoteTime).toBe(fallbackQuoteTime);
  });

  it('reuses a phase-1 final quote failure in phase-2 retries instead of rerunning the fallback chain', async () => {
    const { repository } = fixture();
    const loadQuote = vi.fn(async (_item: ScanUniverseItem) => {
      throw new Error('东财单只报价失败');
    });
    const loadDailyHistory = vi.fn(async (_item: ScanUniverseItem, _signal: AbortSignal) => historyBars(TRADING, 60));
    mockColdProviderHistory();

    await expect(runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      poolDeps(repository, loadDailyHistory, loadQuote, vi.fn(async () => new Map())),
      emptyFilterConfig(),
    )).rejects.toThrow('ETF 行情全部不可用');

    const loadQuoteCodes = loadQuote.mock.calls.map(([item]) => item.code);
    expect(loadQuoteCodes.filter((code) => code === '510300')).toHaveLength(1);
    expect(loadQuoteCodes.filter((code) => code === '510500')).toHaveLength(1);
    expect(loadQuoteCodes.filter((code) => code === '510700')).toHaveLength(1);
    expect(loadQuoteCodes).toHaveLength(3);
    const fallbackCodes = vi.mocked(fetchLatestFallbackQuote).mock.calls.map(([request]) => request.code);
    expect(fallbackCodes.filter((code) => code === '510300')).toHaveLength(1);
    expect(fallbackCodes.filter((code) => code === '510500')).toHaveLength(1);
    expect(fallbackCodes.filter((code) => code === '510700')).toHaveLength(1);
    expect(fallbackCodes).toHaveLength(3);
    // A final quote failure settles before any history provider is attempted.
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    expect(loadDailyHistory).not.toHaveBeenCalled();
  });

  it('keeps batch prefetched quotes through the phase-2 retry without any single-symbol quote request', async () => {
    const { repository } = fixture();
    const prefetched = new Map<string, EastmoneyEtfScanQuote>();
    const batchQuoteTime = '2026-12-14 14:59:01（北京时间）';
    for (const item of coldPool) {
      prefetched.set(`${item.exchange}:${item.code}`, {
        code: item.code,
        name: item.name,
        tradingDate: TRADING,
        quoteTime: item.code === '510700' ? batchQuoteTime : `${TRADING} 15:00:00（北京时间）`,
        source: item.code === '510700' ? '腾讯行情' : '东方财富',
      });
    }
    const loadQuotes = vi.fn(async () => prefetched);
    const loadQuote = vi.fn(async (_item: ScanUniverseItem) => {
      throw new Error('single-symbol quote must not be requested when a batch quote exists');
    });
    mockColdProviderHistory();
    const loadDailyHistory = vi.fn(async (_item: ScanUniverseItem, _signal: AbortSignal) => historyBars(TRADING, 60));

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      poolDeps(repository, loadDailyHistory, loadQuote, loadQuotes),
      emptyFilterConfig(),
    );

    expect(loadQuotes).toHaveBeenCalledTimes(1);
    expect(loadQuote).not.toHaveBeenCalled();
    expect(fetchLatestFallbackQuote).not.toHaveBeenCalled();
    const row = snapshot.rows.find((entry) => entry.code === '510700')!;
    expect(row.historySource).toBe('东方财富');
    expect(row.periods.daily.status).toBe('ready');
    expect(row.quoteSource).toBe('腾讯行情');
    expect(row.tradingDate).toBe(TRADING);
    expect(row.quoteTime).toBe(batchQuoteTime);
  });

  it('does not cache a cancelled quote resolution and still resolves on a later live attempt', async () => {
    const item = coldPool[0]!;
    const scope: QuoteResolutionScope = new Map();

    // In-flight primary request rejects because the scan was cancelled.
    const controller = new AbortController();
    const abortedLoadQuote = vi.fn((_row: ScanUniverseItem, signal: AbortSignal) =>
      new Promise<EastmoneyEtfScanQuote>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('请求已取消')), { once: true });
      }));
    const cancelledByError = resolveItemScanQuote(item, controller.signal, { loadQuote: abortedLoadQuote }, scope);
    controller.abort();
    await expect(cancelledByError).rejects.toThrow('ETF 扫描已取消');
    expect(scope.size).toBe(0);

    // In-flight primary request resolves after the scan was cancelled.
    const controllerAfterResolve = new AbortController();
    let resolveInFlight!: (quote: EastmoneyEtfScanQuote) => void;
    const inFlight = new Promise<EastmoneyEtfScanQuote>((resolve) => { resolveInFlight = resolve; });
    const lateLoadQuote = vi.fn(() => inFlight);
    const cancelledByLateResolve = resolveItemScanQuote(
      item, controllerAfterResolve.signal, { loadQuote: lateLoadQuote }, scope,
    );
    controllerAfterResolve.abort();
    resolveInFlight(quoteFor(item));
    await expect(cancelledByLateResolve).rejects.toThrow('ETF 扫描已取消');
    expect(scope.size).toBe(0);

    const liveLoadQuote = vi.fn(async (row: ScanUniverseItem) => quoteFor(row));
    const quote = await resolveItemScanQuote(item, new AbortController().signal, { loadQuote: liveLoadQuote }, scope);
    expect(liveLoadQuote).toHaveBeenCalledTimes(1);
    expect(quote.source).toBe('东方财富');
    expect(scope.size).toBe(1);
    expect(scope.get('SH:510300')).toEqual({ status: 'success', quote });
    expect(fetchLatestFallbackQuote).not.toHaveBeenCalled();
  });

  it('caches a settled final quote failure and rethrows it without repeating the fallback chain', async () => {
    const item = coldPool[0]!;
    const scope: QuoteResolutionScope = new Map();
    const loadQuote = vi.fn(async (_row: ScanUniverseItem) => {
      throw new Error('东财单只报价失败');
    });
    const expected = '东方财富报价失败：东财单只报价失败；备用报价源失败：' + DEFAULT_FALLBACK_FAILURE;

    await expect(resolveItemScanQuote(item, new AbortController().signal, { loadQuote }, scope))
      .rejects.toThrow(expected);
    expect(loadQuote).toHaveBeenCalledTimes(1);
    expect(fetchLatestFallbackQuote).toHaveBeenCalledTimes(1);
    expect(scope.size).toBe(1);
    expect(scope.get('SH:510300')?.status).toBe('failure');

    const secondLoadQuote = vi.fn(async (row: ScanUniverseItem) => quoteFor(row));
    await expect(resolveItemScanQuote(
      item, new AbortController().signal, { loadQuote: secondLoadQuote }, scope,
    )).rejects.toThrow(expected);
    expect(secondLoadQuote).not.toHaveBeenCalled();
    expect(fetchLatestFallbackQuote).toHaveBeenCalledTimes(1);
  });

  it('keys quote resolutions by exchange and code so different securities never share a result', async () => {
    const shItem = coldPool[0]!;
    const szItem: ScanUniverseItem = { ...shItem, exchange: 'SZ' };
    const scope: QuoteResolutionScope = new Map();
    const loadQuote = vi.fn(async (row: ScanUniverseItem) => {
      if (row.exchange === 'SH') return quoteFor(row);
      throw new Error('深市主源失败');
    });
    const signal = new AbortController().signal;

    const shQuote = await resolveItemScanQuote(shItem, signal, { loadQuote }, scope);
    await expect(resolveItemScanQuote(szItem, signal, { loadQuote }, scope))
      .rejects.toThrow('东方财富报价失败：深市主源失败；备用报价源失败：' + DEFAULT_FALLBACK_FAILURE);

    expect([...scope.keys()].sort()).toEqual(['SH:510300', 'SZ:510300']);
    expect(scope.get('SH:510300')).toEqual({ status: 'success', quote: shQuote });
    expect(scope.get('SZ:510300')?.status).toBe('failure');
    expect(loadQuote).toHaveBeenCalledTimes(2);
    expect(fetchLatestFallbackQuote).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetchLatestFallbackQuote).mock.calls[0]![0]).toEqual({ code: '510300', market: '深市' });

    const again = await resolveItemScanQuote(shItem, new AbortController().signal, { loadQuote }, scope);
    expect(again).toBe(shQuote);
    expect(loadQuote).toHaveBeenCalledTimes(2);
  });

  it('does not reuse a cancelled quote resolution across cold retries while reusing settled quote failures and successes', async () => {
    const { repository } = fixture();
    const loadQuote = vi.fn(async (row: ScanUniverseItem) => {
      if (row.code === '510300') throw new Error('行情请求已取消');
      if (row.code === '510500') throw new Error('东财单只报价失败');
      return quoteFor(row);
    });
    mockColdProviderHistory();
    const loadDailyHistory = vi.fn(async (_item: ScanUniverseItem, _signal: AbortSignal) => historyBars(TRADING, 60));

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      poolDeps(repository, loadDailyHistory, loadQuote, vi.fn(async () => new Map())),
      emptyFilterConfig(),
    );

    const quoteCallsFor = (code: string) =>
      loadQuote.mock.calls.filter(([row]) => row.code === code).length;
    // 510300 was assigned Eastmoney and retried through both remaining cohorts (2 rounds).
    // Its cancellation error must not settle in QuoteResolutionScope, so every retry resolves again.
    expect(quoteCallsFor('510300')).toBe(3);
    // 510500's definitive failure settles in phase 1 and is rethrown by both retries.
    expect(quoteCallsFor('510500')).toBe(1);
    // 510700's phase-1 success is reused by the phase-2 Eastmoney history retry.
    expect(quoteCallsFor('510700')).toBe(1);

    const fallbackCallsFor = (code: string) =>
      vi.mocked(fetchLatestFallbackQuote).mock.calls.filter(([request]) => request.code === code).length;
    expect(fallbackCallsFor('510300')).toBe(3);
    expect(fallbackCallsFor('510500')).toBe(1);
    expect(fallbackCallsFor('510700')).toBe(0);

    expect(snapshot.rows.find((row) => row.code === '510300')?.periods.daily.status).toBe('unavailable');
    expect(snapshot.rows.find((row) => row.code === '510500')?.periods.daily.status).toBe('unavailable');
    const retried = snapshot.rows.find((row) => row.code === '510700')!;
    expect(retried.historySource).toBe('东方财富');
    expect(retried.periods.daily.status).toBe('ready');
    expect(retried.quoteSource).toBe('东方财富');
  });

  it('does not cache a user-cancelled quote resolution during a real scan and resolves quotes again on the next scan', async () => {
    const { repository } = fixture();
    const controller = new AbortController();
    let notifyQuoteStarted!: () => void;
    const quoteStarted = new Promise<void>((resolve) => { notifyQuoteStarted = resolve; });
    const cancelledLoadQuote = vi.fn((_row: ScanUniverseItem, signal: AbortSignal) => {
      notifyQuoteStarted();
      return new Promise<EastmoneyEtfScanQuote>((_resolve, reject) => {
        if (signal.aborted) { reject(new Error('行情请求已取消')); return; }
        signal.addEventListener('abort', () => reject(new Error('行情请求已取消')), { once: true });
      });
    });
    const loadDailyHistory = vi.fn(async (_item: ScanUniverseItem, _signal: AbortSignal) => historyBars(TRADING, 60));
    const scan = runManualEtfScan(
      controller.signal,
      () => undefined,
      poolDeps(repository, loadDailyHistory, cancelledLoadQuote, vi.fn(async () => new Map())),
      emptyFilterConfig(),
    );
    await quoteStarted;
    controller.abort();
    await expect(scan).rejects.toThrow('ETF 扫描已取消');
    expect(cancelledLoadQuote).toHaveBeenCalled();
    expect(fetchLatestFallbackQuote).not.toHaveBeenCalled();
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();

    mockColdProviderHistory();
    const laterLoadQuote = vi.fn(async (row: ScanUniverseItem) => quoteFor(row));
    const second = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      poolDeps(repository, loadDailyHistory, laterLoadQuote, vi.fn(async () => new Map())),
      emptyFilterConfig(),
    );
    expect(laterLoadQuote).toHaveBeenCalledTimes(3);
    expect(second.rows).toHaveLength(3);
    expect(second.rows.every((row) => row.periods.daily.status === 'ready')).toBe(true);
    expect(second.rows.every((row) =>
      row.strategyResults?.every((result) => result.status !== 'UNKNOWN'))).toBe(true);
  });
});

describe('cache read failures degrade to cache miss', () => {
  const TRADING = '2026-12-14';
  const DEFAULT_FALLBACK_FAILURE = '备用报价源不可用';
  const coldPool: ScanUniverseItem[] = [
    { code: '510300', name: '沪深300ETF', exchange: 'SH', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown' },
    { code: '510500', name: '中证500ETF', exchange: 'SH', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown' },
    { code: '510700', name: '中证700ETF', exchange: 'SH', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown' },
  ];

  beforeEach(() => {
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset();
    vi.mocked(fetchLatestFallbackQuote).mockReset();
    vi.mocked(fetchLatestFallbackQuote).mockRejectedValue(new Error(DEFAULT_FALLBACK_FAILURE));
  });

  function weekdayDatesEnding(endDate: string, count: number): string[] {
    const cursor = new Date(`${endDate}T00:00:00.000Z`);
    const dates: string[] = [];
    while (dates.length < count) {
      const day = cursor.getUTCDay();
      if (day !== 0 && day !== 6) dates.unshift(cursor.toISOString().slice(0, 10));
      cursor.setUTCDate(cursor.getUTCDate() - 1);
    }
    return dates;
  }

  function historyBars(endDate: string, count: number, offset = 0) {
    return weekdayDatesEnding(endDate, count).map((date, index) => completeBar(date, 3 + offset + index * 0.01));
  }

  function providerIdentity(item: ScanUniverseItem, provider: 'eastmoney' | 'BaoStock' | '腾讯行情') {
    return {
      assetType: 'etf' as const,
      code: item.code,
      exchange: item.exchange,
      provider,
      adjustment: 'none' as const,
      timeframe: '1d' as const,
      schemaVersion: 1,
      parserVersion: provider === 'eastmoney'
        ? 'eastmoney-kline-v2'
        : provider === 'BaoStock' ? 'baostock-rust-v2' : 'tencent-kline-v2',
    };
  }

  function fixture(failRead?: (key: string) => boolean) {
    const values = new Map<string, unknown>();
    const get = vi.fn(async (key: string) => {
      if (failRead?.(key)) throw new Error('IndexedDB read failed');
      return values.get(key);
    });
    const put = vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); });
    const scan = vi.fn(async (onEntry: (key: string, value: unknown) => void) => {
      for (const [key, value] of values.entries()) onEntry(key, value);
    });
    const getMany = vi.fn(async (keys: readonly string[]) => {
      const found = new Map<string, unknown>();
      for (const key of keys) {
        if (failRead?.(key)) throw new Error('IndexedDB batch read failed');
        if (values.has(key)) found.set(key, values.get(key));
      }
      return found;
    });
    const driver: HistoryCacheDriver = { get, put, scan, getMany };
    return { values, driver: { get, put, scan, getMany }, repository: createHistoryCacheRepository(driver) };
  }

  function singleItemDeps(
    repository: ReturnType<typeof createHistoryCacheRepository>,
    item: ScanUniverseItem,
    loadDailyHistory: ManualEtfScanDependencies['loadDailyHistory'],
    loadQuote: ManualEtfScanDependencies['loadQuote'],
    loadInput: ManualEtfScanDependencies['loadInput'],
  ): ManualEtfScanDependencies {
    return {
      loadUniverse: vi.fn(async () => ({ rows: [item] })),
      loadInput,
      loadQuote,
      loadQuotes: vi.fn(async () => new Map()),
      loadDailyHistory,
      getHistoryCacheRepository: () => repository,
      now: () => `${TRADING}T08:00:00.000Z`,
    };
  }

  function mockColdProviderHistory() {
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(async (_request, _quote, provider) => {
      const bars = historyBars(TRADING, 60);
      const closeOnly = bars.map((bar) => ({ date: bar.date, close: bar.close }));
      return {
        validity: 'VALID',
        series: {
          interval: 'daily', asOfDate: TRADING, bars: closeOnly,
          excludedInProgressBar: false, source: provider,
        },
        sourceBars: provider === 'BaoStock' ? bars : closeOnly,
      } as never;
    });
  }

  it('degrades a primary IndexedDB read failure to a cache miss and keeps the scoped quote and history path', async () => {
    const item = coldPool[0]!;
    const { repository } = fixture((key) => key === historyCacheIdentityKey(providerIdentity(item, 'eastmoney')));
    const quoteTime = '2026-12-14 14:59:00（北京时间）';
    const loadQuote = vi.fn(async (row: ScanUniverseItem) => ({
      code: row.code, name: row.name, tradingDate: TRADING, quoteTime, source: '腾讯行情' as const,
    }));
    const loadInput = vi.fn(async (_row: ScanUniverseItem) => {
      throw new Error('cache read error must not bypass loadInput');
    });
    mockColdProviderHistory();
    const loadDailyHistory = vi.fn(async (_row: ScanUniverseItem, _signal: AbortSignal) => historyBars(TRADING, 60));
    const progress = vi.fn();

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      progress,
      singleItemDeps(repository, item, loadDailyHistory, loadQuote, loadInput),
      emptyFilterConfig(),
    );

    const row = snapshot.rows[0]!;
    expect(row.code).toBe('510300');
    expect(row.periods.daily.status).toBe('ready');
    expect(row.historySource).toBe('东方财富');
    expect(row.quoteSource).toBe('腾讯行情');
    expect(row.quoteTime).toBe(quoteTime);
    expect(row.tradingDate).toBe(TRADING);
    expect(loadInput).not.toHaveBeenCalled();
    expect(loadQuote).toHaveBeenCalledTimes(1);
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    const last = progress.mock.lastCall![0];
    expect(last).toEqual(expect.objectContaining({
      completed: 1, total: 1, failed: 0, cacheErrors: 1, cacheMisses: 1, cacheHits: 0,
    }));
    // The cache read error is not disguised as a provider failure.
    expect(last.providerDiagnostics['东方财富'].attempts).toBe(1);
    expect(last.providerDiagnostics['东方财富'].otherErrors).toBe(0);
    expect(last.providerDiagnostics['BaoStock'].attempts).toBe(0);
    expect(last.providerDiagnostics['腾讯行情'].attempts).toBe(0);
  });

  it('reuses the phase-1 quote after a primary cache read failure flows into the phase-2 cold-cohort retry', async () => {
    const item = coldPool[0]!;
    const { repository } = fixture((key) => key === historyCacheIdentityKey(providerIdentity(item, 'eastmoney')));
    const quoteTime = '2026-12-14 14:56:59（北京时间）';
    const loadQuote = vi.fn(async (row: ScanUniverseItem) => ({
      code: row.code, name: row.name, tradingDate: TRADING, quoteTime, source: '腾讯行情' as const,
    }));
    const loadInput = vi.fn(async (_row: ScanUniverseItem) => {
      throw new Error('cache read error must not bypass loadInput');
    });
    mockColdProviderHistory();
    // The scoped Eastmoney history is too shallow; phase 2 retries the ranked
    // cold fallback (BaoStock) and must reuse the phase-1 quote result.
    const loadDailyHistory = vi.fn(async (_row: ScanUniverseItem, _signal: AbortSignal) => historyBars(TRADING, 10));

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      singleItemDeps(repository, item, loadDailyHistory, loadQuote, loadInput),
      emptyFilterConfig(),
    );

    expect(loadInput).not.toHaveBeenCalled();
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(loadQuote).toHaveBeenCalledTimes(1);
    const providerCalls = vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mock.calls
      .map(([request, , provider]) => `${request.code}:${provider}`);
    expect(providerCalls).toEqual(['510300:BaoStock']);
    const row = snapshot.rows[0]!;
    expect(row.historySource).toBe('BaoStock');
    expect(row.periods.daily.status).toBe('ready');
    expect(row.quoteSource).toBe('腾讯行情');
    expect(row.quoteTime).toBe(quoteTime);
    expect(row.tradingDate).toBe(TRADING);
  });

  it('reuses a deterministic quote failure across retries after a primary cache read failure', async () => {
    const { driver, repository } = fixture((key) => key.includes('|eastmoney|'));
    const loadQuote = vi.fn(async (_row: ScanUniverseItem) => {
      throw new Error('东财单只报价失败');
    });
    const loadInput = vi.fn(async (_row: ScanUniverseItem) => {
      throw new Error('cache read error must not bypass loadInput');
    });
    mockColdProviderHistory();
    const loadDailyHistory = vi.fn(async (_row: ScanUniverseItem, _signal: AbortSignal) => historyBars(TRADING, 60));
    const progress = vi.fn();
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: coldPool })),
      loadInput,
      loadQuote,
      loadQuotes: vi.fn(async () => new Map()),
      loadDailyHistory,
      getHistoryCacheRepository: () => repository,
      now: () => `${TRADING}T08:00:00.000Z`,
    };

    await expect(runManualEtfScan(
      new AbortController().signal,
      progress,
      deps,
      emptyFilterConfig(),
    )).rejects.toThrow('东方财富报价失败：东财单只报价失败；备用报价源失败：' + DEFAULT_FALLBACK_FAILURE);

    expect(loadInput).not.toHaveBeenCalled();
    const quoteCodes = loadQuote.mock.calls.map(([row]) => row.code);
    expect(quoteCodes.filter((code) => code === '510300')).toHaveLength(1);
    expect(quoteCodes.filter((code) => code === '510500')).toHaveLength(1);
    expect(quoteCodes.filter((code) => code === '510700')).toHaveLength(1);
    expect(quoteCodes).toHaveLength(3);
    const fallbackCodes = vi.mocked(fetchLatestFallbackQuote).mock.calls.map(([request]) => request.code);
    expect(fallbackCodes).toHaveLength(3);
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    // Phase 2 really ran: the BaoStock-assigned and Tencent-assigned items were
    // retried against their Eastmoney fallback identity and hit the same read
    // failure before the cached quote failure was rethrown.
    const readKeys = driver.getMany.mock.calls.flatMap(([keys]) => [...keys]);
    expect(readKeys).toContain(historyCacheIdentityKey(providerIdentity(coldPool[1]!, 'eastmoney')));
    expect(readKeys).toContain(historyCacheIdentityKey(providerIdentity(coldPool[2]!, 'eastmoney')));
    expect(progress.mock.lastCall![0]).toEqual(expect.objectContaining({ cacheErrors: 3, failed: 3 }));
  });

  it('does not turn a cancelled cache read into cache_read_error and leaves the next scan unaffected', async () => {
    const item = coldPool[0]!;
    const values = new Map<string, unknown>();
    const controller = new AbortController();
    let failOnce = true;
    const get = vi.fn(async (key: string) => {
      if (failOnce) {
        failOnce = false;
        controller.abort();
        throw new Error('cache read failed');
      }
      return values.get(key);
    });
    const put = vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); });
    const repository = createHistoryCacheRepository({ get, put });
    const quoteTime = '2026-12-14 14:59:00（北京时间）';
    const loadQuote = vi.fn(async (row: ScanUniverseItem) => ({
      code: row.code, name: row.name, tradingDate: TRADING, quoteTime, source: '腾讯行情' as const,
    }));
    const loadInput = vi.fn(async (_row: ScanUniverseItem) => {
      throw new Error('cancelled scan must not load input');
    });
    mockColdProviderHistory();
    const loadDailyHistory = vi.fn(async (_row: ScanUniverseItem, _signal: AbortSignal) => historyBars(TRADING, 60));

    await expect(runManualEtfScan(
      controller.signal,
      () => undefined,
      singleItemDeps(repository, item, loadDailyHistory, loadQuote, loadInput),
      emptyFilterConfig(),
    )).rejects.toThrow('ETF 扫描已取消');
    expect(loadInput).not.toHaveBeenCalled();
    expect(loadQuote).not.toHaveBeenCalled();
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();

    // The cancelled read wrote nothing; a fresh scan on the same repository
    // resolves quotes and history normally.
    const secondProgress = vi.fn();
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      secondProgress,
      singleItemDeps(repository, item, loadDailyHistory, loadQuote, loadInput),
      emptyFilterConfig(),
    );
    expect(snapshot.rows[0]!.periods.daily.status).toBe('ready');
    expect(snapshot.rows[0]!.quoteSource).toBe('腾讯行情');
    expect(snapshot.rows[0]!.quoteTime).toBe(quoteTime);
    expect(snapshot.rows[0]!.tradingDate).toBe(TRADING);
    expect(loadInput).not.toHaveBeenCalled();
    expect(loadQuote).toHaveBeenCalledTimes(1);
    expect(secondProgress.mock.lastCall![0]).toEqual(expect.objectContaining({
      cacheErrors: 0, cacheHits: 0, failed: 0,
    }));
  });

  it('reuses a readable fresh fallback cache when only the primary record read fails', async () => {
    const item = coldPool[0]!;
    const { repository } = fixture((key) => key === historyCacheIdentityKey(providerIdentity(item, 'eastmoney')));
    await repository.save(createHistoryCacheRecord({
      identity: providerIdentity(item, '腾讯行情'),
      fetchedAt: `${TRADING}T07:30:00.000Z`,
      bars: historyBars(TRADING, 60),
    }));
    const quoteTime = '2026-12-14 15:00:00（北京时间）';
    const loadQuote = vi.fn(async (row: ScanUniverseItem) => ({
      code: row.code, name: row.name, tradingDate: TRADING, quoteTime, source: '腾讯行情' as const,
    }));
    const loadInput = vi.fn(async (_row: ScanUniverseItem) => {
      throw new Error('cache read error must not bypass loadInput');
    });
    mockColdProviderHistory();
    const loadDailyHistory = vi.fn(async (_row: ScanUniverseItem, _signal: AbortSignal) => historyBars(TRADING, 60));
    const progress = vi.fn();

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      progress,
      singleItemDeps(repository, item, loadDailyHistory, loadQuote, loadInput),
      emptyFilterConfig(),
    );

    const row = snapshot.rows[0]!;
    expect(row.periods.daily.status).toBe('ready');
    expect(row.historySource).toBe('腾讯行情');
    expect(row.quoteSource).toBe('腾讯行情');
    expect(row.quoteTime).toBe(quoteTime);
    expect(row.tradingDate).toBe(TRADING);
    expect(loadInput).not.toHaveBeenCalled();
    expect(loadQuote).toHaveBeenCalledTimes(1);
    expect(loadDailyHistory).not.toHaveBeenCalled();
    expect(fetchNoAdjustTechnicalHistoryFromProvider).not.toHaveBeenCalled();
    expect(progress.mock.lastCall![0]).toEqual(expect.objectContaining({
      failed: 0, cacheErrors: 1, cacheHits: 1,
    }));
  });
});

describe('Tencent bfq legacy fallback through the real manual scan', () => {
  const TRADING = '2026-12-14';
  const pool: ScanUniverseItem[] = [
    { code: '510300', name: '沪深300ETF', exchange: 'SH', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown' },
    { code: '510500', name: '中证500ETF', exchange: 'SH', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown' },
    { code: '510700', name: '中证700ETF', exchange: 'SH', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown' },
  ];

  beforeEach(() => {
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset();
    vi.mocked(fetchLatestFallbackQuote).mockReset();
    vi.mocked(fetchLatestFallbackQuote).mockRejectedValue(new Error('备用报价源不可用'));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset();
    vi.mocked(fetchLatestFallbackQuote).mockReset();
  });

  function weekdayDatesEnding(endDate: string, count: number): string[] {
    const cursor = new Date(`${endDate}T00:00:00.000Z`);
    const dates: string[] = [];
    while (dates.length < count) {
      const day = cursor.getUTCDay();
      if (day !== 0 && day !== 6) dates.unshift(cursor.toISOString().slice(0, 10));
      cursor.setUTCDate(cursor.getUTCDate() - 1);
    }
    return dates;
  }

  function completeHistory(endDate: string, count: number, base: number) {
    return weekdayDatesEnding(endDate, count).map((date, index) =>
      completeBar(date, Number((base + index * 0.01).toFixed(2))));
  }

  function legacyCloseSeries(endDate: string, count: number, base: number) {
    return weekdayDatesEnding(endDate, count).map((date, index) => ({
      date,
      close: Number((base + index * 0.01).toFixed(2)),
    }));
  }

  function cacheIdentity(item: ScanUniverseItem, provider: 'eastmoney' | 'BaoStock' | '腾讯行情') {
    return {
      assetType: 'etf' as const,
      code: item.code,
      exchange: item.exchange,
      provider,
      adjustment: 'none' as const,
      timeframe: '1d' as const,
      schemaVersion: 1,
      parserVersion: provider === 'eastmoney'
        ? 'eastmoney-kline-v2'
        : provider === 'BaoStock' ? 'baostock-rust-v2' : 'tencent-kline-v2',
    };
  }

  function fixture() {
    const values = new Map<string, unknown>();
    const get = vi.fn(async (key: string) => values.get(key));
    const put = vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); });
    const scan = vi.fn(async (onEntry: (key: string, value: unknown) => void) => {
      for (const [key, value] of values.entries()) onEntry(key, value);
    });
    const getMany = vi.fn(async (keys: readonly string[]) => {
      const found = new Map<string, unknown>();
      for (const key of keys) if (values.has(key)) found.set(key, values.get(key));
      return found;
    });
    const driver: HistoryCacheDriver = { get, put, scan, getMany };
    return { values, repository: createHistoryCacheRepository(driver) };
  }

  function quoteMapFor(items: readonly ScanUniverseItem[]) {
    return new Map(items.map((item) => [`${item.exchange}:${item.code}`, {
      code: item.code,
      name: item.name,
      tradingDate: TRADING,
      quoteTime: `${TRADING} 15:00:00（北京时间）`,
      source: '东方财富' as const,
    }]));
  }

  function completeProviderResult(provider: 'BaoStock', bars: ReturnType<typeof completeHistory>) {
    return {
      validity: 'VALID' as const,
      series: {
        interval: 'daily' as const,
        asOfDate: bars.at(-1)?.date ?? TRADING,
        bars: bars.map((bar) => ({ date: bar.date, close: bar.close })),
        excludedInProgressBar: false,
        source: provider,
      },
      sourceBars: bars,
    };
  }

  async function installRealTencentHistory(
    symbol: string,
    legacy: Array<{ date: string; close: number }>,
    urls: string[],
  ) {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = decodeURIComponent(String(input));
      urls.push(url);
      if (url.includes('newfqkline/get')) {
        // Structurally unusable bfq payload: a truncated row must make the new parser fail.
        return new Response(JSON.stringify({
          code: 0,
          msg: '',
          data: { [symbol]: { day: [[TRADING, '6.00', '6.10']] } },
        }), { status: 200 });
      }
      if (url.includes('kline/kline')) {
        return new Response(JSON.stringify({
          code: 0,
          msg: '',
          data: { [symbol]: { day: legacy.map((bar) => [bar.date, '0', String(bar.close), '0', '0', '1000']) } },
        }), { status: 200 });
      }
      throw new Error('unexpected market fetch: ' + url);
    });
    vi.stubGlobal('fetch', fetchMock);
    const actualMarketData = await vi.importActual<typeof import('../market-data')>('../market-data');
    return actualMarketData.fetchNoAdjustTechnicalHistoryFromProvider;
  }

  it('writes malformed-bfq legacy closes under tencent-kline-v2, then publishes a complete fallback provider without splicing', async () => {
    const { values, repository } = fixture();
    const legacy = legacyCloseSeries(TRADING, 60, 6);
    const eastmoneyBars = completeHistory(TRADING, 80, 9);
    const baostockBars = completeHistory(TRADING, 70, 12);
    const urls: string[] = [];
    const actualTencentHistory = await installRealTencentHistory('sh510700', legacy, urls);
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (request, quote, provider, signal, startDate) => {
        if (provider === '腾讯行情') {
          return actualTencentHistory(request, quote, provider, signal, startDate);
        }
        if (provider === 'BaoStock') {
          if (request.code !== '510500') throw new Error('unexpected BaoStock request: ' + request.code);
          return completeProviderResult('BaoStock', baostockBars) as never;
        }
        throw new Error('unexpected fallback provider: ' + provider);
      },
    );
    const loadDailyHistory = vi.fn(async (item: ScanUniverseItem, _signal: AbortSignal) => {
      if (item.code === '510300' || item.code === '510700') return eastmoneyBars;
      throw new Error('unexpected Eastmoney history request: ' + item.code);
    });
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: pool })),
      loadInput: vi.fn(async () => { throw new Error('cold cohort scan must not use loadInput'); }),
      loadQuotes: vi.fn(async () => quoteMapFor(pool)),
      loadDailyHistory,
      getHistoryCacheRepository: () => repository,
      now: () => `${TRADING}T08:00:00.000Z`,
    };

    const snapshot = await runManualEtfScan(new AbortController().signal, () => undefined, deps, emptyFilterConfig());

    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain('newfqkline/get');
    expect(urls[0]).toContain('sh510700');
    expect(urls[0]).toContain('bfq');
    expect(urls[1]).toContain('kline/kline');
    expect(urls[1]).toContain('sh510700');

    const tencentKey = historyCacheIdentityKey(cacheIdentity(pool[2]!, '腾讯行情'));
    const tencentRecord = values.get(tencentKey) as HistoryCacheRecord | undefined;
    expect(tencentRecord).toEqual(expect.objectContaining({
      assetType: 'etf',
      code: '510700',
      exchange: 'SH',
      provider: '腾讯行情',
      parserVersion: 'tencent-kline-v2',
      historyComplete: true,
      barCount: legacy.length,
      firstBarDate: legacy[0]!.date,
      lastBarDate: legacy.at(-1)!.date,
    }));
    expect(tencentRecord!.bars).toEqual(legacy.map((bar) => ({ date: bar.date, close: bar.close })));

    const loadCodes = loadDailyHistory.mock.calls.map(([item]) => item.code).sort();
    expect(loadCodes).toEqual(['510300', '510700']);
    expect(vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mock.calls
      .map(([request, , provider]) => `${request.code}:${provider}`)
      .sort()).toEqual(['510500:BaoStock', '510700:腾讯行情']);

    const row = snapshot.rows.find((entry) => entry.code === '510700')!;
    expect(row.historySource).toBe('东方财富');
    expect(row.periods.daily.status).toBe('ready');
    expect(row.periods.daily.barCount).toBe(eastmoneyBars.length);
    expect(row.periods.daily.close).toBe(eastmoneyBars.at(-1)!.close);
    expect(row.periods.daily.historyTail.map((point) => point.close))
      .toEqual(eastmoneyBars.slice(-10).map((bar) => bar.close));
    const legacyCloses = new Set(legacy.map((bar) => bar.close));
    expect(row.periods.daily.historyTail.some((point) => legacyCloses.has(point.close))).toBe(false);
    expect(row.strategyResults?.every((result) => result.status !== 'UNKNOWN')).toBe(true);
  });

  it('does not treat a cached tencent-kline-v2 close-only series as strategy-ready on the next manual scan', async () => {
    const { values, repository } = fixture();
    const target = pool[0]!;
    const legacy = legacyCloseSeries(TRADING, 60, 6);
    const baostockBars = completeHistory(TRADING, 70, 12);
    const urls: string[] = [];
    const actualTencentHistory = await installRealTencentHistory('sh510300', legacy, urls);
    let baoStockAvailable = false;
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (request, quote, provider, signal, startDate) => {
        if (provider === '腾讯行情') {
          return actualTencentHistory(request, quote, provider, signal, startDate);
        }
        if (provider === 'BaoStock') {
          if (!baoStockAvailable) throw new Error('BaoStock 不可用');
          return completeProviderResult('BaoStock', baostockBars) as never;
        }
        throw new Error('unexpected fallback provider: ' + provider);
      },
    );
    const loadDailyHistory = vi.fn(async () => { throw new Error('Eastmoney 不可用'); });
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: [target] })),
      loadInput: vi.fn(async () => { throw new Error('cold cohort scan must not use loadInput'); }),
      loadQuotes: vi.fn(async () => quoteMapFor([target])),
      loadDailyHistory,
      getHistoryCacheRepository: () => repository,
      now: () => `${TRADING}T08:00:00.000Z`,
    };
    const quoteContext = {
      tradingDate: TRADING,
      quotedAt: `${TRADING} 15:00:00（北京时间）`,
    };

    const first = await runManualEtfScan(new AbortController().signal, () => undefined, deps, emptyFilterConfig());
    const firstRow = first.rows[0]!;
    expect(firstRow.historySource).toBe('腾讯行情');
    expect(firstRow.strategyResults).toEqual([
      expect.objectContaining({ status: 'UNKNOWN', reason: expect.stringContaining('MISSING_FIELD') }),
      expect.objectContaining({ status: 'UNKNOWN', reason: expect.stringContaining('MISSING_FIELD') }),
      expect.objectContaining({ status: 'UNKNOWN', reason: expect.stringContaining('MISSING_FIELD') }),
      // Close-only history is valid input for the close-based MA alignment rule.
      { strategyId: 'ma-alignment', assetType: 'etf', status: 'MATCH' },
    ]);

    const tencentKey = historyCacheIdentityKey(cacheIdentity(target, '腾讯行情'));
    const tencentRecord = values.get(tencentKey) as HistoryCacheRecord | undefined;
    expect(tencentRecord).toEqual(expect.objectContaining({
      provider: '腾讯行情',
      parserVersion: 'tencent-kline-v2',
      historyComplete: true,
    }));
    expect(tencentRecord!.bars).toEqual(legacy.map(({ date, close }) => ({ date, close })));
    expect(hasRequiredEtfProductionStrategyHistory(tencentRecord!.bars, quoteContext)).toBe(false);

    baoStockAvailable = true;
    const callsBeforeSecondScan = vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mock.calls.length;
    const second = await runManualEtfScan(new AbortController().signal, () => undefined, deps, emptyFilterConfig());
    const secondRow = second.rows[0]!;

    expect(secondRow.historySource).toBe('BaoStock');
    expect(secondRow.periods.daily.status).toBe('ready');
    expect(secondRow.periods.daily.barCount).toBe(baostockBars.length);
    expect(secondRow.periods.daily.close).toBe(baostockBars.at(-1)!.close);
    expect(secondRow.periods.daily.historyTail.map((point) => point.close))
      .toEqual(baostockBars.slice(-10).map((bar) => bar.close));
    expect(secondRow.strategyResults?.every((result) => result.status !== 'UNKNOWN')).toBe(true);
    expect(vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mock.calls
      .slice(callsBeforeSecondScan)
      .map(([request, , provider]) => `${request.code}:${provider}`)).toContain('510300:BaoStock');

    // Each provider keeps its own same-source cache record; the close-only Tencent record is never merged into BaoStock bars.
    const tencentAfter = values.get(tencentKey) as HistoryCacheRecord;
    expect(tencentAfter.parserVersion).toBe('tencent-kline-v2');
    expect(tencentAfter.bars.every((bar) => Object.keys(bar).sort().join(',') === 'close,date')).toBe(true);
    const baoRecord = values.get(historyCacheIdentityKey(cacheIdentity(target, 'BaoStock'))) as HistoryCacheRecord | undefined;
    expect(baoRecord).toEqual(expect.objectContaining({
      provider: 'BaoStock',
      parserVersion: 'baostock-rust-v2',
      historyComplete: true,
    }));
    expect(baoRecord!.bars.every((bar) =>
      Object.keys(bar).sort().join(',') === 'amount,close,date,high,low,open,volume')).toBe(true);
    expect(hasRequiredEtfProductionStrategyHistory(baoRecord!.bars, quoteContext)).toBe(true);
  });

  it('keeps a newly listed first-day ETF as an insufficient row instead of failing when providers return only today\'s open bar', async () => {
    const { values, repository } = fixture();
    const target = pool[0]!;
    const quoteTime = `${TRADING} 10:00:00（北京时间）`;
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(async () => ({
      validity: 'INSUFFICIENT',
      reason: '最新 K 线尚未收盘，且没有可用的已确认历史 K 线',
      interval: 'daily',
      sourceBars: [{ date: TRADING, open: 1, high: 1.01, low: 0.99, close: 1, volume: 100, amount: 1000 }],
    }) as never);
    const loadDailyHistory = vi.fn(async () => { throw new Error('Eastmoney TLS unavailable'); });
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: [target] })),
      loadInput: vi.fn(async () => { throw new Error('cold cohort scan must not use loadInput'); }),
      loadQuotes: vi.fn(async () => new Map([[`${target.exchange}:${target.code}`, {
        code: target.code,
        name: target.name,
        tradingDate: TRADING,
        quoteTime,
        source: '腾讯行情' as const,
      }]])),
      loadDailyHistory,
      getHistoryCacheRepository: () => repository,
      now: () => `${TRADING}T02:00:00.000Z`,
    };
    const progress: ManualEtfScanProgress[] = [];

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      (value) => progress.push(value),
      deps,
      emptyFilterConfig(),
    );
    const row = snapshot.rows[0]!;

    expect(row.tradingDate).toBe(TRADING);
    expect(row.quoteSource).toBe('腾讯行情');
    expect(['东方财富', 'BaoStock', '腾讯行情']).toContain(row.historySource);
    expect(row.issues).toEqual([]);
    expect(row.periods.daily.status).toBe('unavailable');
    expect(row.periods.daily.barCount).toBe(0);
    expect(row.periods.daily.reason).toBe('没有可用的历史 K 线');
    expect(row.strategyResults?.every((result) => result.status === 'UNKNOWN')).toBe(true);
    expect(progress.at(-1)).toEqual(expect.objectContaining({ failed: 0, cacheErrors: 0 }));
    // No confirmed bar exists yet, so an empty series must not be written to cache.
    expect(values.size).toBe(0);
  });
});

describe('manual ETF scan progress coalescing and performance statistics', () => {
  const pool = (count: number): ScanUniverseItem[] => Array.from({ length: count }, (_, index) => ({
    code: String(510000 + index),
    name: `ETF${index}`,
    exchange: 'SH',
    assetClass: 'unknown',
    marketScope: 'unknown',
    listingDate: 'unknown',
    instrumentStatus: 'unknown',
  }));

  it('coalesces per-ETF progress callbacks while keeping the first completion and final totals exact', async () => {
    const rows = pool(40);
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows })),
      loadInput: vi.fn(async (item) => input(item)),
    };
    const progress: ManualEtfScanProgress[] = [];
    const snapshot = await runManualEtfScan(new AbortController().signal, (value) => progress.push(value), deps);

    expect(snapshot.rows).toHaveLength(40);
    expect(snapshot.rows.map((row) => row.code)).toEqual(rows.map((row) => row.code));
    expect(progress[0]).toEqual(expect.objectContaining({ completed: 0, total: 40, failed: 0 }));
    expect(progress.some((value) => value.completed === 1)).toBe(true);
    expect(progress.length).toBeLessThan(40);
    expect(progress.at(-1)).toEqual(expect.objectContaining({ completed: 40, total: 40, failed: 0 }));
    for (let index = 1; index < progress.length; index += 1) {
      expect(progress[index].completed).toBeGreaterThan(progress[index - 1].completed);
    }
  });

  it('bounds progress callbacks by the minimum interval when completions are spread over time', async () => {
    const rows = pool(12);
    let clock = 0;
    Object.defineProperty(performance, 'now', { value: () => clock, configurable: true, writable: true });
    try {
      const deps: ManualEtfScanDependencies = {
        loadUniverse: vi.fn(async () => ({ rows })),
        loadInput: vi.fn(async (item) => {
          clock += 100;
          return input(item);
        }),
      };
      const progress: Array<{ completed: number; at: number }> = [];
      await runManualEtfScan(new AbortController().signal, (value) => progress.push({ completed: value.completed, at: clock }), deps);

      expect(progress[0]).toEqual({ completed: 0, at: 0 });
      expect(progress.at(-1)?.completed).toBe(12);
      // 13 state changes (initial + 12 items) are delivered as a bounded subset.
      expect(progress.length).toBeLessThan(13);
      expect(progress.length).toBeGreaterThanOrEqual(3);
      for (let index = 2; index < progress.length; index += 1) {
        const previous = progress[index - 1];
        const current = progress[index];
        if (previous.completed === 1 || current.completed === 12) continue;
        expect(current.at - previous.at).toBeGreaterThanOrEqual(250);
      }
    } finally {
      Reflect.deleteProperty(performance, 'now');
    }
  });

  it('reports opt-in stage and cache timings without changing scan results', async () => {
    const rows = pool(4);
    const baseInput = input(rows[0]);
    const tradingDate = baseInput.daily[baseInput.daily.length - 1].date;
    const values = new Map<string, unknown>();
    const driver: HistoryCacheDriver = {
      get: vi.fn(async (key: string) => values.get(key)),
      put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
      getMany: vi.fn(async (keys: readonly string[]) => {
        const found = new Map<string, unknown>();
        for (const key of keys) if (values.has(key)) found.set(key, values.get(key));
        return found;
      }),
    };
    const repository = createHistoryCacheRepository(driver);
    for (const item of rows) {
      await repository.save(createHistoryCacheRecord({
        identity: {
          assetType: 'etf', code: item.code, exchange: item.exchange,
          provider: 'eastmoney', adjustment: 'none', timeframe: '1d',
          schemaVersion: 1, parserVersion: 'eastmoney-kline-v2',
        },
        fetchedAt: `${tradingDate}T04:00:00.000Z`,
        bars: baseInput.daily,
      }));
    }
    const quote = {
      code: rows[0].code,
      name: rows[0].name,
      tradingDate,
      quoteTime: `${tradingDate} 14:59:00（北京时间）`,
      source: '腾讯行情' as const,
    };
    const run = async (onPerformance?: (value: ManualEtfScanPerformance) => void) => {
      const deps: ManualEtfScanDependencies = {
        loadUniverse: vi.fn(async () => ({ rows })),
        loadInput: vi.fn(async (item) => input(item)),
        loadQuote: vi.fn(async () => { throw new Error('prefetched quote must be used'); }),
        loadQuotes: vi.fn(async () => new Map(rows.map((item) => [
          `${item.exchange}:${item.code}`,
          { ...quote, code: item.code, name: item.name },
        ]))),
        loadDailyHistory: vi.fn(async () => { throw new Error('same-day fresh cache must not request history'); }),
        getHistoryCacheRepository: () => repository,
        now: () => `${tradingDate}T05:00:00.000Z`,
        ...(onPerformance ? { onPerformance } : {}),
      };
      const progress: ManualEtfScanProgress[] = [];
      const snapshot = await runManualEtfScan(
        new AbortController().signal,
        (value) => progress.push(value),
        deps,
        emptyFilterConfig(),
      );
      return { snapshot, progress };
    };

    const baseline = await run();
    let stats: ManualEtfScanPerformance | undefined;
    const measured = await run((value) => { stats = value; });

    const comparable = (rows: readonly typeof measured.snapshot.rows[number][]) =>
      JSON.stringify(rows.map((row) => ({ ...row, fetchedAt: undefined })));
    expect(comparable(measured.snapshot.rows)).toBe(comparable(baseline.snapshot.rows));
    expect(measured.snapshot.rows.every((row) => row.periods.daily.status === 'ready')).toBe(true);
    expect(measured.progress.at(-1)).toEqual(expect.objectContaining({
      completed: 4, total: 4, failed: 0, cacheHits: 4, cacheMisses: 0, cacheErrors: 0,
    }));
    expect(stats).toBeDefined();
    const performanceStats = stats!;
    expect(performanceStats.totalMs).toBeGreaterThanOrEqual(0);
    expect(performanceStats.universeMs).toBeGreaterThanOrEqual(0);
    expect(performanceStats.manifestMs).toBeGreaterThanOrEqual(0);
    expect(performanceStats.primaryPrefetchMs).toBeGreaterThanOrEqual(0);
    expect(performanceStats.itemsMs).toBeGreaterThanOrEqual(0);
    expect(performanceStats.phase2Ms).toBeGreaterThanOrEqual(0);
    expect(performanceStats.finalizeMs).toBeGreaterThanOrEqual(0);
    expect(performanceStats.progress.requested).toBe(5);
    expect(performanceStats.progress.emitted).toBeGreaterThanOrEqual(2);
    expect(performanceStats.progress.emitted).toBeLessThanOrEqual(performanceStats.progress.requested);
    expect(performanceStats.progress.requested - performanceStats.progress.emitted)
      .toBe(performanceStats.progress.coalesced);
    expect(performanceStats.progress.onProgressMs).toBeGreaterThanOrEqual(0);
    expect(performanceStats.cache.loadManifestCalls).toBe(1);
    expect(performanceStats.cache.loadManyCalls).toBe(1);
    expect(performanceStats.cache.loadManifestMs).toBeGreaterThanOrEqual(0);
    expect(performanceStats.cache.loadManyMs).toBeGreaterThanOrEqual(0);
    expect(performanceStats.cache.saveCalls).toBe(0);
    expect(performanceStats.cache.loadCalls).toBe(0);
  });
});
