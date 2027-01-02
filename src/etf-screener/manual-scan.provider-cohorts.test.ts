import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHistoryCacheRecord, type HistoryCacheRecord } from './history';
import { runManualEtfScan, type ManualEtfScanDependencies, type ManualEtfScanProgress } from './manual-scan';
import { createHistoryCacheRepository, type HistoryCacheDriver } from './history-cache-storage';
import type { ScanUniverseItem } from './official-scan-universe';
import { defaultFilterConfig, emptyFilterConfig } from './presets';
import { RPS_STRATEGY_ID } from './types';
import { MA_VOLUME_STRATEGY_ID } from './sequoia-strategies';
import { eastmoneyEtfScanQuoteKey } from './eastmoney-scan-source';
import { fetchNoAdjustTechnicalHistoryFromProvider } from '../market-data';
import {
  COLD_HISTORY_PROVIDERS,
  assignColdHistoryCohorts,
  rankFallbackProviders,
  type ColdHistoryItem,
  type ProviderCoverage,
} from './provider-cohorts';

vi.mock('../market-data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../market-data')>();
  return { ...actual, fetchNoAdjustTechnicalHistoryFromProvider: vi.fn() };
});

/** Process-local provider outages intentionally survive scans; expire them between isolated tests, including the process-lifetime BaoStock blacklist circuit. */
afterEach(async () => {
  const futureNow = Number.POSITIVE_INFINITY;
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(futureNow);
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
});

const TRADING_DATE = '2026-12-14';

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

function item(code: string, exchange: 'SH' | 'SZ', assetClass: 'stock' | 'bond' = 'stock'): ScanUniverseItem {
  return { code, name: code + 'ETF', exchange, assetClass, marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown' };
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
  const sourceBars = bars.map((bar) => ({ date: bar.date, close: bar.close }));
  return {
    validity: 'VALID',
    series: {
      interval: 'daily', asOfDate: bars[bars.length - 1]?.date ?? TRADING_DATE,
      bars: bars.map((bar) => ({ date: bar.date, close: bar.close })),
      excludedInProgressBar: false, source: provider,
    },
    sourceBars,
  } as never;
}

interface CompleteTestBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  amount: number;
}

