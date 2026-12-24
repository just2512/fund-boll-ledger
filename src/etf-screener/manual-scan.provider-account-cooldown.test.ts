import { describe, expect, it, vi } from 'vitest';
import { runManualEtfScan, type ManualEtfScanDependencies } from './manual-scan';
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
  return createHistoryCacheRepository(driver);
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

describe('process-local provider account cooldown', () => {
  it('suppresses repeated BaoStock blacklist requests between scans, then probes again after expiry', async () => {
    let now = Date.now() + 60 * 60 * 1000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const items = [
      '510300', '510500', '510700', '510900', '511100',
      '511300', '511500', '511700', '511900',
    ].map((code) => item(code, 'SH'));
    const deep = weekdaysEnding(TRADING_DATE, 2400);
    const baostockCalls: string[] = [];
    const tencentCalls: string[] = [];
    let blacklisted = true;

    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockReset();
    vi.mocked(fetchNoAdjustTechnicalHistoryFromProvider).mockImplementation(
      async (request, _quote, provider) => {
        if (provider === 'BaoStock') {
          baostockCalls.push(request.code);
          if (blacklisted) throw new Error(BLACKLIST_MESSAGE);
          return providerResult('BaoStock', deep);
        }
        if (provider === '腾讯行情') tencentCalls.push(request.code);
        return providerResult(provider, deep);
      },
    );

    const runFreshScan = () => {
      const repository = repositoryFixture();
      const loadDailyHistory = vi.fn(async () => { throw new Error('Eastmoney cold failure'); });
      return runManualEtfScan(
        new AbortController().signal,
        () => undefined,
        dependencies(repository, items, loadDailyHistory),
        defaultFilterConfig(),
      );
    };

    try {
      const first = await runFreshScan();
      const firstBaoStockCalls = baostockCalls.length;
      expect(firstBaoStockCalls).toBeGreaterThan(0);
      expect(first.rows).toHaveLength(items.length);

      now += 60_000;
      const second = await runFreshScan();
      expect(baostockCalls).toHaveLength(firstBaoStockCalls);
      expect(tencentCalls.length).toBeGreaterThan(0);
      expect(second.rows).toHaveLength(items.length);

      now += 15 * 60 * 1000 + 1;
      blacklisted = false;
      const third = await runFreshScan();
      expect(baostockCalls.length).toBeGreaterThan(firstBaoStockCalls);
      expect(third.rows).toHaveLength(items.length);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
