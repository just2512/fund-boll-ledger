import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { fetchConfirmedTechnicalHistory, fetchNoAdjustTechnicalHistoryFromProvider } from './market-data';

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
});