function completeTestBar(date: string, close: number): CompleteTestBar {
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

function completeTestBars(bars: Array<{ date: string; close: number }>): CompleteTestBar[] {
  return bars.map((bar) => completeTestBar(bar.date, bar.close));
}

function completeProviderResult(provider: string, bars: Array<{ date: string; close: number }>) {
  const sourceBars = completeTestBars(bars);
  return {
    validity: 'VALID',
    series: {
      interval: 'daily',
      asOfDate: bars[bars.length - 1]?.date ?? TRADING_DATE,
      bars: bars.map((bar) => ({ date: bar.date, close: bar.close })),
      excludedInProgressBar: false,
      source: provider,
    },
    sourceBars,
  } as never;
}

describe('cold provider cohorts', () => {
  beforeEach(() => { vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset(); });

  it('assigns every cold ETF to exactly one provider and keeps cohorts disjoint', () => {
    const items: ColdHistoryItem[] = [
      { key: 'SH:510300', exchange: 'SH', assetClass: 'stock' },
      { key: 'SH:510500', exchange: 'SH', assetClass: 'stock' },
      { key: 'SZ:159915', exchange: 'SZ', assetClass: 'stock' },
      { key: 'SZ:159916', exchange: 'SZ', assetClass: 'stock' },
      { key: 'SH:511000', exchange: 'SH', assetClass: 'bond' },
      { key: 'SZ:159917', exchange: 'SZ', assetClass: 'bond' },
    ];
    const assignment = assignColdHistoryCohorts(items, COLD_HISTORY_PROVIDERS);
    expect(assignment.size).toBe(items.length);
    expect(new Set(assignment.keys()).size).toBe(items.length);
    for (const provider of COLD_HISTORY_PROVIDERS) {
      expect([...assignment.values()].filter((value) => value === provider).length).toBe(2);
    }
    expect(assignColdHistoryCohorts(items, COLD_HISTORY_PROVIDERS)).toEqual(assignment);
  });

  it('honours a preferred provider and ranks untried providers by measured coverage', () => {
    const assignment = assignColdHistoryCohorts([
      { key: 'SH:510300', exchange: 'SH', assetClass: 'stock', preferredProvider: '东方财富' },
      { key: 'SZ:159915', exchange: 'SZ', assetClass: 'stock' },
    ], COLD_HISTORY_PROVIDERS);
    expect(assignment.get('SH:510300')).toBe('东方财富');
    const coverage: ProviderCoverage[] = [
      { provider: '东方财富', assigned: 10, valid: 8, sufficient: 4 },
      { provider: 'BaoStock', assigned: 10, valid: 9, sufficient: 3 },
      { provider: '腾讯行情', assigned: 10, valid: 7, sufficient: 1 },
    ];
    expect(rankFallbackProviders(coverage, ['东方财富'], COLD_HISTORY_PROVIDERS)[0]).toBe('BaoStock');
    expect(rankFallbackProviders(coverage, ['东方财富', 'BaoStock'], COLD_HISTORY_PROVIDERS)).toEqual(['腾讯行情']);
    expect(rankFallbackProviders(coverage, COLD_HISTORY_PROVIDERS, COLD_HISTORY_PROVIDERS)).toEqual([]);
  });

  it('starts exactly one provider per cold ETF in the first round and never repeats a successful ETF', async () => {
    const items = [
      item('510300', 'SH'), item('159915', 'SZ'), item('511000', 'SH', 'bond'),
      item('159916', 'SZ'), item('512000', 'SH'), item('159917', 'SZ', 'bond'),
    ];
    const assignment = assignColdHistoryCohorts(
      items.map((target) => ({ key: `${target.exchange}:${target.code}`, exchange: target.exchange, assetClass: target.assetClass })),
      COLD_HISTORY_PROVIDERS,
    );
    const { repository } = repositoryFixture();
    const deep = completeTestBars(weekdaysEnding(TRADING_DATE, 2400));
    const callsByCode = new Map<string, string[]>();
    const record = (code: string, provider: string) => {
      const calls = callsByCode.get(code) ?? [];
      calls.push(provider);
      callsByCode.set(code, calls);
    };
    const loadDailyHistory = vi.fn(async (target: ScanUniverseItem) => {
      record(target.code, '东方财富');
      return deep;
    });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (request, _quote, provider) => {
        record(request.code, provider);
        return completeProviderResult(provider, deep);
      },
    );
    const progress: ManualEtfScanProgress[] = [];
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      (value) => progress.push(value),
      dependencies(repository, items, loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(snapshot.rows).toHaveLength(items.length);
    const lastDiagnostics = progress.at(-1)?.providerDiagnostics;
    expect(lastDiagnostics).toBeDefined();
    for (const provider of COLD_HISTORY_PROVIDERS) {
      const assigned = [...assignment.values()].filter((value) => value === provider).length;
      expect(lastDiagnostics?.[provider]).toMatchObject({
        firstRoundAssigned: assigned,
        firstRoundValid: assigned,
        firstRoundSufficient: assigned,
      });
    }
    for (const target of items) {
      const calls = callsByCode.get(target.code) ?? [];
      expect(calls).toHaveLength(1);
      expect(calls[0]).toBe(assignment.get(`${target.exchange}:${target.code}`));
    }
  });

  it('keeps a continuous 4-worker queue for fully cold scans instead of stalling on chunk boundaries', async () => {
    const items = Array.from({ length: 40 }, (_, index) => item(String(510300 + index), 'SH'));
    const assignment = assignColdHistoryCohorts(
      items.map((target) => ({ key: `${target.exchange}:${target.code}`, exchange: target.exchange, assetClass: target.assetClass })),
      COLD_HISTORY_PROVIDERS,
    );
    const slowItem = items.find((target) => assignment.get(`SH:${target.code}`) === 'BaoStock');
    expect(slowItem).toBeDefined();
    expect(items.indexOf(slowItem!)).toBeLessThan(32);
    const { repository } = repositoryFixture();
    const deep = completeTestBars(weekdaysEnding(TRADING_DATE, 2400));
    const started = new Set<string>();
    let active = 0;
    let maxActive = 0;
    const enter = (code: string) => {
      started.add(code);
      active += 1;
      if (active > maxActive) maxActive = active;
    };
    const leave = () => { active -= 1; };
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((resolve) => { releaseSlow = resolve; });
    const loadDailyHistory = vi.fn(async (target: ScanUniverseItem) => {
      enter(target.code);
      try { return deep; } finally { leave(); }
    });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (request, _quote, provider) => {
        enter(request.code);
        try {
          if (request.code === slowItem!.code) await slowGate;
          return completeProviderResult(provider, deep);
        } finally { leave(); }
      },
    );

    const scanPromise = runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, items, loadDailyHistory),
      defaultFilterConfig(),
    );
    let laterStarted = false;
    try {
      const slowDeadline = Date.now() + 500;
      while (!started.has(slowItem!.code)) {
        if (Date.now() > slowDeadline) throw new Error('slow BaoStock request did not start');
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      const laterItem = items[39];
      const laterDeadline = Date.now() + 250;
      while (Date.now() < laterDeadline) {
        if (started.has(laterItem.code)) { laterStarted = true; break; }
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
    } finally {
      releaseSlow();
    }

    const snapshot = await scanPromise;
    expect(laterStarted).toBe(true);
    expect(maxActive).toBeLessThanOrEqual(4);
    expect(snapshot.rows).toHaveLength(items.length);
    for (const [index, target] of items.entries()) {
      expect(snapshot.rows[index].historySource).toBe(assignment.get(`SH:${target.code}`));
      expect(snapshot.rows[index].periods.daily.status).toBe('ready');
    }
  });

  it('caps Phase 2 fallback retries at 8 workers while keeping Phase 1 at 4 and one provider per ETF', async () => {
    const items = Array.from({ length: 12 }, (_, index) => item(String(510300 + index), 'SH'));
    const { values, repository } = repositoryFixture();
    const deep = completeTestBars(weekdaysEnding(TRADING_DATE, 2400));
    const callsByCode = new Map<string, string[]>();
    const activeProvidersByCode = new Map<string, number>();
    let sameCodeConcurrency = 0;
    let activePhase1 = 0;
    let maxPhase1 = 0;
    let activePhase2 = 0;
    let maxPhase2 = 0;
    let releasePhase1!: () => void;
    const phase1Gate = new Promise<void>((resolve) => { releasePhase1 = resolve; });
    let releasePhase2!: () => void;
    const phase2Gate = new Promise<void>((resolve) => { releasePhase2 = resolve; });

    const enter = async (code: string, provider: string): Promise<'phase1' | 'phase2'> => {
      const calls = callsByCode.get(code) ?? [];
      const phase = calls.length === 0 ? 'phase1' : 'phase2';
      if (calls.includes(provider)) throw new Error(`provider repeated for ${code}: ${provider}`);
      calls.push(provider);
      callsByCode.set(code, calls);
      const activeForCode = activeProvidersByCode.get(code) ?? 0;
      if (activeForCode > 0) sameCodeConcurrency += 1;
      activeProvidersByCode.set(code, activeForCode + 1);
      if (phase === 'phase1') {
        activePhase1 += 1;
        maxPhase1 = Math.max(maxPhase1, activePhase1);
        if (activePhase1 === 4) releasePhase1();
      } else {
        activePhase2 += 1;
        maxPhase2 = Math.max(maxPhase2, activePhase2);
      }
      try {
        if (phase === 'phase1') await phase1Gate;
        else await phase2Gate;
        return phase;
      } finally {
        if (phase === 'phase1') activePhase1 -= 1;
        else activePhase2 -= 1;
        activeProvidersByCode.set(code, (activeProvidersByCode.get(code) ?? 1) - 1);
      }
    };

    const loadDailyHistory = vi.fn(async (target: ScanUniverseItem) => {
      const phase = await enter(target.code, '东方财富');
      if (phase === 'phase1') throw new Error('东方财富行情 HTTP 503');
      return deep;
    });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (request, _quote, provider) => {
        const phase = await enter(request.code, provider);
        if (phase === 'phase1') throw new Error(`${provider} HTTP 503`);
        return completeProviderResult(provider, deep);
      },
    );

    const progress: ManualEtfScanProgress[] = [];
    const scanPromise = runManualEtfScan(
      new AbortController().signal,
      (value) => progress.push(value),
      dependencies(repository, items, loadDailyHistory),
      defaultFilterConfig(),
    );
    try {
      const deadline = Date.now() + 1000;
      while (activePhase2 < 8 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
    } finally {
      releasePhase2();
    }
    const snapshot = await scanPromise;

    expect(maxPhase1).toBeLessThanOrEqual(4);
    expect(maxPhase2).toBe(8);
    expect(sameCodeConcurrency).toBe(0);
    expect(callsByCode.size).toBe(12);
    expect([...callsByCode.values()].every((calls) => calls.length === 2 && calls[0] !== calls[1])).toBe(true);
    expect(snapshot.rows.map((row) => row.code)).toEqual(items.map((target) => target.code));
    for (const [index, target] of items.entries()) {
      const calls = callsByCode.get(target.code)!;
      expect(snapshot.rows[index].historySource).toBe(calls[1]);
      expect(snapshot.rows[index].periods.daily.status).toBe('ready');
    }
    expect(values.size).toBe(12);
    const expectedCacheProviders = [...callsByCode.values()]
      .map((calls) => (calls[1] === '东方财富' ? 'eastmoney' : calls[1]))
      .sort();
    expect([...values.values()].map((record) => (record as HistoryCacheRecord).provider).sort())
      .toEqual(expectedCacheProviders);
    const lastDiagnostics = progress.at(-1)?.providerDiagnostics;
    for (const provider of COLD_HISTORY_PROVIDERS) {
      expect(lastDiagnostics?.[provider]).toMatchObject({
        firstRoundAssigned: 4,
        firstRoundValid: 0,
        firstRoundSufficient: 0,
      });
    }
  });

  it('retries a failed cold ETF with one fallback provider at a time and never races the same ETF', async () => {
    const target = item('510300', 'SH');
    const { repository } = repositoryFixture();
    const deep = completeTestBars(weekdaysEnding(TRADING_DATE, 2400));
    const calls: string[] = [];
    let active = 0;
    const enter = (provider: string) => {
      active += 1;
      expect(active).toBe(1);
      calls.push(provider);
    };
    const leave = () => { active -= 1; };
    const loadDailyHistory = vi.fn(async () => {
      enter('东方财富');
      try { throw new Error('Eastmoney cold failure'); } finally { leave(); }
    });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        enter(provider);
        try { return completeProviderResult(provider, deep); } finally { leave(); }
      },
    );
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, [target], loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(calls[0]).toBe('东方财富');
    expect(calls).toHaveLength(2);
    expect(['BaoStock', '腾讯行情']).toContain(calls[1]);
    expect(snapshot.rows[0].historySource).toBe(calls[1]);
  });

  it('fails fast on an unavailable Eastmoney TLS backend and falls back to one measured provider', async () => {
    const target = item('510300', 'SH');
    const { repository } = repositoryFixture();
    const deep = completeTestBars(weekdaysEnding(TRADING_DATE, 2400));
    const fallbackProviders: string[] = [];
    const loadDailyHistory = vi.fn(async () => {
      throw new Error('请求失败：EASTMONEY_TLS_BACKEND_UNAVAILABLE: no OpenSSL-compatible curl.exe installed');
    });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        fallbackProviders.push(provider);
        return completeProviderResult(provider, deep);
      },
    );

    const progress: ManualEtfScanProgress[] = [];
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      (value) => progress.push(value),
      dependencies(repository, [target], loadDailyHistory),
      defaultFilterConfig(),
    );

    // The cold cohort starts with Eastmoney; deterministic TLS capability failure
    // is not retried. Coverage ranking then selects BaoStock before Tencent on a tie.
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(fallbackProviders).toEqual(['BaoStock']);
    expect(snapshot.rows[0].historySource).toBe('BaoStock');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    // These are first-round metrics: the later BaoStock success must not inflate
    // BaoStock's firstRoundAssigned / valid / sufficient counters.
    expect(progress.at(-1)?.providerDiagnostics).toMatchObject({
      '东方财富': { firstRoundAssigned: 1, firstRoundValid: 0, firstRoundSufficient: 0 },
      BaoStock: { firstRoundAssigned: 0, firstRoundValid: 0, firstRoundSufficient: 0 },
      '腾讯行情': { firstRoundAssigned: 0, firstRoundValid: 0, firstRoundSufficient: 0 },
    });
  });

  it('keeps the deepest single-provider series when every provider is insufficient', async () => {
    const target = item('510300', 'SH');
    const { repository } = repositoryFixture();
    const depths: Record<string, number> = { '东方财富': 300, BaoStock: 450, 腾讯行情: 600 };
    const loadDailyHistory = vi.fn(async () => weekdaysEnding(TRADING_DATE, depths['东方财富']));
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => providerResult(provider, weekdaysEnding(TRADING_DATE, depths[provider])),
    );
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, [target], loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(snapshot.rows[0].historySource).toBe('腾讯行情');
    expect(snapshot.rows[0].periods.daily.barCount).toBe(600);
    expect(snapshot.rows[0].periods.monthly.status).toBe('insufficient_history');
  });

  it('does not use Baidu or splice a second source into a provider series', async () => {
    const target = item('510300', 'SH');
    const { repository } = repositoryFixture();
    const deep = weekdaysEnding(TRADING_DATE, 2400);
    const loadDailyHistory = vi.fn(async () => deep);
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => providerResult(provider, deep),
    );
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, [target], loadDailyHistory),
      defaultFilterConfig(),
    );
    expect(['东方财富', 'BaoStock', '腾讯行情']).toContain(snapshot.rows[0].historySource);
    expect(snapshot.rows[0].historySource).not.toBe('百度行情');
  });

  it('preserves BaoStock OHLCV from the same confirmed provider series without cross-provider splicing', async () => {
    const target = item('510300', 'SH');
    const { values, repository } = repositoryFixture();
    const deep = weekdaysEnding(TRADING_DATE, 2400).map((bar, index, bars) => ({
      ...bar,
      // A same-source breakout bar; keep normalized and raw closes identical.
      ...(index === bars.length - 1 ? { close: bar.close + 0.5 } : {}),
    }));
    const sourceBars = deep.map((bar) => ({
      date: bar.date,
      open: bar.close - 0.05,
      high: bar.close + 0.1,
      low: bar.close - 0.1,
      close: bar.close,
      volume: 1000,
      amount: 150_000_000,
    }));
    const loadDailyHistory = vi.fn(async () => { throw new Error('Eastmoney cold failure'); });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        if (provider === '腾讯行情') throw new Error('Tencent history unavailable in this fixture');
        return {
          validity: 'VALID',
          series: {
            interval: 'daily',
            asOfDate: deep[deep.length - 1]?.date ?? TRADING_DATE,
            bars: deep.map((bar) => ({ date: bar.date, close: bar.close })),
            excludedInProgressBar: false,
            source: provider,
          },
          sourceBars,
        } as never;
      },
    );
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, [target], loadDailyHistory),
      defaultFilterConfig(),
    );
    expect(snapshot.rows).toHaveLength(1);
    expect(snapshot.rows[0].historySource).toBe('BaoStock');
    expect(snapshot.rows[0].strategyResults).toEqual([
      { strategyId: 'sequoia-ma-volume', assetType: 'etf', status: 'NO_MATCH' },
      { strategyId: 'sequoia-turtle-trade', assetType: 'etf', status: 'MATCH' },
      { strategyId: 'sequoia-high-tight-flag', assetType: 'etf', status: 'NO_MATCH' },
      { strategyId: 'ma-alignment', assetType: 'etf', status: 'MATCH' },
    ]);
    const records = [...values.values()] as HistoryCacheRecord[];
    const fallbackRecords = records.filter((record) => record.provider === 'BaoStock');
    expect(fallbackRecords.length).toBeGreaterThan(0);
    for (const record of fallbackRecords) {
      for (const bar of record.bars) {
        expect(Object.keys(bar).sort()).toEqual(['amount', 'close', 'date', 'high', 'low', 'open', 'volume']);
        expect(bar.amount).toBe(150_000_000);
      }
    }
    expect(fallbackRecords.every((record) => record.parserVersion === 'baostock-rust-v2')).toBe(true);
  });

  it('keeps a legacy close-only Tencent fallback close-only in cache and never fabricates OHLCV strategy matches', async () => {
    const target = item('510300', 'SH');
    const { values, repository } = repositoryFixture();
    const deep = weekdaysEnding(TRADING_DATE, 2400);
    const loadDailyHistory = vi.fn(async () => { throw new Error('Eastmoney cold failure'); });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        if (provider === 'BaoStock') throw new Error('BaoStock unavailable in this fixture');
        if (provider === '腾讯行情') return providerResult('腾讯行情', deep);
        throw new Error('Unexpected fallback provider: ' + provider);
      },
    );

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, [target], loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(snapshot.rows).toHaveLength(1);
    const row = snapshot.rows[0];
    expect(row.historySource).toBe('腾讯行情');
    expect(row.strategyResults).toEqual([
      expect.objectContaining({
        strategyId: 'sequoia-ma-volume',
        assetType: 'etf',
        status: 'UNKNOWN',
        reason: expect.stringContaining('MISSING_FIELD'),
      }),
      expect.objectContaining({
        strategyId: 'sequoia-turtle-trade',
        assetType: 'etf',
        status: 'UNKNOWN',
        reason: expect.stringContaining('MISSING_FIELD'),
      }),
      expect.objectContaining({
        strategyId: 'sequoia-high-tight-flag',
        assetType: 'etf',
        status: 'UNKNOWN',
        reason: expect.stringContaining('MISSING_FIELD'),
      }),
      // The close-based MA alignment rule needs only close and stays judgeable.
      { strategyId: 'ma-alignment', assetType: 'etf', status: 'NO_MATCH' },
    ]);

    const records = [...values.values()] as HistoryCacheRecord[];
    const tencentRecords = records.filter((record) => record.provider === '腾讯行情');
    expect(tencentRecords.length).toBeGreaterThan(0);
    expect(tencentRecords.every((record) => record.parserVersion === 'tencent-kline-v2')).toBe(true);
    for (const record of tencentRecords) {
      for (const bar of record.bars) {
        expect(Object.keys(bar).sort()).toEqual(['close', 'date']);
        expect(bar.open).toBeUndefined();
        expect(bar.high).toBeUndefined();
        expect(bar.low).toBeUndefined();
        expect(bar.volume).toBeUndefined();
        expect(bar.amount).toBeUndefined();
      }
    }
  });

  it('keeps Tencent OHLCV through cache and evaluates strategy readiness when all six fields are present', async () => {
    const target = item('510300', 'SH');
    const { values, repository } = repositoryFixture();
    const deep = weekdaysEnding(TRADING_DATE, 2400).map((bar, index, bars) => ({
      ...bar,
      ...(index === bars.length - 1 ? { close: bar.close + 0.5 } : {}),
    }));
    const sourceBars = deep.map((bar) => ({
      date: bar.date,
      open: bar.close - 0.05,
      high: bar.close + 0.1,
      low: bar.close - 0.1,
      close: bar.close,
      volume: 1000,
      amount: 150_000_000,
    }));
    const loadDailyHistory = vi.fn(async () => { throw new Error('Eastmoney cold failure'); });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        if (provider === 'BaoStock') throw new Error('BaoStock unavailable in this fixture');
        if (provider === '腾讯行情') {
          return {
            validity: 'VALID',
            series: {
              interval: 'daily',
              asOfDate: deep[deep.length - 1]?.date ?? TRADING_DATE,
              bars: deep.map((bar) => ({ date: bar.date, close: bar.close })),
              excludedInProgressBar: false,
              source: provider,
            },
            sourceBars,
          } as never;
        }
        throw new Error('Unexpected fallback provider: ' + provider);
      },
    );

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, [target], loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(snapshot.rows).toHaveLength(1);
    expect(snapshot.rows[0].historySource).toBe('腾讯行情');
    expect(snapshot.rows[0].strategyResults).toEqual([
      { strategyId: 'sequoia-ma-volume', assetType: 'etf', status: 'NO_MATCH' },
      { strategyId: 'sequoia-turtle-trade', assetType: 'etf', status: 'MATCH' },
      { strategyId: 'sequoia-high-tight-flag', assetType: 'etf', status: 'NO_MATCH' },
      { strategyId: 'ma-alignment', assetType: 'etf', status: 'MATCH' },
    ]);
    const records = [...values.values()] as HistoryCacheRecord[];
    const tencentRecords = records.filter((record) => record.provider === '腾讯行情');
    expect(tencentRecords.length).toBeGreaterThan(0);
    expect(tencentRecords.every((record) => record.parserVersion === 'tencent-kline-v2')).toBe(true);
    for (const record of tencentRecords) {
      for (const bar of record.bars) {
        expect(Object.keys(bar).sort()).toEqual(['amount', 'close', 'date', 'high', 'low', 'open', 'volume']);
        expect(bar.amount).toBe(150_000_000);
      }
    }
  });

  it('drops partial same-source OHLCV to close-only so strategies stay MISSING_FIELD', async () => {
    const target = item('510300', 'SH');
    const { values, repository } = repositoryFixture();
    const deep = weekdaysEnding(TRADING_DATE, 2400);
    const loadDailyHistory = vi.fn(async () => { throw new Error('Eastmoney cold failure'); });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        if (provider === 'BaoStock') throw new Error('BaoStock unavailable in this fixture');
        if (provider === '腾讯行情') {
          return {
            validity: 'VALID',
            series: {
              interval: 'daily',
              asOfDate: deep[deep.length - 1]?.date ?? TRADING_DATE,
              bars: deep.map((bar) => ({ date: bar.date, close: bar.close })),
              excludedInProgressBar: false,
              source: provider,
            },
            // Only open is present: a malformed partial provider record must not be published as OHLCV.
            sourceBars: deep.map((bar) => ({ date: bar.date, close: bar.close, open: bar.close - 0.05 })),
          } as never;
        }
        throw new Error('Unexpected fallback provider: ' + provider);
      },
    );

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, [target], loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(snapshot.rows).toHaveLength(1);
    expect(snapshot.rows[0].historySource).toBe('腾讯行情');
    // MA alignment needs only close, so partial/close-only rows keep it judgeable
    // while the OHLCV-dependent strategies stay UNKNOWN MISSING_FIELD.
    const closeOnlyStrategies = snapshot.rows[0].strategyResults?.filter((result) => result.strategyId !== 'ma-alignment') ?? [];
    expect(closeOnlyStrategies.every((result) => result.status === 'UNKNOWN')).toBe(true);
    expect(closeOnlyStrategies.every((result) => result.reason?.includes('MISSING_FIELD'))).toBe(true);
    expect(snapshot.rows[0].strategyResults?.find((result) => result.strategyId === 'ma-alignment'))
      .toEqual({ strategyId: 'ma-alignment', assetType: 'etf', status: 'NO_MATCH' });
    const tencentRecords = ([...values.values()] as HistoryCacheRecord[]).filter((record) => record.provider === '腾讯行情');
    expect(tencentRecords.length).toBeGreaterThan(0);
    for (const record of tencentRecords) {
      for (const bar of record.bars) expect(Object.keys(bar).sort()).toEqual(['close', 'date']);
    }
  });

  it('does not reuse tencent-kline-v1 cache under v2 and keeps the old record untouched', async () => {
    const target = item('510300', 'SH');
    const { values, repository } = repositoryFixture();
    await repository.save(createHistoryCacheRecord({
      identity: {
        assetType: 'etf', code: target.code, exchange: target.exchange,
        provider: '腾讯行情', adjustment: 'none', timeframe: '1d',
        schemaVersion: 1, parserVersion: 'tencent-kline-v1',
      },
      fetchedAt: '2026-12-11T08:00:00.000Z',
      bars: weekdaysEnding('2026-12-11', 2400),
      lastSuccessfulProbeAt: '2026-12-14T07:59:00.000Z',
      lastSuccessfulProbeTradingDate: TRADING_DATE,
    }));
    const v1Key = [...values.keys()][0]!;
    const v1Snapshot = structuredClone(values.get(v1Key));
    const fresh = weekdaysEnding(TRADING_DATE, 2400);
    const sourceBars = fresh.map((bar) => ({
      date: bar.date,
      open: bar.close - 0.05,
      high: bar.close + 0.1,
      low: bar.close - 0.1,
      close: bar.close,
      volume: 1000,
      amount: 150_000_000,
    }));
    const loadDailyHistory = vi.fn(async () => { throw new Error('Eastmoney cold failure'); });
    const providerCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        providerCalls.push(provider);
        if (provider === 'BaoStock') throw new Error('BaoStock unavailable in this fixture');
        if (provider === '腾讯行情') {
          return {
            validity: 'VALID',
            series: {
              interval: 'daily',
              asOfDate: fresh[fresh.length - 1]?.date ?? TRADING_DATE,
              bars: fresh.map((bar) => ({ date: bar.date, close: bar.close })),
              excludedInProgressBar: false,
              source: provider,
            },
            sourceBars,
          } as never;
        }
        throw new Error('Unexpected fallback provider: ' + provider);
      },
    );

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, [target], loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(snapshot.rows[0].historySource).toBe('腾讯行情');
    expect(providerCalls).toContain('腾讯行情');
    expect(values.get(v1Key)).toEqual(v1Snapshot);
    const v2Record = [...values.values()].find(
      (value) => (value as HistoryCacheRecord).parserVersion === 'tencent-kline-v2',
    ) as HistoryCacheRecord | undefined;
    expect(v2Record).toBeDefined();
    expect(v2Record!.provider).toBe('腾讯行情');
    expect(v2Record!.bars.every((bar) => bar.open !== undefined && bar.amount !== undefined)).toBe(true);
  });

  it('retries a MACD-sufficient Tencent cold cohort when BaoStock can supply the required OHLCV', async () => {
    const items = ['510300', '510500', '510700'].map((code) => item(code, 'SH'));
    const assignment = assignColdHistoryCohorts(
      items.map((target) => ({
        key: `${target.exchange}:${target.code}`,
        exchange: target.exchange,
        assetClass: target.assetClass,
      })),
      COLD_HISTORY_PROVIDERS,
    );
    expect(assignment.get('SH:510700')).toBe('腾讯行情');

    const deep = weekdaysEnding(TRADING_DATE, 2400);
    const sourceBars = deep.map((bar) => ({
      date: bar.date,
      open: bar.close - 0.05,
      high: bar.close + 0.1,
      low: bar.close - 0.1,
      close: bar.close,
      volume: 1000,
      amount: 150_000_000,
    }));
    const loadDailyHistory = vi.fn(async (target: ScanUniverseItem) => {
      if (target.code === '510300') throw new Error('Eastmoney cold failure');
      throw new Error('Unexpected Eastmoney request: ' + target.code);
    });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        if (provider === '腾讯行情') return providerResult('腾讯行情', deep);
        if (provider === 'BaoStock') {
          return {
            validity: 'VALID',
            series: {
              interval: 'daily',
              asOfDate: deep[deep.length - 1]?.date ?? TRADING_DATE,
              bars: deep.map((bar) => ({ date: bar.date, close: bar.close })),
              excludedInProgressBar: false,
              source: provider,
            },
            sourceBars,
          } as never;
        }
        throw new Error('Unexpected fallback provider: ' + provider);
      },
    );

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repositoryFixture().repository, items, loadDailyHistory),
      defaultFilterConfig(),
    );

    const tencentAssignedRow = snapshot.rows.find((row) => row.code === '510700');
    expect(tencentAssignedRow?.historySource).toBe('BaoStock');
    expect(tencentAssignedRow?.strategyResults).toEqual([
      expect.objectContaining({ strategyId: 'sequoia-ma-volume', status: expect.not.stringMatching(/^UNKNOWN$/) }),
      expect.objectContaining({ strategyId: 'sequoia-turtle-trade', status: expect.not.stringMatching(/^UNKNOWN$/) }),
      expect.objectContaining({ strategyId: 'sequoia-high-tight-flag', status: expect.not.stringMatching(/^UNKNOWN$/) }),
      expect.objectContaining({ strategyId: 'ma-alignment', status: expect.not.stringMatching(/^UNKNOWN$/) }),
    ]);
    expect(vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mock.calls.some(
      ([request, _quote, provider]) => request.code === '510700' && provider === 'BaoStock',
    )).toBe(true);
  });
});

