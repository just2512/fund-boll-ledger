import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { fetchConfirmedTechnicalHistory, fetchNoAdjustTechnicalHistoryFromProvider } from './market-data';
import { runManualEtfScan, type ManualEtfScanDependencies, type ManualEtfScanProgress } from './etf-screener/manual-scan';
import { createHistoryCacheRepository, type HistoryCacheDriver } from './etf-screener/history-cache-storage';
import type { HistoryCacheRecord } from './etf-screener/history';
import type { ScanUniverseItem } from './etf-screener/official-scan-universe';
import { defaultFilterConfig } from './etf-screener/presets';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: vi.fn(() => false), invoke: vi.fn() }));

const today = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date());

// Mirrors BAOSTOCK_SINGLE_DAY_TIMEOUT_MS and the provisional
// BAOSTOCK_FULL_HISTORY_TIMEOUT_MS (calibration MISSING, see market-data.ts).
const INCREMENTAL_TIMEOUT_MS = 15_000;
const FULL_HISTORY_TIMEOUT_MS = 120_000;

function historyQuote() {
  return {
    code: '510300',
    tradingDate: today,
    quotedAt: `${today} 15:00:00（北京时间）`,
    source: '东方财富' as const,
  };
}

function marketQuote() {
  return {
    code: '510300',
    name: '沪深300ETF',
    price: '4.125',
    previousClose: '4.000',
    changePercent: 3.13,
    source: '东方财富' as const,
    tradingDate: today,
    quotedAt: `${today} 15:00:00（北京时间）`,
    fetchedAt: `${today}T07:00:00.000Z`,
  };
}

function baostockBars(count: number) {
  const bars: Array<{
    date: string; open: string; high: string; low: string; close: string; volume: string; amount: string;
  }> = [];
  const cursor = new Date(`${today}T00:00:00.000Z`);
  while (bars.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) {
      const close = (4 + bars.length * 0.001).toFixed(4);
      bars.push({
        date: cursor.toISOString().slice(0, 10),
        open: close, high: close, low: close, close, volume: '1000', amount: '4000',
      });
    }
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return bars.reverse();
}

function dateIso(date: Date): string {
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
}

function requestedBaoStockIds(): string[] {
  return vi.mocked(invoke).mock.calls
    .filter(([command]) => command === 'fetch_baostock_etf_daily_history')
    .map(([, args]) => (args as { requestId: string }).requestId);
}

function cancelledBaoStockIds(): string[] {
  return vi.mocked(invoke).mock.calls
    .filter(([command]) => command === 'cancel_baostock_request')
    .map(([, args]) => (args as { requestId: string }).requestId);
}

// Fixed post-close quote so a 2,000-bar Tencent response (the verified live
// ceiling) can satisfy a 401-week deep-history requirement.
const FALLBACK_TRADING_DATE = '2026-12-14';

function fallbackQuote() {
  return {
    ...marketQuote(),
    tradingDate: FALLBACK_TRADING_DATE,
    quotedAt: `${FALLBACK_TRADING_DATE} 15:00:00（北京时间）`,
    fetchedAt: `${FALLBACK_TRADING_DATE}T07:00:00.000Z`,
  };
}

function weekdaysEndingOn(endDate: string, count: number): string[] {
  const cursor = new Date(`${endDate}T00:00:00.000Z`);
  const dates: string[] = [];
  while (dates.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) dates.unshift(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return dates;
}

function monthlyCloses(count: number, endMonth = '2026-11'): string[] {
  const [year, month] = endMonth.split('-').map(Number);
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 1 - (count - 1 - index), 1));
    const close = (4 + index * 0.001).toFixed(3);
    return [date.toISOString().slice(0, 10), close, close, close, close, '1000', '4000', '0'].join(',');
  });
}

/** Mirrors legacy Tencent kline row shape `[date, open, close, high, low, volume, amount]`. */
function tencentDayRows(dates: readonly string[], base = 4): string[][] {
  return dates.map((date, index) => {
    const close = (base + index * 0.0001).toFixed(4);
    const open = (Number(close) - 0.0111).toFixed(4);
    const high = (Number(close) + 0.0222).toFixed(4);
    const low = (Number(close) - 0.0333).toFixed(4);
    return [date, open, close, high, low, String(100000 + index), String(400000 + index)];
  });
}

