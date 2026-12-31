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
  StockScreeningResults,
  parseStockCodeList,
  resolveListingsByCodes,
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