const BLACKLIST_MESSAGE = 'BAOSTOCK_BLACKLISTED: 10001011 黑名单用户，请与管理员联系';

/** One SH/stock stratum, so cold cohorts rotate Eastmoney -> BaoStock -> Tencent. */
function coldStratum(): ScanUniverseItem[] {
  return ['510300', '510500', '510700', '510900', '511100', '511300', '511500', '511700', '511900']
    .map((code) => item(code, 'SH'));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('scan-level provider circuit breaker', () => {
  beforeEach(() => { vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset(); });

  it('trips one scan-level BaoStock circuit on BAOSTOCK_BLACKLISTED and keeps Tencent filling gaps', async () => {
    const items = coldStratum();
    const { values, repository } = repositoryFixture();
    const deep = weekdaysEnding(TRADING_DATE, 2400);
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
    const config = defaultFilterConfig();
    const configBefore = structuredClone(config);

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, items, loadDailyHistory),
      config,
    );

    // Only the first concurrent batch may reach BaoStock; later securities are
    // blocked by the shared circuit instead of logging in again.
    expect(baostockCalls.length).toBeGreaterThanOrEqual(1);
    expect(baostockCalls.length).toBeLessThanOrEqual(2);
    expect(baostockCalls).not.toContain('511500');

    // Tencent still fills every gap, one provider per series, no splicing.
    expect(snapshot.rows).toHaveLength(items.length);
    for (const row of snapshot.rows) {
      expect(row.historySource).toBe('腾讯行情');
      expect(row.periods.daily.barCount).toBe(deep.length);
    }

    // Runtime-only: FilterConfig and persisted history caches stay untouched,
    // and no partial BaoStock series is written.
    expect(config).toEqual(configBefore);
    const records = [...values.values()] as HistoryCacheRecord[];
    expect(records.length).toBeGreaterThan(0);
    expect(records.some((record) => record.provider === 'BaoStock')).toBe(false);
  });

  it('lets in-flight BaoStock requests finish and skips every queued one once the circuit trips', async () => {
    const items = coldStratum();
    const { repository } = repositoryFixture();
    const deep = weekdaysEnding(TRADING_DATE, 2400);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let notifyBaoStock!: () => void;
    const firstBaoStockCall = new Promise<void>((resolve) => { notifyBaoStock = resolve; });
    const baostockCalls: string[] = [];
    const loadDailyHistory = vi.fn(async () => {
      await gate;
      await delay(5);
      throw new Error('Eastmoney cold failure');
    });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (request, _quote, provider) => {
        if (provider === 'BaoStock') {
          baostockCalls.push(request.code);
          notifyBaoStock();
          await gate;
          // The trip lands while this request is in flight; it must end safely.
          throw new Error(BLACKLIST_MESSAGE);
        }
        await gate;
        await delay(5);
        return providerResult(provider, deep);
      },
    );

    const progress: ManualEtfScanProgress[] = [];
    const scan = runManualEtfScan(
      new AbortController().signal,
      (value) => progress.push(value),
      dependencies(repository, items, loadDailyHistory),
      defaultFilterConfig(),
    );
    await firstBaoStockCall;
    release();
    const snapshot = await scan;

    // The gated request finished; every later BaoStock-assigned security was
    // rejected by the circuit before reaching the provider.
    expect(baostockCalls).toHaveLength(1);
    expect(snapshot.rows).toHaveLength(items.length);
    for (const row of snapshot.rows) expect(row.historySource).toBe('腾讯行情');
    expect(progress.at(-1)?.providerDiagnostics?.BaoStock.attempts).toBe(1);
  });

  it('keeps normal retry semantics when BaoStock times out instead of tripping the circuit', async () => {
    const items = [item('510300', 'SH'), item('510500', 'SH')];
    const { repository } = repositoryFixture();
    const deep = weekdaysEnding(TRADING_DATE, 2400);
    let baostockCalls = 0;
    const loadDailyHistory = vi.fn(async () => { throw new Error('Eastmoney cold failure'); });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        if (provider === 'BaoStock') {
          baostockCalls += 1;
          if (baostockCalls === 1) throw new Error('BaoStock 增量请求超时');
          return providerResult('BaoStock', deep);
        }
        return providerResult(provider, deep);
      },
    );

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, items, loadDailyHistory),
      defaultFilterConfig(),
    );

    // The timed-out first attempt did not open the account circuit: the later
    // fallback round was still allowed to ask BaoStock again.
    expect(baostockCalls).toBe(2);
    expect(snapshot.rows[0].historySource).toBe('BaoStock');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
  });

  it('does not trip the circuit when one security series is invalid', async () => {
    const items = [item('510300', 'SH'), item('510500', 'SH')];
    const { repository } = repositoryFixture();
    const deep = weekdaysEnding(TRADING_DATE, 2400);
    let baostockCalls = 0;
    const loadDailyHistory = vi.fn(async () => { throw new Error('Eastmoney cold failure'); });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        if (provider === 'BaoStock') {
          baostockCalls += 1;
          if (baostockCalls === 1) {
            return { validity: 'INVALID', reason: 'BaoStock 未返回可用的 ETF 日线历史' } as never;
          }
          return providerResult('BaoStock', deep);
        }
        return providerResult(provider, deep);
      },
    );

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, items, loadDailyHistory),
      defaultFilterConfig(),
    );

    // A single invalid series is a per-security failure, not an account outage:
    // the sibling security still recovered through BaoStock on a later round.
    expect(baostockCalls).toBe(2);
    expect(snapshot.rows[0].historySource).toBe('BaoStock');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[1].periods.daily.status).toBe('ready');
  });
});