/** Mirrors Tencent newfqkline/get bfq row shape (11 columns; columns 1/2/3/4/5/8 are OHLCV). */
function tencentBfqDayRows(dates: readonly string[], base = 4): unknown[][] {
  return tencentDayRows(dates, base).map((row) => {
    const [date, open, close, high, low, volume] = row;
    const amountWan = ((Number(volume) * 100 * Number(close)) / 10000).toFixed(2);
    return [date, open, close, high, low, volume, {}, '0.00', amountWan, '0.000', '0.000'];
  });
}

function tencentRowsForUrl(url: string, dates: readonly string[]): unknown[][] {
  return url.includes('/newfqkline/get') ? tencentBfqDayRows(dates) : tencentDayRows(dates);
}

function tencentHistoryResponse(rows: readonly unknown[][], symbol = 'sh510300'): Response {
  return new Response(JSON.stringify({
    code: 0,
    msg: '',
    data: { [symbol]: { day: rows } },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function eastmoneyHistoryResponse(klines: string[]): Response {
  return new Response(JSON.stringify({ data: { code: '510300', klines } }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function stubHungBaoStock(): void {
  vi.mocked(invoke).mockImplementation((command) => {
    if (command === 'fetch_baostock_etf_daily_history') return new Promise(() => undefined) as never;
    if (command === 'cancel_baostock_request') return Promise.resolve(true) as never;
    return Promise.reject(new Error('unexpected command ' + command)) as never;
  });
}

function scanRepositoryFixture() {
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

function scanItem(code: string): ScanUniverseItem {
  return {
    code,
    name: code + 'ETF',
    exchange: 'SH',
    assetClass: 'stock',
    marketScope: 'unknown',
    listingDate: 'unknown',
    instrumentStatus: 'unknown',
  };
}

function scanQuote(target: ScanUniverseItem) {
  return {
    code: target.code,
    name: target.name,
    tradingDate: FALLBACK_TRADING_DATE,
    quoteTime: `${FALLBACK_TRADING_DATE} 15:00:00（北京时间）`,
    source: '东方财富' as const,
  };
}

function scanDependencies(
  repository: ReturnType<typeof createHistoryCacheRepository>,
  items: ScanUniverseItem[],
  loadDailyHistory: ManualEtfScanDependencies['loadDailyHistory'],
): ManualEtfScanDependencies {
  return {
    loadUniverse: vi.fn(async () => ({ rows: items })),
    loadInput: vi.fn(async () => { throw new Error('cold scan must not use loadInput'); }),
    loadQuote: vi.fn(async (target) => scanQuote(target)),
    loadQuotes: vi.fn(async () => new Map(items.map((target) => [`${target.exchange}:${target.code}`, scanQuote(target)]))),
    loadDailyHistory,
    getHistoryCacheRepository: () => repository,
    now: () => `${FALLBACK_TRADING_DATE}T08:00:00.000Z`,
  };
}

describe('BaoStock request deadlines', () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('completes a full-history request before the deadline without requesting cancellation', async () => {
    const bars = baostockBars(60);
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === 'fetch_baostock_etf_daily_history') return Promise.resolve(bars) as never;
      if (command === 'cancel_baostock_request') return Promise.resolve(true) as never;
      return Promise.reject(new Error('unexpected command ' + command)) as never;
    });

    const result = await fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' },
      historyQuote(),
      'BaoStock',
    );

    expect(result.validity).toBe('VALID');
    if (result.validity === 'VALID') {
      expect(result.series.source).toBe('BaoStock');
      expect(result.series.bars).toHaveLength(60);
    }
    expect(vi.mocked(invoke)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(invoke)).toHaveBeenCalledWith('fetch_baostock_etf_daily_history', expect.objectContaining({
      code: '510300',
      market: 'sh',
      startDate: '2000-01-01',
      endDate: today,
    }));
    // Even after the deadline passes, a settled request never cancels or rejects.
    await vi.advanceTimersByTimeAsync(FULL_HISTORY_TIMEOUT_MS);
    expect(cancelledBaoStockIds()).toEqual([]);
  });

  it('fails a full-history request at the provisional deadline and requests cancellation', async () => {
    let rejectFetch: ((error: Error) => void) | undefined;
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === 'fetch_baostock_etf_daily_history') {
        return new Promise((_resolve, reject) => { rejectFetch = reject; }) as never;
      }
      if (command === 'cancel_baostock_request') return Promise.resolve(true) as never;
      return Promise.reject(new Error('unexpected command ' + command)) as never;
    });

    const pending = fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' },
      historyQuote(),
      'BaoStock',
    );
    const assertion = expect(pending).rejects.toThrow('BaoStock 全量历史请求超时');
    await vi.advanceTimersByTimeAsync(FULL_HISTORY_TIMEOUT_MS - 1);
    expect(cancelledBaoStockIds()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await assertion;

    const requestIds = requestedBaoStockIds();
    expect(requestIds).toHaveLength(1);
    expect(requestIds[0]).toMatch(/^baostock-/);
    expect(cancelledBaoStockIds()).toEqual(requestIds);

    // A late rejection from the cancelled Rust worker is handled, not unhandled.
    rejectFetch?.(new Error('BaoStock 请求已取消'));
    await vi.advanceTimersByTimeAsync(0);
  });

  it('fails a cache-tail increment after 15 seconds and requests cancellation', async () => {
    vi.mocked(invoke).mockImplementation(() => new Promise(() => undefined));

    const pending = fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' },
      historyQuote(),
      'BaoStock',
      undefined,
      today,
    );

    const assertion = expect(pending).rejects.toThrow('BaoStock 增量请求超时');
    await vi.advanceTimersByTimeAsync(INCREMENTAL_TIMEOUT_MS - 1);
    expect(cancelledBaoStockIds()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await assertion;

    const requestIds = requestedBaoStockIds();
    expect(requestIds).toHaveLength(1);
    expect(cancelledBaoStockIds()).toEqual(requestIds);
    expect(vi.mocked(invoke)).toHaveBeenCalledWith('fetch_baostock_etf_daily_history', expect.objectContaining({
      code: '510300',
      market: 'sh',
      startDate: today,
    }));
  });

  it('keeps a one-day-overlap increment bounded after the cached tail is moved back', async () => {
    vi.mocked(invoke).mockImplementation(() => new Promise(() => undefined));
    const previous = new Date(`${today}T00:00:00.000Z`);
    previous.setUTCDate(previous.getUTCDate() - 1);
    const incrementalStart = previous.toISOString().slice(0, 10);

    const pending = fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' },
      historyQuote(),
      'BaoStock',
      undefined,
      incrementalStart,
    );

    const assertion = expect(pending).rejects.toThrow('BaoStock 增量请求超时');
    await vi.advanceTimersByTimeAsync(INCREMENTAL_TIMEOUT_MS);
    await assertion;
    expect(cancelledBaoStockIds()).toEqual(requestedBaoStockIds());
  });

  it('reports a user abort as cancellation rather than a timeout and still cancels the Rust request', async () => {
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === 'fetch_baostock_etf_daily_history') return new Promise(() => undefined) as never;
      if (command === 'cancel_baostock_request') return Promise.resolve(true) as never;
      return Promise.reject(new Error('unexpected command ' + command)) as never;
    });
    const controller = new AbortController();

    const pending = fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' },
      historyQuote(),
      'BaoStock',
      controller.signal,
    );
    const assertion = expect(pending).rejects.toThrow('行情请求已取消');
    controller.abort();
    await assertion;

    const requestIds = requestedBaoStockIds();
    expect(requestIds).toHaveLength(1);
    expect(cancelledBaoStockIds()).toEqual(requestIds);

    // Advancing past the full-history deadline must not turn the abort into a timeout.
    await vi.advanceTimersByTimeAsync(FULL_HISTORY_TIMEOUT_MS + 1);
    expect(cancelledBaoStockIds()).toEqual(requestIds);
  });

  it('reports a user abort of an incremental request as cancellation before the 15 second deadline', async () => {
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === 'fetch_baostock_etf_daily_history') return new Promise(() => undefined) as never;
      if (command === 'cancel_baostock_request') return Promise.resolve(true) as never;
      return Promise.reject(new Error('unexpected command ' + command)) as never;
    });
    const controller = new AbortController();

    const pending = fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' },
      historyQuote(),
      'BaoStock',
      controller.signal,
      today,
    );
    const assertion = expect(pending).rejects.toThrow('行情请求已取消');
    await vi.advanceTimersByTimeAsync(1_000);
    controller.abort();
    await assertion;

    const requestIds = requestedBaoStockIds();
    expect(requestIds).toHaveLength(1);
    expect(cancelledBaoStockIds()).toEqual(requestIds);
    await vi.advanceTimersByTimeAsync(INCREMENTAL_TIMEOUT_MS);
    expect(cancelledBaoStockIds()).toEqual(requestIds);
  });

  it('lets the existing provider fallback continue after a full-history timeout', async () => {
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === 'fetch_baostock_etf_daily_history') return new Promise(() => undefined) as never;
      if (command === 'cancel_baostock_request') return Promise.resolve(true) as never;
      return Promise.reject(new Error('unexpected command ' + command)) as never;
    });
    const now = new Date();
    const shallowEastmoney = Array.from({ length: 80 }, (_, index) => {
      const date = new Date(now.getFullYear(), now.getMonth() - (79 - index), 1);
      const close = (4 + index * 0.001).toFixed(3);
      return [dateIso(date), close, close, close, close, '1000', '4000', '0'].join(',');
    });
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = decodeURIComponent(String(input));
      if (url.includes('push2his.eastmoney.com')) {
        return new Response(JSON.stringify({ data: { code: '510300', klines: shallowEastmoney } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('ifzq.gtimg.cn')) return new Response('', { status: 503 });
      return new Response('', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const pending = fetchConfirmedTechnicalHistory(
      { code: '510300', market: '沪市' },
      'daily',
      marketQuote(),
      undefined,
      { allowBaoStock: true, requirements: { minimumMonthlyBars: 100 } },
    );
    const assertion = expect(pending).resolves.toMatchObject({ validity: 'VALID' });
    await vi.advanceTimersByTimeAsync(FULL_HISTORY_TIMEOUT_MS);
    const result = await pending;
    await assertion;

    // The timeout did not abort the scan: the existing provider order continued
    // from BaoStock to Tencent and the shallow Eastmoney candidate remained valid.
    expect(result.validity).toBe('VALID');
    if (result.validity === 'VALID') {
      expect(result.series.source).toBe('东方财富');
    }
    expect(cancelledBaoStockIds()).toEqual(requestedBaoStockIds());
    expect(requestedBaoStockIds()).toHaveLength(1);
    const urls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain('push2his.eastmoney.com');
    expect(urls[1]).toContain('ifzq.gtimg.cn');
  });

  it('hands a timed-out full-history BaoStock request to valid Tencent history instead of a shallow Eastmoney candidate', async () => {
    stubHungBaoStock();
    const quote = fallbackQuote();
    const shallowEastmoney = monthlyCloses(100);
    const tencentDates = weekdaysEndingOn('2026-12-10', 2000);
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = decodeURIComponent(String(input));
      if (url.includes('push2his.eastmoney.com')) return eastmoneyHistoryResponse(shallowEastmoney);
      if (url.includes('ifzq.gtimg.cn')) return tencentHistoryResponse(tencentRowsForUrl(url, tencentDates));
      return new Response('', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const pending = fetchConfirmedTechnicalHistory(
      { code: '510300', market: '沪市' },
      'daily',
      quote,
      undefined,
      { allowBaoStock: true, requirements: { minimumDailyBars: 160, minimumWeeklyBars: 401 } },
    );

    // 401 weekly bars needs > 2,000 daily bars, so BaoStock runs before Tencent.
    // Until the provisional 120 s deadline only the primary Eastmoney attempt
    // has completed; Tencent must not start early as a parallel fallback.
    await vi.advanceTimersByTimeAsync(FULL_HISTORY_TIMEOUT_MS - 1);
    const requestIds = requestedBaoStockIds();
    expect(requestIds).toHaveLength(1);
    expect(cancelledBaoStockIds()).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('push2his.eastmoney.com');

    const assertion = expect(pending).resolves.toMatchObject({ validity: 'VALID' });
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    await assertion;

    expect(cancelledBaoStockIds()).toEqual(requestIds);
    expect(vi.mocked(invoke)).toHaveBeenCalledWith('cancel_baostock_request', { requestId: requestIds[0] });
    expect(result.validity).toBe('VALID');
    if (result.validity === 'VALID') {
      expect(result.series.source).toBe('腾讯行情');
      expect(result.series.asOfDate).toBe(tencentDates.at(-1));
      expect(result.series.bars).toHaveLength(2000);
      // Parsed from Tencent row index 2 (close), not the open/high/low columns.
      expect(result.series.bars[0]).toEqual({ date: tencentDates[0], close: 4 });
      expect(result.series.bars.at(-1)).toEqual({
        date: tencentDates.at(-1),
        close: Number((4 + 1999 * 0.0001).toFixed(4)),
      });
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const tencentUrl = decodeURIComponent(String(fetchMock.mock.calls[1][0]));
    expect(tencentUrl).toMatch(/ifzq\.gtimg\.cn\/appstock\/app\/(?:newfqkline\/get|kline\/kline)\?/);
    if (tencentUrl.includes('/newfqkline/get')) {
      expect(tencentUrl).toContain('param=sh510300,day,,,2000,bfq');
    } else {
      expect(tencentUrl).toContain('ifzq.gtimg.cn/appstock/app/kline/kline');
      expect(tencentUrl).toContain('param=sh510300,day,,,2000');
    }
  });

  it('keeps insufficient Tencent history distinct from a sufficient Tencent takeover after a BaoStock timeout', async () => {
    stubHungBaoStock();
    const shallowEastmoney = monthlyCloses(100);
    const tencentDates = weekdaysEndingOn('2026-12-10', 60);
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = decodeURIComponent(String(input));
      if (url.includes('push2his.eastmoney.com')) return eastmoneyHistoryResponse(shallowEastmoney);
      if (url.includes('ifzq.gtimg.cn')) return tencentHistoryResponse(tencentRowsForUrl(url, tencentDates));
      return new Response('', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const pending = fetchConfirmedTechnicalHistory(
      { code: '510300', market: '沪市' },
      'daily',
      fallbackQuote(),
      undefined,
      { allowBaoStock: true, requirements: { minimumDailyBars: 160, minimumWeeklyBars: 401 } },
    );
    const assertion = expect(pending).resolves.toMatchObject({ validity: 'VALID' });
    await vi.advanceTimersByTimeAsync(FULL_HISTORY_TIMEOUT_MS);
    const result = await pending;
    await assertion;

    // Both candidates are shallow; the wider Eastmoney candidate is retained
    // for honest later evaluation and Tencent is not reported as a valid takeover.
    expect(result.validity).toBe('VALID');
    if (result.validity === 'VALID') {
      expect(result.series.source).toBe('东方财富');
      expect(result.series.bars).toHaveLength(100);
    }
    expect(cancelledBaoStockIds()).toEqual(requestedBaoStockIds());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reports Tencent failure distinctly after a BaoStock timeout and never labels it as a BaoStock blacklist', async () => {
    stubHungBaoStock();
    const fetchMock = vi.fn<typeof fetch>(async () => new Response('', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);

    const pending = fetchConfirmedTechnicalHistory(
      { code: '510300', market: '沪市' },
      'daily',
      fallbackQuote(),
      undefined,
      { allowBaoStock: true, requirements: { minimumDailyBars: 160, minimumWeeklyBars: 401 } },
    );
    const assertion = expect(pending).rejects.toThrow('BaoStock 全量历史请求超时');
    await vi.advanceTimersByTimeAsync(FULL_HISTORY_TIMEOUT_MS);
    await assertion;

    let message = '';
    try {
      await pending;
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('东方财富失败：行情服务返回 HTTP 503');
    expect(message).toContain('BaoStock失败：BaoStock 全量历史请求超时');
    expect(message).toContain('腾讯行情失败：行情服务返回 HTTP 503');
    expect(message).not.toContain('BAOSTOCK_BLACKLISTED');
    expect(message).not.toContain('黑名单');
    expect(cancelledBaoStockIds()).toEqual(requestedBaoStockIds());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('stops the fallback chain on user cancellation instead of continuing to Tencent or reporting a timeout', async () => {
    stubHungBaoStock();
    const shallowEastmoney = monthlyCloses(100);
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = decodeURIComponent(String(input));
      if (url.includes('push2his.eastmoney.com')) return eastmoneyHistoryResponse(shallowEastmoney);
      return new Response('', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();

    const pending = fetchConfirmedTechnicalHistory(
      { code: '510300', market: '沪市' },
      'daily',
      fallbackQuote(),
      controller.signal,
      { allowBaoStock: true, requirements: { minimumDailyBars: 160, minimumWeeklyBars: 401 } },
    );
    const assertion = expect(pending).rejects.toThrow('行情请求已取消');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(requestedBaoStockIds()).toHaveLength(1);
    controller.abort();
    await assertion;

    await vi.advanceTimersByTimeAsync(FULL_HISTORY_TIMEOUT_MS + 1);
    await expect(pending).rejects.not.toThrow('超时');
    expect(cancelledBaoStockIds()).toEqual(requestedBaoStockIds());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('ifzq.gtimg.cn'))).toBe(false);
  });
});

describe('BaoStock timeout classification in manual scans', () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('does not put BaoStock into account-level cooldown after a full-history timeout', async () => {
    stubHungBaoStock();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    const items = [scanItem('510300'), scanItem('510500')];
    const deepBars = weekdaysEndingOn(FALLBACK_TRADING_DATE, 2400).map((date, index) => {
      const close = 3 + index * 0.0001;
      return { date, open: close, high: close + 0.01, low: close - 0.01, close, volume: 1000, amount: 100_000 };
    });

    const runScan = async () => {
      const repository = scanRepositoryFixture();
      const loadDailyHistory = vi.fn(async () => deepBars);
      const progress: ManualEtfScanProgress[] = [];
      const pending = runManualEtfScan(
        new AbortController().signal,
        (snapshot) => progress.push(snapshot),
        scanDependencies(repository, items, loadDailyHistory),
        defaultFilterConfig(),
      );
      await vi.advanceTimersByTimeAsync(FULL_HISTORY_TIMEOUT_MS);
      const snapshot = await pending;
      return { snapshot, progress };
    };

    // Cold cohorts assign SH:510300 to Eastmoney and SH:510500 to BaoStock.
    const first = await runScan();
    expect(first.snapshot.rows).toHaveLength(2);
    expect(requestedBaoStockIds()).toHaveLength(1);
    expect(cancelledBaoStockIds()).toEqual(requestedBaoStockIds());
    expect(first.progress.at(-1)?.providerDiagnostics?.BaoStock.timeoutErrors).toBeGreaterThanOrEqual(1);

    // A blacklist/cooldown trip would skip BaoStock in the next scan with a
    // "BaoStock已熔断" error; a timeout must not suppress the provider.
    const second = await runScan();
    expect(second.snapshot.rows).toHaveLength(2);
    expect(requestedBaoStockIds()).toHaveLength(2);
    expect(cancelledBaoStockIds()).toEqual(requestedBaoStockIds());
    const issues = second.snapshot.rows.flatMap((row) => row.issues ?? []).join('；');
    expect(issues).not.toContain('已熔断');
    expect(issues).not.toContain('BAOSTOCK_BLACKLISTED');
  });
});
