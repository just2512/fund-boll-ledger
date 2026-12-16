import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryCacheRecord } from './history';
import { runManualEtfScan, type ManualEtfScanDependencies, type ManualEtfScanProgress } from './manual-scan';
import { createHistoryCacheRepository, type HistoryCacheDriver } from './history-cache-storage';
import type { ScanUniverseItem } from './official-scan-universe';
import { defaultFilterConfig } from './presets';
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
    getAll: vi.fn(async () => [...values.entries()].map(([key, value]) => ({ key, value }))),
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
      interval: 'daily', asOfDate: bars[bars.length - 1]?.date ?? TRADING_DATE,
      bars: bars.map((bar) => ({ date: bar.date, close: bar.close })),
      excludedInProgressBar: false, source: provider,
    },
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
    const deep = weekdaysEnding(TRADING_DATE, 2400);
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
        return providerResult(provider, deep);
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

  it('retries a failed cold ETF with one fallback provider at a time and never races the same ETF', async () => {
    const target = item('510300', 'SH');
    const { repository } = repositoryFixture();
    const deep = weekdaysEnding(TRADING_DATE, 2400);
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
        try { return providerResult(provider, deep); } finally { leave(); }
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
    const deep = weekdaysEnding(TRADING_DATE, 2400);
    const fallbackProviders: string[] = [];
    const loadDailyHistory = vi.fn(async () => {
      throw new Error('EASTMONEY_TLS_BACKEND_UNAVAILABLE: no OpenSSL-compatible curl.exe installed');
    });
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (_request, _quote, provider) => {
        fallbackProviders.push(provider);
        return providerResult(provider, deep);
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
});