describe('scan-level Eastmoney history capability circuit', () => {
  beforeEach(() => { vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset(); });

  async function seedWarmEastmoneyCaches(
    repository: ReturnType<typeof createHistoryCacheRepository>,
    items: ScanUniverseItem[],
    bars: Array<{ date: string; close: number }>,
  ): Promise<void> {
    for (const target of items) {
      await repository.save(createHistoryCacheRecord({
        identity: {
          assetType: 'etf',
          code: target.code,
          exchange: target.exchange,
          provider: 'eastmoney',
          adjustment: 'none',
          timeframe: '1d',
          schemaVersion: 1,
          parserVersion: 'eastmoney-kline-v2',
        },
        fetchedAt: '2026-12-11T08:00:00.000Z',
        bars,
      }));
    }
  }

  function dailyOnlyConfig() {
    const config = defaultFilterConfig();
    config.monthly.enabled = false;
    config.weekly.enabled = false;
    config.daily.enabled = true;
    config.daily.minBars = 100;
    return config;
  }

  it('opens one scan-local TLS circuit for warm Eastmoney caches and fills the pool from admitted fallback history', async () => {
    const items = coldStratum();
    const { values, repository } = repositoryFixture();
    const deep = weekdaysEnding(TRADING_DATE, 2_100);
    const staleCachedBars = completeTestBars(weekdaysEnding('2026-12-11', 2_100));
    await seedWarmEastmoneyCaches(repository, items, staleCachedBars);

    const eastmoneyAttempts: string[] = [];
    const tencentAttempts: string[] = [];
    const baostockAttempts: string[] = [];
    const loadDailyHistory = vi.fn(async (target: ScanUniverseItem) => {
      eastmoneyAttempts.push(target.code);
      throw new Error('请求失败：EASTMONEY_TLS_BACKEND_UNAVAILABLE: no OpenSSL-compatible curl.exe installed');
    });

    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (request, _quote, provider) => {
        if (provider === 'BaoStock') {
          baostockAttempts.push(request.code);
          throw new Error(BLACKLIST_MESSAGE);
        }
        tencentAttempts.push(request.code);
        return providerResult('腾讯行情', deep);
      },
    );

    const config = dailyOnlyConfig();
    const configBefore = structuredClone(config);
    const progress: ManualEtfScanProgress[] = [];
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      (value) => progress.push(value),
      dependencies(repository, items, loadDailyHistory),
      config,
    );

    // The four scan workers may already have entered the shared Eastmoney
    // limiter when the first TLS failure arrives. No later worker may enqueue
    // another Eastmoney history request after the account/capability circuit trips.
    expect(eastmoneyAttempts.length).toBeGreaterThanOrEqual(1);
    expect(eastmoneyAttempts.length).toBeLessThanOrEqual(4);
    expect(tencentAttempts).toHaveLength(items.length);
    expect(baostockAttempts.length).toBeLessThanOrEqual(4);

    expect(snapshot.rows).toHaveLength(items.length);
    for (const row of snapshot.rows) {
      expect(row.historySource).toBe('腾讯行情');
      expect(row.periods.daily.status).toBe('ready');
      expect(row.periods.daily.barCount).toBe(deep.length);
    }
    expect(config).toEqual(configBefore);

    const records = [...values.values()] as HistoryCacheRecord[];
    expect(records.filter((record) => record.provider === 'eastmoney')).toHaveLength(items.length);
    expect(records.filter((record) => record.provider === '腾讯行情')).toHaveLength(items.length);
    expect(records.some((record) => record.provider === 'BaoStock')).toBe(false);
    expect(progress.at(-1)?.providerDiagnostics?.BaoStock.attempts).toBeLessThanOrEqual(4);
  });

  it('does not open the scan-level circuit for an ordinary Eastmoney HTTP failure', async () => {
    const items = [item('510300', 'SH'), item('510500', 'SH')];
    const { repository } = repositoryFixture();
    const deep = weekdaysEnding('2026-12-11', 2_100);
    await seedWarmEastmoneyCaches(repository, items, completeTestBars(deep));

    const loadDailyHistory = vi.fn(async () => {
      throw new Error('东方财富行情 HTTP 503');
    });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => providerResult(provider, deep),
    );

    await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, items, loadDailyHistory),
      dailyOnlyConfig(),
    );

    // HTTP/service failures are not proof that the local TLS capability is absent.
    // Every symbol keeps its own bounded failure/fallback behavior.
    expect(loadDailyHistory).toHaveBeenCalledTimes(items.length);
  });
});

