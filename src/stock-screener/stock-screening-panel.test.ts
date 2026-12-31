import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DailyBar } from '../etf-screener/history';
import type { OfficialStockListing } from './official-stock-universe';
import type {
  StockAdjustmentVerification,
  StockHistoryLoader,
  StockHistoryRequest,
  StockHistoryResult,
  StockHistorySeries,
} from './stock-history-contract';
import { STOCK_SCREENING_ADJUSTMENT } from './stock-history-contract';
import StockScreeningPanel, {
  MAX_STOCK_SCREENING_CODES,
  STOCK_SCREENING_CONCURRENCY_LIMIT,
  StockScreeningResults,
  parseStockCodeList,
  resolveListingsByCodes,
  resolveStockScreeningConcurrency,
  screenStocks,
} from './StockScreeningPanel';

const VERIFIED_QFQ: StockAdjustmentVerification = {
  status: 'verified',
  adjustment: 'qfq',
  evidenceRefsByAdjustment: {
    none: ['evidence:none'],
    qfq: ['evidence:qfq'],
    hfq: ['evidence:hfq'],
  },
};

function listing(overrides: Partial<OfficialStockListing> = {}): OfficialStockListing {
  return {
    assetType: 'stock',
    exchange: 'SSE',
    code: '600000',
    name: '测试股票',
    board: 'main',
    listingDate: '2000-01-01',
    listingStatus: 'listed',
    stStatus: 'not_st',
    delistingPeriod: 'unknown',
    suspensionStatus: 'unknown',
    statusEvidence: { listingStatus: null, stStatus: null, delistingPeriod: null, suspensionStatus: null },
    sourceEvidence: {
      exchange: 'SSE',
      endpoint: 'https://example.test/stocks',
      queryId: 'test',
      requestParams: {},
      requestedAt: null,
      responseSnapshotDate: null,
    },
    raw: {},
    ...overrides,
  };
}

function dates(count: number): string[] {
  const start = Date.UTC(2025, 0, 2);
  return Array.from({ length: count }, (_, index) =>
    new Date(start + index * 86_400_000).toISOString().slice(0, 10));
}

function completeBar(date: string, close: number, patch: Partial<DailyBar> = {}): DailyBar {
  return {
    date,
    open: Number((close * 0.98).toFixed(2)),
    high: Number((close * 1.02).toFixed(2)),
    low: Number((close * 0.95).toFixed(2)),
    close,
    volume: 1000,
    amount: 1_000_000,
    ...patch,
  };
}

function matchBars(): DailyBar[] {
  const day = dates(21);
  const closes = [
    ...Array.from({ length: 11 }, () => 20),
    ...Array.from({ length: 9 }, () => 10),
    120,
  ];
  return closes.map((close, index) => index === 20
    ? { date: day[index], open: 117.6, high: 122.4, low: 114, close: 120, volume: 5000, amount: 200_000_000 }
    : completeBar(day[index], close));
}

function historyOk(
  bars: readonly DailyBar[],
  overrides: Partial<StockHistorySeries> = {},
): StockHistoryResult {
  const series: StockHistorySeries = {
    code: '600000',
    exchange: 'SSE',
    adjustment: STOCK_SCREENING_ADJUSTMENT,
    provider: 'test-provider',
    parserVersion: 'test-parser-v1',
    bars,
    fetchedAt: '2026-12-31T00:00:00.000Z',
    sourceUrl: 'https://example.test/history/600000',
    barCount: bars.length,
    firstBarDate: bars[0]?.date ?? '',
    lastBarDate: bars[bars.length - 1]?.date ?? '',
    adjustmentVerification: VERIFIED_QFQ,
    ...overrides,
  };
  return { ok: true, history: series };
}

describe('parseStockCodeList', () => {
  it('splits on comma/whitespace/Chinese punctuation, validates 6-digit codes and dedupes', () => {
    const parsed = parseStockCodeList('600519, 000001\n600519；300750、abc 60051');
    expect(parsed.codes).toEqual(['600519', '000001', '300750']);
    expect(parsed.invalid).toEqual(['abc', '60051']);
    expect(parsed.duplicates).toBe(1);
    expect(parsed.truncated).toBe(0);
  });

  it('caps accepted codes at maxCodes and reports how many valid codes were dropped', () => {
    const parsed = parseStockCodeList('600001 600002 600003 600004 600005', 3);
    expect(parsed.codes).toEqual(['600001', '600002', '600003']);
    expect(parsed.truncated).toBe(2);
    expect(MAX_STOCK_SCREENING_CODES).toBe(20);
  });

  it('returns empty lists for empty input', () => {
    expect(parseStockCodeList('   \n  ')).toEqual({ codes: [], invalid: [], duplicates: 0, truncated: 0 });
  });
});