describe('streaming quote batch coordination', () => {
  it('starts processing a validated quote batch before the remaining quote load completes', async () => {
    const target = item('510300', 'SH');
    const { repository } = repositoryFixture();
    const previousBars = completeTestBars(weekdaysEnding('2026-12-11', 120));
    const previousTail = previousBars.at(-1)!;
    await repository.save(createHistoryCacheRecord({
      identity: {
        assetType: 'etf', code: target.code, exchange: target.exchange,
        provider: 'eastmoney', adjustment: 'none', timeframe: '1d',
        schemaVersion: 1, parserVersion: 'eastmoney-kline-v2',
      },
      fetchedAt: '2026-12-11T08:00:00.000Z',
      bars: previousBars,
    }));

    let releaseQuotes!: () => void;
    const quoteGate = new Promise<void>((resolve) => { releaseQuotes = resolve; });
    let notifyHistoryStarted!: () => void;
    const historyStarted = new Promise<void>((resolve) => { notifyHistoryStarted = resolve; });
    let quotesFinished = false;
    const quotes = new Map([[eastmoneyEtfScanQuoteKey(target), quote(target)]]);
    const loadQuotes: NonNullable<ManualEtfScanDependencies['loadQuotes']> = vi.fn(
      async (_items, _signal, onBatch) => {
        onBatch?.(quotes, false);
        await quoteGate;
        quotesFinished = true;
        return quotes;
      },
    );
    const loadDailyHistory = vi.fn(async () => {
      notifyHistoryStarted();
      return [
        previousTail,
        completeTestBar(TRADING_DATE, previousTail.close + 0.01),
      ];
    });
    const deps = {
      ...dependencies(repository, [target], loadDailyHistory),
      loadQuotes,
    };
    const config = defaultFilterConfig();
    config.daily.enabled = true;
    config.daily.minBars = 100;
    config.weekly.enabled = false;
    config.monthly.enabled = false;

    const scan = runManualEtfScan(new AbortController().signal, () => undefined, deps, config);
    try {
      await historyStarted;
      expect(quotesFinished).toBe(false);
      expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    } finally {
      releaseQuotes();
    }
    const snapshot = await scan;
    expect(snapshot.rows).toHaveLength(1);
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
  });
});

describe('warm cache provider outage shortcut', () => {
  beforeEach(() => { vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset(); });

  it('reuses a fresh shallow fallback cache instead of updating deep caches whose providers tripped', async () => {
    const items = ['510300', '510500', '510700', '510900', '511100', '511300', '511500', '511700', '511900']
      .map((code) => item(code, 'SH'));
    const { repository } = repositoryFixture();
    const deepStale = completeTestBars(weekdaysEnding('2026-12-11', 2500));
    const freshShallow = completeTestBars(weekdaysEnding(TRADING_DATE, 1900));

    for (const target of items) {
      await repository.save(createHistoryCacheRecord({
        identity: {
          assetType: 'etf', code: target.code, exchange: target.exchange,
          provider: 'eastmoney', adjustment: 'none', timeframe: '1d',
          schemaVersion: 1, parserVersion: 'eastmoney-kline-v2',
        },
        fetchedAt: '2026-12-11T08:00:00.000Z',
        bars: deepStale,
      }));
      await repository.save(createHistoryCacheRecord({
        identity: {
          assetType: 'etf', code: target.code, exchange: target.exchange,
          provider: '腾讯行情', adjustment: 'none', timeframe: '1d',
          schemaVersion: 1, parserVersion: 'tencent-kline-v2',
        },
        fetchedAt: '2026-12-14T07:00:00.000Z',
        bars: freshShallow,
      }));
    }

    const tencentHistoryCalls: string[] = [];
    const loadDailyHistory = vi.fn(async () => {
      throw new Error('请求失败：EASTMONEY_TLS_BACKEND_UNAVAILABLE: no OpenSSL-compatible curl.exe installed');
    });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (request, _quote, provider) => {
        if (provider === 'BaoStock') throw new Error('BAOSTOCK_BLACKLISTED: 10001011 黑名单用户');
        tencentHistoryCalls.push(request.code);
        return completeProviderResult('腾讯行情', freshShallow);
      },
    );

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, items, loadDailyHistory),
      defaultFilterConfig(),
    );

    // Only the first concurrent batch may still try the deep stale cache. Once the
    // scan-level Eastmoney circuit is open, fresh shallow Tencent caches are reused
    // without another history request or a no-op write of identical bars.
    expect(tencentHistoryCalls.length).toBeGreaterThanOrEqual(0);
    expect(tencentHistoryCalls.length).toBeLessThanOrEqual(4);
    expect(tencentHistoryCalls.length).toBeLessThan(items.length);
    expect(snapshot.rows).toHaveLength(items.length);
    for (const row of snapshot.rows) {
      expect(row.historySource).toBe('腾讯行情');
      expect(row.periods.monthly.barCount).toBeLessThan(100);
    }
  });
});

describe('strategy-ready warm-cache fallback', () => {
  beforeEach(() => { vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset(); });

  it('does not stop at a recent Tencent close-only cache when BaoStock can supply strategy OHLCV', async () => {
    const target = item('510300', 'SH');
    const { repository } = repositoryFixture();
    const cachedBars = weekdaysEnding('2026-12-11', 2400);
    await repository.save(createHistoryCacheRecord({
      identity: {
        assetType: 'etf',
        code: target.code,
        exchange: target.exchange,
        provider: '腾讯行情',
        adjustment: 'none',
        timeframe: '1d',
        schemaVersion: 1,
        parserVersion: 'tencent-kline-v2',
      },
      fetchedAt: '2026-12-11T08:00:00.000Z',
      bars: cachedBars,
      lastSuccessfulProbeAt: '2026-12-14T07:59:00.000Z',
      lastSuccessfulProbeTradingDate: TRADING_DATE,
    }));

    const sourceBars = weekdaysEnding(TRADING_DATE, 2400).map((bar) => ({
      date: bar.date,
      open: bar.close - 0.05,
      high: bar.close + 0.1,
      low: bar.close - 0.1,
      close: bar.close,
      volume: 1000,
      amount: 150_000_000,
    }));
    const providerCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        providerCalls.push(provider);
        if (provider !== 'BaoStock') throw new Error('Tencent recent probe should be reused from cache');
        return {
          validity: 'VALID',
          series: {
            interval: 'daily',
            asOfDate: sourceBars[sourceBars.length - 1]?.date ?? TRADING_DATE,
            bars: sourceBars.map((bar) => ({ date: bar.date, close: bar.close })),
            excludedInProgressBar: false,
            source: provider,
          },
          sourceBars,
        } as never;
      },
    );
    const loadDailyHistory = vi.fn(async () => { throw new Error('Eastmoney cache miss'); });

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, [target], loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(snapshot.rows).toHaveLength(1);
    expect(snapshot.rows[0].historySource).toBe('BaoStock');
    expect(providerCalls).toEqual(['BaoStock']);
    expect(snapshot.rows[0].strategyResults?.every((result) => result.status !== 'UNKNOWN')).toBe(true);
  });
});