describe('resolveListingsByCodes', () => {
  it('resolves codes against official listings and reports missing codes explicitly', () => {
    const sse = listing({ exchange: 'SSE', code: '600000' });
    const szse = listing({ exchange: 'SZSE', code: '000001', name: '平安样本' });
    const resolution = resolveListingsByCodes(['000001', '600000', '999999'], [sse, szse]);
    expect(resolution.selected.map((item) => `${item.exchange}:${item.code}`)).toEqual(['SZSE:000001', 'SSE:600000']);
    expect(resolution.missing).toEqual(['999999']);
  });
});

function fakeLoader(handler: (request: StockHistoryRequest) => Promise<StockHistoryResult> | StockHistoryResult): StockHistoryLoader {
  return vi.fn(async (request: StockHistoryRequest) => handler(request));
}

describe('screenStocks — bounded sequential loading and real engine', () => {
  it('loads selected listings one by one with the frozen qfq contract and reports progress', async () => {
    const order: string[] = [];
    const requests: StockHistoryRequest[] = [];
    const loader: StockHistoryLoader = vi.fn(async (request: StockHistoryRequest) => {
      order.push(request.code);
      requests.push(request);
      return request.code === '600000'
        ? historyOk(matchBars())
        : historyOk(matchBars(), { code: '000001', exchange: 'SZSE' });
    });
    const progress: Array<{ completed: number; total: number }> = [];
    const listings = [
      listing({ exchange: 'SSE', code: '600000' }),
      listing({ exchange: 'SZSE', code: '000001', name: '平安样本' }),
    ];

    const result = await screenStocks({
      listings,
      loader,
      onProgress: (item) => progress.push(item),
    });

    expect(order).toEqual(['600000', '000001']);
    expect(loader).toHaveBeenCalledTimes(2);
    expect(requests.every((request) => request.adjustment === 'qfq')).toBe(true);
    expect(requests.map((request) => `${request.exchange}:${request.code}`)).toEqual(['SSE:600000', 'SZSE:000001']);
    expect(progress).toEqual([
      { completed: 1, total: 2 },
      { completed: 2, total: 2 },
    ]);
    expect(result.rows.map((row) => row.verdict)).toEqual(['MATCH', 'MATCH']);
    expect(result.summary.verdictCounts).toEqual({ MATCH: 2, NO_MATCH: 0, UNKNOWN: 0, EXCLUDED: 0 });
    expect(result.adjustment).toBe('qfq');
  });

  it('converts a throwing loader into HISTORY_UNAVAILABLE UNKNOWN instead of fabricating a result', async () => {
    const loader = fakeLoader(() => {
      throw new Error('boom');
    });
    const result = await screenStocks({ listings: [listing()], loader });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].verdict).toBe('UNKNOWN');
    expect(result.rows[0].unknownReasons).toEqual(['HISTORY_UNAVAILABLE:boom']);
    expect(result.summary.unknownReasonCounts).toEqual({ 'HISTORY_UNAVAILABLE:boom': 1 });
    expect(result.rows[0].strategyResults.every((item) => item.status !== 'MATCH' && item.status !== 'NO_MATCH')).toBe(true);
  });

  it('keeps unverified adjustment as UNKNOWN', async () => {
    const loader = fakeLoader(() => historyOk(matchBars(), {
      adjustmentVerification: { status: 'unknown', reason: '样本未核实' },
    }));
    const result = await screenStocks({ listings: [listing()], loader });
    expect(result.rows[0].verdict).toBe('UNKNOWN');
    expect(result.rows[0].unknownReasons[0]).toBe('STOCK_ADJUSTMENT_UNVERIFIED:样本未核实');
  });

  it('passes the abort signal to the loader and stops before loading the next listing', async () => {
    const controller = new AbortController();
    const seen: string[] = [];
    const loader: StockHistoryLoader = vi.fn(async (request: StockHistoryRequest) => {
      seen.push(request.code);
      expect(request.signal).toBe(controller.signal);
      controller.abort();
      return historyOk(matchBars());
    });
    await expect(screenStocks({
      listings: [listing({ code: '600000' }), listing({ code: '600001' })],
      loader,
      signal: controller.signal,
    })).rejects.toThrow('STOCK_SCREENING_ABORTED');
    expect(seen).toEqual(['600000']);
  });
});

interface PendingLoaderCall {
  code: string;
  signal: AbortSignal | undefined;
  resolve: (result: StockHistoryResult) => void;
  reject: (error: unknown) => void;
}