describe('single-scan provider attempt reuse', () => {
  beforeEach(() => { vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset(); });

  type TestCacheProvider = 'eastmoney' | 'BaoStock' | '腾讯行情';
  const cacheMeta: Record<TestCacheProvider, { provider: string; parserVersion: string }> = {
    eastmoney: { provider: 'eastmoney', parserVersion: 'eastmoney-kline-v2' },
    BaoStock: { provider: 'BaoStock', parserVersion: 'baostock-rust-v2' },
    '腾讯行情': { provider: '腾讯行情', parserVersion: 'tencent-kline-v2' },
  };

  async function seedCache(
    repository: ReturnType<typeof createHistoryCacheRepository>,
    target: ScanUniverseItem,
    provider: TestCacheProvider,
    bars: Array<{ date: string; close: number }>,
    fetchedAt: string,
  ): Promise<void> {
    const meta = cacheMeta[provider];
    await repository.save(createHistoryCacheRecord({
      identity: {
        assetType: 'etf',
        code: target.code,
        exchange: target.exchange,
        provider: meta.provider,
        adjustment: 'none',
        timeframe: '1d',
        schemaVersion: 1,
        parserVersion: meta.parserVersion,
      },
      fetchedAt,
      bars,
    }));
  }

  function preCloseDependencies(
    repository: ReturnType<typeof createHistoryCacheRepository>,
    items: ScanUniverseItem[],
    loadDailyHistory: ManualEtfScanDependencies['loadDailyHistory'],
  ): ManualEtfScanDependencies {
    const deps = dependencies(repository, items, loadDailyHistory);
    deps.now = () => `${TRADING_DATE}T02:00:00.000Z`;
    deps.loadQuotes = vi.fn(async () => new Map(items.map((target) => [
      `${target.exchange}:${target.code}`,
      { ...quote(target), quoteTime: `${TRADING_DATE} 10:00:00（北京时间）` },
    ])));
    return deps;
  }

  function repositoryWithoutPreload() {
    const values = new Map<string, unknown>();
    const repository = createHistoryCacheRepository({
      get: vi.fn(async (key: string) => values.get(key)),
      put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
    });
    return { values, repository };
  }

  it('does not repeat a failed warm Eastmoney increment in the full fallback race', async () => {
    const target = item('510300', 'SH');
    const { repository } = repositoryFixture();
    await seedCache(
      repository, target, 'eastmoney',
      completeTestBars(weekdaysEnding('2026-12-10', 2400)),
      '2026-12-10T08:00:00.000Z',
    );
    const loadDailyHistory = vi.fn(async () => {
      throw new Error('东方财富行情 HTTP 503');
    });
    const providerCalls: string[] = [];
    let tencentSignal: AbortSignal | undefined;
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider, signal) => {
        providerCalls.push(provider);
        if (provider === 'BaoStock') {
          return completeProviderResult('BaoStock', weekdaysEnding(TRADING_DATE, 2400));
        }
        tencentSignal = signal;
        return new Promise((_resolve, reject) => {
          if (signal?.aborted) reject(new Error('Tencent fallback was cancelled'));
          else signal?.addEventListener('abort', () => reject(new Error('Tencent fallback was cancelled')), { once: true });
        }) as never;
      },
    );

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      preCloseDependencies(repository, [target], loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(providerCalls.filter((provider) => provider === 'BaoStock')).toHaveLength(1);
    expect(providerCalls.filter((provider) => provider === '腾讯行情')).toHaveLength(1);
    expect(tencentSignal?.aborted).toBe(true);
    expect(snapshot.rows[0].historySource).toBe('BaoStock');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
  });

  it('does not repeat a failed warm BaoStock increment in the fallback race', async () => {
    const target = item('510300', 'SH');
    const { repository } = repositoryFixture();
    await seedCache(
      repository, target, 'BaoStock',
      completeTestBars(weekdaysEnding('2026-12-10', 2400)),
      '2026-12-10T08:00:00.000Z',
    );
    const loadDailyHistory = vi.fn(async () => {
      throw new Error('东方财富行情 HTTP 503');
    });
    const providerCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        providerCalls.push(provider);
        if (provider === 'BaoStock') throw new Error('BaoStock 增量请求超时');
        return providerResult('腾讯行情', weekdaysEnding(TRADING_DATE, 2400));
      },
    );

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      preCloseDependencies(repository, [target], loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(providerCalls.filter((provider) => provider === 'BaoStock')).toHaveLength(1);
    expect(providerCalls.filter((provider) => provider === '腾讯行情')).toHaveLength(1);
    expect(snapshot.rows[0].historySource).toBe('腾讯行情');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
  });

  it('reuses a failed warm BaoStock increment before entering the post-close fallback race', async () => {
    const target = item('510300', 'SH');
    const { repository } = repositoryFixture();
    await seedCache(
      repository, target, 'eastmoney',
      completeTestBars(weekdaysEnding('2026-12-11', 10)),
      '2026-12-11T08:00:00.000Z',
    );
    await seedCache(
      repository, target, 'BaoStock',
      completeTestBars(weekdaysEnding('2026-12-11', 20)),
      '2026-12-11T08:00:00.000Z',
    );
    const loadDailyHistory = vi.fn(async () => {
      throw new Error('请求失败：EASTMONEY_TLS_BACKEND_UNAVAILABLE: no OpenSSL-compatible curl.exe installed');
    });
    const providerCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        providerCalls.push(provider);
        if (provider === 'BaoStock') throw new Error('BaoStock 增量请求超时');
        return providerResult('腾讯行情', weekdaysEnding(TRADING_DATE, 2400));
      },
    );

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, [target], loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(providerCalls.filter((provider) => provider === 'BaoStock')).toHaveLength(1);
    expect(providerCalls.filter((provider) => provider === '腾讯行情')).toHaveLength(1);
    expect(snapshot.rows[0].historySource).toBe('腾讯行情');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
  });

  it('reuses a valid insufficient fallback result without repeating the provider request', async () => {
    const target = item('510300', 'SH');
    const values = new Map<string, unknown>();
    let failSaves = false;
    const repository = createHistoryCacheRepository({
      get: vi.fn(async (key: string) => values.get(key)),
      put: vi.fn(async (key: string, value: HistoryCacheRecord) => {
        if (failSaves) throw new Error('cache write failed');
        values.set(key, value);
      }),
      scan: vi.fn(async (onEntry: (key: string, value: unknown) => void) => {
        for (const [key, value] of values.entries()) onEntry(key, value);
      }),
      getMany: vi.fn(async (keys: readonly string[]) => {
        const found = new Map<string, unknown>();
        for (const key of keys) if (values.has(key)) found.set(key, values.get(key));
        return found;
      }),
    });
    const staleEastmoney = weekdaysEnding('2026-12-11', 10);
    const staleBaoStock = completeTestBars(weekdaysEnding('2026-12-11', 20));
    await seedCache(repository, target, 'eastmoney', staleEastmoney, '2026-12-11T08:00:00.000Z');
    await seedCache(repository, target, 'BaoStock', staleBaoStock, '2026-12-11T08:00:00.000Z');
    const loadDailyHistory = vi.fn(async () => {
      throw new Error('请求失败：EASTMONEY_TLS_BACKEND_UNAVAILABLE: no OpenSSL-compatible curl.exe installed');
    });
    const oldLast = staleBaoStock[staleBaoStock.length - 1];
    const providerCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        providerCalls.push(provider);
        if (provider === 'BaoStock') {
          return completeProviderResult('BaoStock', [{ date: oldLast.date, close: oldLast.close }]);
        }
        throw new Error('Tencent unavailable');
      },
    );
    failSaves = true;
    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, [target], loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(providerCalls.filter((provider) => provider === 'BaoStock')).toHaveLength(1);
    expect(providerCalls.filter((provider) => provider === '腾讯行情')).toHaveLength(1);
    expect(snapshot.rows[0].historySource).toBe('BaoStock');
    // Post-close quote with a calendar-verified open day missing from the reused
    // series keeps the existing data_error semantics (barCount 0), never ready.
    expect(snapshot.rows[0].periods.daily.status).toBe('data_error');
    expect(snapshot.rows[0].strategyResults?.length).toBeGreaterThan(0);
    for (const result of snapshot.rows[0].strategyResults ?? []) {
      expect(result.status).toBe('UNKNOWN');
    }
  });

  it('keeps the necessary same-source full refresh after overlap rejection without repeating it', async () => {
    const target = item('510300', 'SH');
    const { repository } = repositoryFixture();
    await seedCache(
      repository, target, 'eastmoney',
      completeTestBars(weekdaysEnding('2026-12-10', 2400)),
      '2026-12-10T08:00:00.000Z',
    );
    const requests: unknown[] = [];
    const loadDailyHistory = vi.fn(async (_item: ScanUniverseItem, _signal: AbortSignal, request?: unknown) => {
      requests.push(request);
      if (typeof request === 'string') {
        return [{ date: '2026-12-10', close: 99 }];
      }
      throw new Error('全量历史 HTTP 503');
    });
    const providerCalls: string[] = [];
    let tencentSignal: AbortSignal | undefined;
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider, signal) => {
        providerCalls.push(provider);
        if (provider === 'BaoStock') {
          return completeProviderResult('BaoStock', weekdaysEnding(TRADING_DATE, 2400));
        }
        tencentSignal = signal;
        return new Promise((_resolve, reject) => {
          if (signal?.aborted) reject(new Error('Tencent fallback was cancelled'));
          else signal?.addEventListener('abort', () => reject(new Error('Tencent fallback was cancelled')), { once: true });
        }) as never;
      },
    );

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      preCloseDependencies(repository, [target], loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(requests).toHaveLength(2);
    expect(typeof requests[0]).toBe('string');
    expect(typeof requests[1]).toBe('object');
    expect(providerCalls.filter((provider) => provider === 'BaoStock')).toHaveLength(1);
    expect(providerCalls.filter((provider) => provider === '腾讯行情')).toHaveLength(1);
    expect(tencentSignal?.aborted).toBe(true);
    expect(snapshot.rows[0].historySource).toBe('BaoStock');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
  });

  it('cancels the race loser without recording an actively aborted provider as a transport failure', async () => {
    const items = [item('510300', 'SH'), item('510500', 'SH')];
    const { repository } = repositoryWithoutPreload();
    const loadDailyHistory = vi.fn(async () => {
      throw new Error('Eastmoney HTTP 503');
    });
    let releaseBaoStock!: () => void;
    const baoStockGate = new Promise<void>((resolve) => { releaseBaoStock = resolve; });
    const tencentSignals: AbortSignal[] = [];
    const providerCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (request, _quote, provider, signal) => {
        providerCalls.push(provider);
        if (provider === 'BaoStock') {
          if (request.code === '510500') await baoStockGate;
          return completeProviderResult('BaoStock', weekdaysEnding(TRADING_DATE, 2400));
        }
        const tencentSignal = signal!;
        tencentSignals.push(tencentSignal);
        return new Promise((_resolve, reject) => {
          const fail = () => reject(new Error('socket closed'));
          if (tencentSignal.aborted) fail();
          else tencentSignal.addEventListener('abort', fail, { once: true });
        }) as never;
      },
    );
    const progress: ManualEtfScanProgress[] = [];
    const scanning = runManualEtfScan(
      new AbortController().signal,
      (value) => progress.push(value),
      dependencies(repository, items, loadDailyHistory),
      defaultFilterConfig(),
    );
    await vi.waitFor(() => expect(tencentSignals).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseBaoStock();
    const snapshot = await scanning;

    expect(loadDailyHistory).toHaveBeenCalledTimes(2);
    expect(providerCalls.filter((provider) => provider === 'BaoStock')).toHaveLength(2);
    expect(providerCalls.filter((provider) => provider === '腾讯行情')).toHaveLength(2);
    expect(tencentSignals.every((signal) => signal.aborted)).toBe(true);
    expect(snapshot.rows.every((row) => row.historySource === 'BaoStock')).toBe(true);
    const tencentDiagnostics = progress.at(-1)?.providerDiagnostics?.['腾讯行情'];
    expect(tencentDiagnostics).toEqual(expect.objectContaining({
      timeoutErrors: 0,
      transportErrors: 0,
      invalidResponses: 0,
      otherErrors: 0,
    }));
  });

  it('stops issuing market requests after user cancellation', async () => {
    const target = item('510300', 'SH');
    const { repository } = repositoryFixture();
    await seedCache(
      repository, target, 'eastmoney',
      completeTestBars(weekdaysEnding('2026-12-10', 2400)),
      '2026-12-10T08:00:00.000Z',
    );
    const controller = new AbortController();
    let notifyStarted!: () => void;
    const started = new Promise<void>((resolve) => { notifyStarted = resolve; });
    const loadDailyHistory = vi.fn(async (_item: ScanUniverseItem, signal: AbortSignal) => {
      notifyStarted();
      return new Promise<never>((_resolve, reject) => {
        const fail = () => reject(new Error('请求已取消'));
        if (signal.aborted) fail();
        else signal.addEventListener('abort', fail, { once: true });
      });
    });
    const providerCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        providerCalls.push(provider);
        throw new Error('cancelled scan must not request fallback');
      },
    );
    const deps = dependencies(repository, [target], loadDailyHistory);
    deps.now = () => `${TRADING_DATE}T02:00:00.000Z`;
    deps.loadQuotes = undefined;
    const loadQuote = vi.fn(async (current: ScanUniverseItem) => ({
      ...quote(current),
      quoteTime: `${TRADING_DATE} 10:00:00（北京时间）`,
    }));
    deps.loadQuote = loadQuote;

    const scanning = runManualEtfScan(controller.signal, () => undefined, deps, defaultFilterConfig());
    await started;
    controller.abort();
    await expect(scanning).rejects.toThrow('ETF 扫描已取消');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(loadQuote).toHaveBeenCalledTimes(1);
    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(providerCalls).toEqual([]);
  });

  it('preserves insufficient-history and UNKNOWN semantics when no provider meets requirements', async () => {
    const target = item('510300', 'SH');
    const { repository } = repositoryWithoutPreload();
    const shallowEastmoney = completeTestBars(weekdaysEnding(TRADING_DATE, 15));
    const loadDailyHistory = vi.fn(async () => shallowEastmoney);
    const providerCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        providerCalls.push(provider);
        if (provider === 'BaoStock') {
          return completeProviderResult('BaoStock', weekdaysEnding(TRADING_DATE, 15));
        }
        return providerResult('腾讯行情', weekdaysEnding(TRADING_DATE, 10));
      },
    );

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, [target], loadDailyHistory),
      defaultFilterConfig(),
    );

    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(providerCalls.filter((provider) => provider === 'BaoStock')).toHaveLength(1);
    expect(providerCalls.filter((provider) => provider === '腾讯行情')).toHaveLength(1);
    expect(snapshot.rows).toHaveLength(1);
    expect(snapshot.rows[0].periods.daily.status).toBe('insufficient_history');
    expect(snapshot.rows[0].strategyResults?.length).toBeGreaterThan(0);
    for (const result of snapshot.rows[0].strategyResults ?? []) {
      expect(result.status).toBe('UNKNOWN');
      expect(result.reason).toMatch(/INSUFFICIENT_HISTORY|MISSING_FIELD|MISSING_OHLCV/);
    }
  });
});

describe('RPS history depth requirements across provider selection', () => {
  beforeEach(() => { vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset(); });

  function rpsOnlyConfig() {
    return { ...emptyFilterConfig(), strategies: [RPS_STRATEGY_ID] as const };
  }

  it('continues cold cohort Phase 2 fallback when the primary has 120 bars and a fallback has 121', async () => {
    const target = item('510300', 'SH');
    const { repository } = repositoryFixture();
    const shallow = completeTestBars(weekdaysEnding(TRADING_DATE, 120));
    const fallbackBars = weekdaysEnding(TRADING_DATE, 121);
    const fallbackCalls: string[] = [];
    const loadDailyHistory = vi.fn(async () => shallow);
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        fallbackCalls.push(provider);
        return completeProviderResult(provider, fallbackBars);
      },
    );

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, [target], loadDailyHistory),
      rpsOnlyConfig(),
    );

    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(fallbackCalls).toEqual(['BaoStock']);
    expect(snapshot.rows[0].historySource).toBe('BaoStock');
    expect(snapshot.rows[0].periods.daily.barCount).toBe(121);
    const rps = snapshot.rows[0].strategyResults?.find((result) => result.strategyId === RPS_STRATEGY_ID);
    expect(rps).toBeDefined();
    expect(rps?.status).not.toBe('UNKNOWN');
    expect(rps?.poolTotal).toBe(1);
    expect(rps?.poolRankable).toBe(1);
  });

  it('returns UNKNOWN when every provider stays below the RPS 121-bar requirement', async () => {
    const target = item('510300', 'SH');
    const { repository } = repositoryFixture();
    const loadDailyHistory = vi.fn(async () => completeTestBars(weekdaysEnding(TRADING_DATE, 120)));
    const fallbackCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        fallbackCalls.push(provider);
        return completeProviderResult(provider, weekdaysEnding(TRADING_DATE, 100));
      },
    );

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, [target], loadDailyHistory),
      rpsOnlyConfig(),
    );

    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(fallbackCalls).toEqual(['BaoStock', '腾讯行情']);
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].periods.daily.barCount).toBe(120);
    const rps = snapshot.rows[0].strategyResults?.find((result) => result.strategyId === RPS_STRATEGY_ID);
    expect(rps?.status).toBe('UNKNOWN');
    expect(rps?.reason).toContain('RPS_POOL_COVERAGE_INSUFFICIENT');
    expect(rps?.rps).toBeUndefined();
  });

  it('does not add the 121-bar requirement when RPS is not selected', async () => {
    const target = item('510300', 'SH');
    const { repository } = repositoryFixture();
    const shallow = completeTestBars(weekdaysEnding(TRADING_DATE, 120));
    const loadDailyHistory = vi.fn(async () => shallow);
    const fallbackCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        fallbackCalls.push(provider);
        return completeProviderResult(provider, weekdaysEnding(TRADING_DATE, 121));
      },
    );

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, [target], loadDailyHistory),
      { ...emptyFilterConfig(), strategies: [MA_VOLUME_STRATEGY_ID] },
    );

    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(fallbackCalls).toEqual([]);
    expect(snapshot.rows[0].historySource).toBe('东方财富');
    expect(snapshot.rows[0].periods.daily.barCount).toBe(120);
    expect(snapshot.rows[0].strategyResults?.some((result) => result.strategyId === RPS_STRATEGY_ID)).toBe(false);
  });

  it('does not accept a READY daily row below a custom MACD minBars above 35 during Phase 2', async () => {
    const target = item('510300', 'SH');
    const { repository } = repositoryFixture();
    const loadDailyHistory = vi.fn(async () => completeTestBars(weekdaysEnding(TRADING_DATE, 80)));
    const fallbackCalls: string[] = [];
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        fallbackCalls.push(provider);
        return completeProviderResult(provider, weekdaysEnding(TRADING_DATE, 100));
      },
    );
    const config = emptyFilterConfig();
    config.daily = { enabled: true, minBars: 100, combine: 'and', rules: [] };
    config.strategies = [MA_VOLUME_STRATEGY_ID];

    const snapshot = await runManualEtfScan(
      new AbortController().signal,
      () => undefined,
      dependencies(repository, [target], loadDailyHistory),
      config,
    );

    expect(loadDailyHistory).toHaveBeenCalledTimes(1);
    expect(fallbackCalls).toEqual(['BaoStock']);
    expect(snapshot.rows[0].historySource).toBe('BaoStock');
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].periods.daily.barCount).toBe(100);
  });
});