function controlledLoader() {
  const calls: PendingLoaderCall[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const loader: StockHistoryLoader = (request: StockHistoryRequest) => {
    inFlight += 1;
    if (inFlight > maxInFlight) maxInFlight = inFlight;
    return new Promise<StockHistoryResult>((resolve, reject) => {
      calls.push({
        code: request.code,
        signal: request.signal,
        resolve: (result) => {
          inFlight -= 1;
          resolve(result);
        },
        reject: (error) => {
          inFlight -= 1;
          reject(error);
        },
      });
    });
  };
  return { loader, calls, maxInFlight: () => maxInFlight };
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function codesFrom(start: number, count: number): OfficialStockListing[] {
  return Array.from({ length: count }, (_, index) => listing({ code: String(start + index) }));
}

describe('screenStocks — bounded concurrent loading', () => {
  it('overlaps loader calls up to the concurrency limit of 4 and never more', async () => {
    const controlled = controlledLoader();
    const listings = codesFrom(600000, 9);
    const progress: Array<{ completed: number; total: number }> = [];

    const run = screenStocks({ listings, loader: controlled.loader, onProgress: (item) => progress.push(item) });
    expect(controlled.calls.map((call) => call.code)).toEqual(['600000', '600001', '600002', '600003']);
    expect(controlled.maxInFlight()).toBe(4);

    for (let index = 0; index < listings.length; index += 1) {
      await flushMicrotasks();
      const expectedStarted = Math.min(STOCK_SCREENING_CONCURRENCY_LIMIT + index, listings.length);
      expect(controlled.calls).toHaveLength(expectedStarted);
      expect(controlled.maxInFlight()).toBeLessThanOrEqual(4);
      const call = controlled.calls[index];
      call.resolve(historyOk(matchBars(), { code: call.code }));
    }

    const result = await run;
    expect(controlled.maxInFlight()).toBe(4);
    expect(controlled.calls).toHaveLength(9);
    expect(progress).toEqual(Array.from({ length: 9 }, (_, index) => ({ completed: index + 1, total: 9 })));
    expect(result.rows.map((row) => row.code)).toEqual(listings.map((item) => item.code));
    expect(result.rows.every((row) => row.verdict === 'MATCH')).toBe(true);
  });

  it('keeps result rows in input order and progress monotonic when loaders complete out of order', async () => {
    const controlled = controlledLoader();
    const listings = codesFrom(600000, 6);
    const progress: Array<{ completed: number; total: number }> = [];
    const completionOrder: string[] = [];

    const run = screenStocks({
      listings,
      loader: controlled.loader,
      onProgress: (item) => progress.push(item),
    });
    expect(controlled.calls.map((call) => call.code)).toEqual(['600000', '600001', '600002', '600003']);

    const finish = (codeIndex: number) => {
      const call = controlled.calls[codeIndex];
      completionOrder.push(call.code);
      call.resolve(historyOk(matchBars(), { code: call.code }));
    };

    // Complete in reverse order: 3, 2, 1, 0; slots freed start 4 and 5; then 5, 4.
    finish(3);
    await flushMicrotasks();
    finish(2);
    await flushMicrotasks();
    finish(1);
    await flushMicrotasks();
    finish(0);
    await flushMicrotasks();
    finish(5);
    await flushMicrotasks();
    finish(4);

    const result = await run;
    expect(controlled.calls.map((call) => call.code)).toEqual(['600000', '600001', '600002', '600003', '600004', '600005']);
    expect(result.rows.map((row) => row.code)).toEqual(listings.map((item) => item.code));
    expect(result.rows.every((row) => row.verdict === 'MATCH')).toBe(true);
    expect(progress).toEqual([
      { completed: 1, total: 6 },
      { completed: 2, total: 6 },
      { completed: 3, total: 6 },
      { completed: 4, total: 6 },
      { completed: 5, total: 6 },
      { completed: 6, total: 6 },
    ]);
    expect(completionOrder).toEqual(['600003', '600002', '600001', '600000', '600005', '600004']);
  });

  it('starts all listings concurrently when fewer than the concurrency limit', async () => {
    const controlled = controlledLoader();
    const run = screenStocks({ listings: codesFrom(600000, 2), loader: controlled.loader });
    expect(controlled.calls.map((call) => call.code)).toEqual(['600000', '600001']);
    expect(controlled.maxInFlight()).toBe(2);
    for (const call of controlled.calls) call.resolve(historyOk(matchBars(), { code: call.code }));
    const result = await run;
    expect(result.rows.map((row) => row.verdict)).toEqual(['MATCH', 'MATCH']);
  });

  it('returns an empty result without calling the loader for an empty listing list', async () => {
    const loader = vi.fn();
    const result = await screenStocks({ listings: [], loader });
    expect(loader).not.toHaveBeenCalled();
    expect(result.rows).toEqual([]);
    expect(result.summary.total).toBe(0);
  });

  it('isolates one throwing loader to its own UNKNOWN row without aborting the others', async () => {
    const loader: StockHistoryLoader = vi.fn(async (request: StockHistoryRequest) => {
      if (request.code === '600001') throw new Error('boom');
      return historyOk(matchBars(), { code: request.code });
    });
    const result = await screenStocks({ listings: codesFrom(600000, 4), loader });
    expect(result.rows.map((row) => row.code)).toEqual(['600000', '600001', '600002', '600003']);
    expect(result.rows.map((row) => row.verdict)).toEqual(['MATCH', 'UNKNOWN', 'MATCH', 'MATCH']);
    expect(result.rows[1].unknownReasons).toEqual(['HISTORY_UNAVAILABLE:boom']);
    expect(result.summary.verdictCounts).toEqual({ MATCH: 3, NO_MATCH: 0, UNKNOWN: 1, EXCLUDED: 0 });
  });

  it('rejects immediately without calling the loader when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const loader = vi.fn();
    await expect(screenStocks({
      listings: codesFrom(600000, 3),
      loader,
      signal: controller.signal,
    })).rejects.toThrow('STOCK_SCREENING_ABORTED');
    expect(loader).not.toHaveBeenCalled();
  });

  it('passes the signal to in-flight loaders, starts no new tasks after abort and never turns aborted errors into UNKNOWN', async () => {
    const controller = new AbortController();
    const controlled = controlledLoader();
    const progress: Array<{ completed: number; total: number }> = [];

    const run = screenStocks({
      listings: codesFrom(600000, 6),
      loader: controlled.loader,
      signal: controller.signal,
      onProgress: (item) => progress.push(item),
    });
    expect(controlled.calls).toHaveLength(4);
    expect(controlled.calls.every((call) => call.signal === controller.signal)).toBe(true);

    controller.abort();
    await flushMicrotasks();
    expect(controlled.calls).toHaveLength(4);

    controlled.calls[0].reject(new Error('aborted request'));
    controlled.calls[1].resolve(historyOk(matchBars(), { code: '600001' }));
    controlled.calls[2].reject(new Error('aborted request'));
    controlled.calls[3].resolve(historyOk(matchBars(), { code: '600003' }));

    await expect(run).rejects.toThrow('STOCK_SCREENING_ABORTED');
    expect(controlled.calls).toHaveLength(4);
    expect(progress).toEqual([]);
  });

  it('allows a smaller injected concurrency and caps any larger request at the provider limit', async () => {
    expect(STOCK_SCREENING_CONCURRENCY_LIMIT).toBe(4);
    expect(resolveStockScreeningConcurrency()).toBe(4);
    expect(resolveStockScreeningConcurrency(2)).toBe(2);
    expect(resolveStockScreeningConcurrency(100)).toBe(4);
    expect(resolveStockScreeningConcurrency(Number.POSITIVE_INFINITY)).toBe(4);
    expect(resolveStockScreeningConcurrency(Number.NaN)).toBe(4);
    expect(resolveStockScreeningConcurrency(0)).toBe(1);

    const lowered = controlledLoader();
    const loweredRun = screenStocks({ listings: codesFrom(600000, 5), loader: lowered.loader, concurrency: 2 });
    expect(lowered.calls).toHaveLength(2);
    expect(lowered.maxInFlight()).toBe(2);
    for (let index = 0; index < 5; index += 1) {
      await flushMicrotasks();
      const call = lowered.calls[index];
      call.resolve(historyOk(matchBars(), { code: call.code }));
    }
    const loweredResult = await loweredRun;
    expect(loweredResult.rows.map((row) => row.code)).toEqual(codesFrom(600000, 5).map((item) => item.code));
    expect(lowered.maxInFlight()).toBe(2);

    const capped = controlledLoader();
    const cappedRun = screenStocks({ listings: codesFrom(600000, 6), loader: capped.loader, concurrency: 100 });
    expect(capped.calls).toHaveLength(4);
    expect(capped.maxInFlight()).toBe(4);
    for (let index = 0; index < 6; index += 1) {
      await flushMicrotasks();
      const call = capped.calls[index];
      call.resolve(historyOk(matchBars(), { code: call.code }));
    }
    await cappedRun;
    expect(capped.maxInFlight()).toBe(4);
  });

  it('processes the full 20-stock cap with max in-flight 4, stable order and monotonic progress', async () => {
    const controlled = controlledLoader();
    const listings = codesFrom(600000, MAX_STOCK_SCREENING_CODES);
    const progress: Array<{ completed: number; total: number }> = [];
    const run = screenStocks({ listings, loader: controlled.loader, onProgress: (item) => progress.push(item) });
    expect(controlled.calls).toHaveLength(4);

    for (let index = 0; index < listings.length; index += 1) {
      await flushMicrotasks();
      const call = controlled.calls[index];
      call.resolve(historyOk(matchBars(), { code: call.code }));
      await flushMicrotasks();
      expect(progress[index]).toEqual({ completed: index + 1, total: 20 });
      expect(controlled.maxInFlight()).toBeLessThanOrEqual(4);
    }

    const result = await run;
    expect(controlled.maxInFlight()).toBe(4);
    expect(controlled.calls).toHaveLength(20);
    expect(progress).toEqual(Array.from({ length: 20 }, (_, index) => ({ completed: index + 1, total: 20 })));
    expect(result.rows.map((row) => row.code)).toEqual(listings.map((item) => item.code));
    expect(result.summary.total).toBe(20);
    expect(result.summary.verdictCounts.MATCH).toBe(20);
  });
});

describe('StockScreeningPanel SSR rendering', () => {
  it('shows an explicit unavailable notice when no stockHistoryLoader is injected', () => {
    const markup = renderToStaticMarkup(createElement(StockScreeningPanel, {}));
    expect(markup).toContain('stock-screening-loader-missing');
    expect(markup).toContain('未配置股票历史加载器');
    expect(markup).toContain('股票筛选暂不可用');
    expect(markup).not.toContain('data-testid="stock-screening-run"');
    expect(markup).toContain('不会显示任何股票结果');
  });

  it('renders the stock screening controls when a loader is injected and keeps results empty until run', () => {
    const loader: StockHistoryLoader = async () => historyOk(matchBars());
    const markup = renderToStaticMarkup(createElement(StockScreeningPanel, { stockHistoryLoader: loader }));
    expect(markup).not.toContain('stock-screening-loader-missing');
    expect(markup).toContain('加载官方股票池');
    expect(markup).toContain('data-testid="stock-screening-run"');
    expect(markup).toContain('股票筛选结果');
    expect(markup).toContain('尚未筛选');
    expect(markup).toContain('股票结果不写入基金账本');
    expect(markup).toContain('qfq');
  });

  it('renders MATCH, UNKNOWN and EXCLUDED rows with strategy outcomes, adjustment verification and reasons', async () => {
    const loader: StockHistoryLoader = vi.fn(async (request: StockHistoryRequest) => {
      if (request.code === '600000') return historyOk(matchBars());
      if (request.code === '600001') throw new Error('NETWORK_DOWN');
      return historyOk(matchBars(), { code: '600002' });
    });
    const result = await screenStocks({
      listings: [
        listing({ code: '600000', name: '匹配样本' }),
        listing({ code: '600001', name: '失败样本' }),
        listing({ code: '600002', name: 'ST样本', stStatus: 'st' }),
      ],
      loader,
    });
    const markup = renderToStaticMarkup(createElement(StockScreeningResults, { result }));

    expect(markup).toContain('data-testid="stock-screening-summary"');
    expect(markup).toContain('匹配样本');
    expect(markup).toContain('失败样本');
    expect(markup).toContain('ST样本');
    expect(markup).toContain('上交所');
    expect(markup).toContain('主板');
    expect(markup).toContain('qfq');
    expect(markup).toContain('已验证(qfq)');
    expect(markup).toContain('test-provider');
    expect(markup).toContain('Sequoia-X 均线放量');
    expect(markup).toContain('Sequoia-X 海龟突破');
    expect(markup).toContain('Sequoia-X 高紧旗形');
    expect(markup).toContain('均线多头排列');
    expect(markup).toContain('不适用');
    expect(markup).toContain('HISTORY_UNAVAILABLE:NETWORK_DOWN');
    expect(markup).toContain('STOCK_STATUS_EXCLUDED:st');
    expect(markup).toContain('data-testid="stock-screening-verdict-SSE-600000"');
    expect(markup).toContain('>匹配<');
    expect(markup).toContain('>无法判断<');
    expect(markup).toContain('>已排除<');
    expect(markup).toContain('ST/*ST(st)');
    expect(markup).toContain('不会写入基金账本（Fund）');
  });
});
