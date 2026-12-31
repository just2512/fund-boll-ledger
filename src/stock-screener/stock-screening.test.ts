import { describe, expect, it } from 'vitest';
import type { DailyBar } from '../etf-screener/history';
import type { StrategyResult } from '../etf-screener/types';
import type { OfficialStockListing } from './official-stock-universe';
import {
  STOCK_SCREENING_ADJUSTMENT,
  type StockAdjustmentVerification,
  type StockHistoryResult,
  type StockHistorySeries,
} from './stock-history-contract';
import {
  STOCK_SCREENING_STRATEGY_DEFINITIONS,
  buildStockScreeningResult,
  evaluateStockScreening,
  summarizeStockScreening,
  type StockScreeningRow,
} from './stock-screening';

const MA_VOLUME = 'sequoia-ma-volume';
const TURTLE = 'sequoia-turtle-trade';
const HIGH_TIGHT_FLAG = 'sequoia-high-tight-flag';
const MA_ALIGNMENT = 'ma-alignment';

const VERIFIED_QFQ: StockAdjustmentVerification = {
  status: 'verified',
  adjustment: 'qfq',
  evidenceRefsByAdjustment: {
    none: ['evidence:adjustment:none'],
    qfq: ['evidence:adjustment:qfq'],
    hfq: ['evidence:adjustment:hfq'],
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

/**
 * 确定性 MATCH fixture（21 根完整 OHLCV）：
 * bars 0..10 close=20（11 根），bars 11..19 close=10（9 根），bar 20 close=120、放量、amount 2 亿。
 * - MaVolume：前一根 MA5(10) < MA20(15.5)，最新 MA5(32) > MA20(20.5) 且量能 5000 > 1200×1.5 → MATCH
 * - TurtleTrade：最新 120 > 前 20 根最高 20.4、amount 2 亿 > 1 亿、阳线、高于前收 → MATCH
 * - MA_ALIGNMENT：MA5(32) > MA10(21) > MA20(20.5) → MATCH
 * - HighTightFlag：仅 ETF → N/A
 */
function matchBars(): DailyBar[] {
  const day = dates(21);
  const closes = [
    ...Array.from({ length: 11 }, () => 20),
    ...Array.from({ length: 9 }, () => 10),
    120,
  ];
  return closes.map((close, index) => {
    if (index === 20) {
      return {
        date: day[index],
        open: 117.6,
        high: 122.4,
        low: 114,
        close: 120,
        volume: 5000,
        amount: 200_000_000,
      };
    }
    return completeBar(day[index], close);
  });
}

/** 21 根横盘：三个适用策略均 NO_MATCH。 */
function flatBars(): DailyBar[] {
  return dates(21).map((date) => completeBar(date, 10));
}

/** 20 根单调上升：MA_ALIGNMENT MATCH，但 MaVolume/Turtle 需要 21 根 → UNKNOWN。 */
function rising20Bars(): DailyBar[] {
  return dates(20).map((date, index) => completeBar(date, 10 + 0.5 * index));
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

function historyFailed(error = 'HTTP_500'): StockHistoryResult {
  return { ok: false, code: '600000', exchange: 'SSE', adjustment: STOCK_SCREENING_ADJUSTMENT, error };
}

function strategyResult(row: StockScreeningRow, strategyId: string): StrategyResult {
  const result = row.strategyResults.find((item) => item.strategyId === strategyId);
  if (!result) throw new Error(`missing strategy ${strategyId}`);
  return result;
}

function unknownReason(row: StockScreeningRow, strategyId: string): string {
  const result = strategyResult(row, strategyId);
  expect(result.status).toBe('UNKNOWN');
  return result.status === 'UNKNOWN' ? result.reason : '';
}

describe('stock screening engine: verified adjustment + complete OHLCV', () => {
  it('produces real MATCH results for all applicable stock strategies and N/A for high-tight-flag', () => {
    const row = evaluateStockScreening({ listing: listing(), history: historyOk(matchBars()) });

    expect(row.assetType).toBe('stock');
    expect(row.exchange).toBe('SSE');
    expect(row.code).toBe('600000');
    expect(row.name).toBe('测试股票');
    expect(row.board).toBe('main');
    expect(row.instrumentStatus).toBe('active');
    expect(row.adjustment).toBe('qfq');
    expect(row.adjustmentVerification?.status).toBe('verified');
    expect(row.provider).toBe('test-provider');
    expect(row.parserVersion).toBe('test-parser-v1');
    expect(row.sourceUrl).toBe('https://example.test/history/600000');
    expect(row.barCount).toBe(21);
    expect(row.firstBarDate).toBe(dates(21)[0]);
    expect(row.lastBarDate).toBe(dates(21)[20]);
    expect(row.asOfDate).toBeNull();
    expect(row.excluded).toBe(false);
    expect(row.exclusionReasons).toEqual([]);

    expect(strategyResult(row, MA_VOLUME).status).toBe('MATCH');
    expect(strategyResult(row, TURTLE).status).toBe('MATCH');
    expect(strategyResult(row, MA_ALIGNMENT).status).toBe('MATCH');
    expect(strategyResult(row, HIGH_TIGHT_FLAG)).toMatchObject({
      status: 'N/A',
      reason: 'STRATEGY_NOT_SUPPORTED_FOR_ASSET',
    });

    expect(row.aggregate.status).toBe('MATCH');
    expect(row.aggregate.includedStrategyIds).toEqual([MA_VOLUME, TURTLE, MA_ALIGNMENT]);
    expect(row.aggregate.excludedStrategyIds).toEqual([HIGH_TIGHT_FLAG]);
    expect(row.verdict).toBe('MATCH');
    expect(row.unknownReasons).toEqual([]);
  });

  it('produces real NO_MATCH when verified complete history fails every stock strategy', () => {
    const row = evaluateStockScreening({ listing: listing(), history: historyOk(flatBars()) });

    expect(strategyResult(row, MA_VOLUME).status).toBe('NO_MATCH');
    expect(strategyResult(row, TURTLE).status).toBe('NO_MATCH');
    expect(strategyResult(row, MA_ALIGNMENT).status).toBe('NO_MATCH');
    expect(strategyResult(row, HIGH_TIGHT_FLAG).status).toBe('N/A');
    expect(row.aggregate.status).toBe('NO_MATCH');
    expect(row.verdict).toBe('NO_MATCH');
    expect(row.unknownReasons).toEqual([]);
  });

  it('supports SZSE listings when history identity matches', () => {
    const szseListing = listing({ exchange: 'SZSE', code: '000001', name: '平安样本', board: 'main' });
    const history = historyOk(matchBars(), { exchange: 'SZSE', code: '000001' });
    const row = evaluateStockScreening({ listing: szseListing, history });
    expect(row.exchange).toBe('SZSE');
    expect(row.code).toBe('000001');
    expect(row.verdict).toBe('MATCH');
  });

  it('exposes the shared strategy definitions used by the stock pipeline', () => {
    expect(STOCK_SCREENING_STRATEGY_DEFINITIONS.map((definition) => definition.id))
      .toEqual([MA_VOLUME, TURTLE, HIGH_TIGHT_FLAG, MA_ALIGNMENT]);
  });
});

describe('stock screening engine: pre-gates never produce MATCH/NO_MATCH', () => {
  function expectAllApplicableUnknown(row: StockScreeningRow, expectedReason: string): void {
    for (const strategyId of [MA_VOLUME, TURTLE, MA_ALIGNMENT]) {
      expect(unknownReason(row, strategyId)).toBe(expectedReason);
    }
    expect(strategyResult(row, HIGH_TIGHT_FLAG).status).toBe('N/A');
    expect(row.aggregate.status).toBe('UNKNOWN');
    expect(row.verdict).toBe('UNKNOWN');
    for (const result of row.strategyResults) {
      expect(result.status).not.toBe('MATCH');
      expect(result.status).not.toBe('NO_MATCH');
    }
  }

  it('history ok=false → HISTORY_UNAVAILABLE with detail', () => {
    const row = evaluateStockScreening({ listing: listing(), history: historyFailed() });
    expectAllApplicableUnknown(row, 'HISTORY_UNAVAILABLE:HTTP_500');
    expect(row.adjustment).toBe('qfq');
    expect(row.adjustmentVerification).toBeNull();
    expect(row.provider).toBeNull();
    expect(row.barCount).toBe(0);
    expect(row.firstBarDate).toBeNull();
    expect(row.lastBarDate).toBeNull();
    expect(row.unknownReasons).toEqual(['HISTORY_UNAVAILABLE:HTTP_500']);
  });

  it('adjustmentVerification unknown → STOCK_ADJUSTMENT_UNVERIFIED with reason', () => {
    const history = historyOk(matchBars(), {
      adjustmentVerification: { status: 'unknown', reason: '复权样本不足' },
    });
    const row = evaluateStockScreening({ listing: listing(), history });
    expectAllApplicableUnknown(row, 'STOCK_ADJUSTMENT_UNVERIFIED:复权样本不足');
  });

  it('adjustmentVerification unknown without reason still carries explicit generic reason', () => {
    const history = historyOk(matchBars(), {
      adjustmentVerification: { status: 'unknown', reason: '   ' },
    });
    const row = evaluateStockScreening({ listing: listing(), history });
    expectAllApplicableUnknown(row, 'STOCK_ADJUSTMENT_UNVERIFIED');
  });

  it('history adjustment != qfq → STOCK_ADJUSTMENT_MISMATCH', () => {
    const verification: StockAdjustmentVerification = {
      status: 'verified',
      adjustment: 'none',
      evidenceRefsByAdjustment: {
        none: ['evidence:none'],
        qfq: ['evidence:qfq'],
        hfq: ['evidence:hfq'],
      },
    };
    const history = historyOk(matchBars(), { adjustment: 'none', adjustmentVerification: verification });
    const row = evaluateStockScreening({ listing: listing(), history });
    expectAllApplicableUnknown(row, 'STOCK_ADJUSTMENT_MISMATCH:expected=qfq,actual=none');
    expect(row.adjustment).toBe('none');
  });

  it('verification.adjustment does not match series adjustment → STOCK_ADJUSTMENT_UNVERIFIED', () => {
    const verification: StockAdjustmentVerification = {
      status: 'verified',
      adjustment: 'hfq',
      evidenceRefsByAdjustment: {
        none: ['evidence:none'],
        qfq: ['evidence:qfq'],
        hfq: ['evidence:hfq'],
      },
    };
    const history = historyOk(matchBars(), { adjustmentVerification: verification });
    const row = evaluateStockScreening({ listing: listing(), history });
    expectAllApplicableUnknown(row, 'STOCK_ADJUSTMENT_UNVERIFIED:adjustment_mismatch:expected=qfq,actual=hfq');
  });

  it('verified adjustment without evidence refs is not trusted', () => {
    const verification: StockAdjustmentVerification = {
      status: 'verified',
      adjustment: 'qfq',
      evidenceRefsByAdjustment: { none: ['a'], qfq: [], hfq: ['c'] },
    };
    const history = historyOk(matchBars(), { adjustmentVerification: verification });
    const row = evaluateStockScreening({ listing: listing(), history });
    expectAllApplicableUnknown(row, 'STOCK_ADJUSTMENT_UNVERIFIED:missing_evidence_refs');
  });

  it('history identity mismatch (code or exchange) → STOCK_IDENTITY_MISMATCH', () => {
    const codeMismatch = evaluateStockScreening({
      listing: listing(),
      history: historyOk(matchBars(), { code: '600001' }),
    });
    expectAllApplicableUnknown(codeMismatch, 'STOCK_IDENTITY_MISMATCH:expected=SSE:600000,actual=SSE:600001');

    const exchangeMismatch = evaluateStockScreening({
      listing: listing(),
      history: historyOk(matchBars(), { exchange: 'SZSE' }),
    });
    expectAllApplicableUnknown(exchangeMismatch, 'STOCK_IDENTITY_MISMATCH:expected=SSE:600000,actual=SZSE:600000');
  });

  it('invalid asOfDate → INVALID_AS_OF_DATE', () => {
    const row = evaluateStockScreening({ listing: listing(), history: historyOk(matchBars()), asOfDate: '2026-02-30' });
    expectAllApplicableUnknown(row, 'INVALID_AS_OF_DATE');
    expect(row.barCount).toBe(0);
    expect(row.lastBarDate).toBeNull();
    expect(row.asOfDate).toBe('2026-02-30');
  });
});

describe('stock screening engine: readiness UNKNOWN for data quality and history length', () => {
  it('insufficient history → UNKNOWN INSUFFICIENT_HISTORY for every applicable strategy', () => {
    const shortBars = matchBars().slice(0, 5);
    const row = evaluateStockScreening({ listing: listing(), history: historyOk(shortBars) });
    expect(unknownReason(row, MA_VOLUME)).toBe('INSUFFICIENT_HISTORY:required=21,available=5');
    expect(unknownReason(row, TURTLE)).toBe('INSUFFICIENT_HISTORY:required=21,available=5');
    expect(unknownReason(row, MA_ALIGNMENT)).toBe('INSUFFICIENT_HISTORY:required=20,available=5');
    expect(strategyResult(row, HIGH_TIGHT_FLAG).status).toBe('N/A');
    expect(row.verdict).toBe('UNKNOWN');
    expect(row.strategyResults.every((result) => result.status !== 'MATCH' && result.status !== 'NO_MATCH')).toBe(true);
  });

  it('missing OHLCV (close-only bars) → UNKNOWN MISSING_FIELD, even where closes alone would align', () => {
    // matchBars 的收盘序列本身满足 MA5 > MA10 > MA20；close-only 不得因此产出 MATCH。
    const closeOnly = matchBars().map((bar) => ({ date: bar.date, close: bar.close }));
    const row = evaluateStockScreening({ listing: listing(), history: historyOk(closeOnly) });
    expect(unknownReason(row, MA_VOLUME)).toBe('MISSING_FIELD:open,high,low,close,volume,amount');
    expect(unknownReason(row, TURTLE)).toBe('MISSING_FIELD:open,high,low,close,volume,amount');
    expect(unknownReason(row, MA_ALIGNMENT)).toBe('MISSING_FIELD:close');
    expect(strategyResult(row, HIGH_TIGHT_FLAG).status).toBe('N/A');
    expect(row.verdict).toBe('UNKNOWN');
  });

  it('one bar missing a single OHLCV field invalidates the strict stock window', () => {
    const bars = matchBars();
    const { amount: _amount, ...withoutAmount } = bars[19];
    bars[19] = withoutAmount;
    const row = evaluateStockScreening({ listing: listing(), history: historyOk(bars) });
    expect(unknownReason(row, MA_VOLUME)).toBe('MISSING_FIELD:open,high,low,close,volume,amount');
    expect(unknownReason(row, MA_ALIGNMENT)).toBe('MISSING_FIELD:close');
    expect(row.verdict).toBe('UNKNOWN');
  });

  it('invalid bar date / duplicate unordered dates → UNKNOWN INVALID_HISTORY from existing prepareSeries', () => {
    const badDateBars = matchBars();
    badDateBars[5] = { ...badDateBars[5], date: '2026/01/01' };
    const badDateRow = evaluateStockScreening({ listing: listing(), history: historyOk(badDateBars) });
    expect(unknownReason(badDateRow, MA_VOLUME)).toBe('INVALID_HISTORY:2026/01/01');
    expect(unknownReason(badDateRow, MA_ALIGNMENT)).toBe('INVALID_HISTORY:2026/01/01');
    expect(badDateRow.verdict).toBe('UNKNOWN');

    const duplicateBars = matchBars();
    duplicateBars[6] = { ...duplicateBars[6], date: duplicateBars[5].date };
    const duplicateRow = evaluateStockScreening({ listing: listing(), history: historyOk(duplicateBars) });
    expect(unknownReason(duplicateRow, MA_VOLUME)).toBe(`INVALID_HISTORY:duplicate_or_unordered:${duplicateBars[5].date}`);
    expect(duplicateRow.verdict).toBe('UNKNOWN');
  });
});

describe('stock screening engine: asOfDate filtering', () => {
  it('filters out future bars so future strength cannot affect the verdict', () => {
    const bars = matchBars();
    const day = dates(21);
    const full = evaluateStockScreening({ listing: listing(), history: historyOk(bars) });
    expect(full.verdict).toBe('MATCH');

    const asOf19 = evaluateStockScreening({
      listing: listing(),
      history: historyOk(bars),
      asOfDate: day[19],
    });
    expect(asOf19.barCount).toBe(20);
    expect(asOf19.firstBarDate).toBe(day[0]);
    expect(asOf19.lastBarDate).toBe(day[19]);
    expect(unknownReason(asOf19, MA_VOLUME)).toBe('INSUFFICIENT_HISTORY:required=21,available=20');
    expect(unknownReason(asOf19, TURTLE)).toBe('INSUFFICIENT_HISTORY:required=21,available=20');
    expect(strategyResult(asOf19, MA_ALIGNMENT).status).toBe('NO_MATCH');
    expect(asOf19.verdict).not.toBe('MATCH');
  });

  it('earlier asOfDate leaves every applicable strategy UNKNOWN', () => {
    const day = dates(21);
    const row = evaluateStockScreening({
      listing: listing(),
      history: historyOk(matchBars()),
      asOfDate: day[10],
    });
    expect(row.barCount).toBe(11);
    expect(row.lastBarDate).toBe(day[10]);
    expect(unknownReason(row, MA_ALIGNMENT)).toBe('INSUFFICIENT_HISTORY:required=20,available=11');
    expect(row.verdict).toBe('UNKNOWN');
  });

  it('asOfDate on the last bar behaves like the full series', () => {
    const day = dates(21);
    const row = evaluateStockScreening({
      listing: listing(),
      history: historyOk(matchBars()),
      asOfDate: day[20],
    });
    expect(row.barCount).toBe(21);
    expect(row.verdict).toBe('MATCH');
  });
});

describe('stock screening engine: stock status policy, identity and counts', () => {
  it('ST listing is excluded by default and cannot be MATCH', () => {
    const row = evaluateStockScreening({
      listing: listing({ stStatus: 'st', name: 'ST测试' }),
      history: historyOk(matchBars()),
    });
    expect(row.excluded).toBe(true);
    expect(row.exclusionReasons).toEqual(['st']);
    expect(row.verdict).toBe('EXCLUDED');
    expect(unknownReason(row, MA_VOLUME)).toBe('STOCK_STATUS_EXCLUDED:st');
    expect(unknownReason(row, TURTLE)).toBe('STOCK_STATUS_EXCLUDED:st');
    expect(unknownReason(row, MA_ALIGNMENT)).toBe('STOCK_STATUS_EXCLUDED:st');
    expect(strategyResult(row, HIGH_TIGHT_FLAG).status).toBe('N/A');
    expect(row.aggregate.status).toBe('UNKNOWN');
    expect(row.strategyResults.every((result) => result.status !== 'MATCH' && result.status !== 'NO_MATCH')).toBe(true);
  });

  it('delisted listing → excluded + readiness UNKNOWN INSTRUMENT_DELISTED', () => {
    const row = evaluateStockScreening({
      listing: listing({ listingStatus: 'delisted' }),
      history: historyOk(matchBars()),
    });
    expect(row.instrumentStatus).toBe('delisted');
    expect(row.excluded).toBe(true);
    expect(row.exclusionReasons).toEqual(['not_listed']);
    expect(row.verdict).toBe('EXCLUDED');
    expect(unknownReason(row, MA_VOLUME)).toBe('INSTRUMENT_DELISTED');
    expect(row.aggregate.status).toBe('UNKNOWN');
  });

  it('suspended listing → excluded + readiness UNKNOWN INSTRUMENT_SUSPENDED', () => {
    const row = evaluateStockScreening({
      listing: listing({ suspensionStatus: 'suspended' }),
      history: historyOk(matchBars()),
    });
    expect(row.instrumentStatus).toBe('suspended');
    expect(row.excluded).toBe(true);
    expect(row.exclusionReasons).toEqual(['suspended']);
    expect(row.verdict).toBe('EXCLUDED');
    expect(unknownReason(row, MA_VOLUME)).toBe('INSTRUMENT_SUSPENDED');
  });

  it('unknown listing status stays UNKNOWN with explicit reason and is not guessed', () => {
    const row = evaluateStockScreening({
      listing: listing({ listingStatus: 'unknown' }),
      history: historyOk(matchBars()),
    });
    expect(row.instrumentStatus).toBe('unknown');
    expect(row.excluded).toBe(false);
    expect(row.verdict).toBe('UNKNOWN');
    expect(unknownReason(row, MA_VOLUME)).toBe('INSTRUMENT_STATUS_UNKNOWN');
    expect(unknownReason(row, MA_ALIGNMENT)).toBe('INSTRUMENT_STATUS_UNKNOWN');
  });

  it('unknown status fields are counted, and strict policy can exclude them with explicit reasons', () => {
    const defaultRow = evaluateStockScreening({ listing: listing(), history: historyOk(matchBars()) });
    expect(defaultRow.excluded).toBe(false);
    expect(defaultRow.verdict).toBe('MATCH');

    const strictRow = evaluateStockScreening({
      listing: listing(),
      history: historyOk(matchBars()),
      options: { statusPolicy: { excludeUnknownStatuses: true } },
    });
    expect(strictRow.excluded).toBe(true);
    expect(strictRow.exclusionReasons).toEqual(['delisting_period_status_unknown', 'suspended_status_unknown']);
    expect(strictRow.verdict).toBe('EXCLUDED');

    const summary = summarizeStockScreening([defaultRow, strictRow]);
    expect(summary.unknownStatusCounts).toEqual({
      stStatus: 0,
      delistingPeriod: 2,
      suspensionStatus: 2,
      listingStatus: 0,
    });
  });

  it('delisting period listing is marked delisted by readiness and excluded', () => {
    const row = evaluateStockScreening({
      listing: listing({ delistingPeriod: 'yes' }),
      history: historyOk(matchBars()),
    });
    expect(row.instrumentStatus).toBe('delisted');
    expect(row.excluded).toBe(true);
    expect(row.exclusionReasons).toEqual(['delisting_period']);
    expect(unknownReason(row, MA_VOLUME)).toBe('INSTRUMENT_DELISTED');
  });
});

describe('stock screening engine: aggregation semantics', () => {
  it('AND: one applicable UNKNOWN with the rest MATCH yields UNKNOWN (never NO_MATCH)', () => {
    const row = evaluateStockScreening({ listing: listing(), history: historyOk(rising20Bars()) });
    expect(strategyResult(row, MA_ALIGNMENT).status).toBe('MATCH');
    expect(unknownReason(row, MA_VOLUME)).toBe('INSUFFICIENT_HISTORY:required=21,available=20');
    expect(unknownReason(row, TURTLE)).toBe('INSUFFICIENT_HISTORY:required=21,available=20');
    expect(strategyResult(row, HIGH_TIGHT_FLAG).status).toBe('N/A');
    expect(row.aggregate).toMatchObject({
      status: 'UNKNOWN',
      includedStrategyIds: [MA_VOLUME, TURTLE, MA_ALIGNMENT],
      excludedStrategyIds: [HIGH_TIGHT_FLAG],
      reason: 'INSUFFICIENT_HISTORY:required=21,available=20',
    });
    expect(row.verdict).toBe('UNKNOWN');
  });

  it('AND: N/A is excluded and all applicable MATCH yields MATCH', () => {
    const row = evaluateStockScreening({ listing: listing(), history: historyOk(matchBars()) });
    expect(row.aggregate.includedStrategyIds).toEqual([MA_VOLUME, TURTLE, MA_ALIGNMENT]);
    expect(row.aggregate.excludedStrategyIds).toEqual([HIGH_TIGHT_FLAG]);
    expect(row.verdict).toBe('MATCH');
  });

  it('OR option keeps the shared aggregate semantics (MATCH dominates UNKNOWN)', () => {
    const row = evaluateStockScreening({
      listing: listing(),
      history: historyOk(rising20Bars()),
      options: { combine: 'OR' },
    });
    expect(row.aggregate.status).toBe('MATCH');
    expect(row.verdict).toBe('MATCH');
  });
});

describe('stock screening engine: result model, summary and immutability', () => {
  it('builds an immutable, JSON-serializable result with per-reason counts', () => {
    const rows = [
      evaluateStockScreening({ listing: listing(), history: historyOk(matchBars()) }),
      evaluateStockScreening({
        listing: listing({ code: '600001', name: 'ST样本', stStatus: 'st' }),
        history: historyOk(matchBars(), { code: '600001' }),
      }),
      evaluateStockScreening({
        listing: listing({ code: '600002', name: '失败样本' }),
        history: {
          ok: false,
          code: '600002',
          exchange: 'SSE',
          adjustment: STOCK_SCREENING_ADJUSTMENT,
          error: 'NETWORK_DOWN',
        },
      }),
    ];
    const result = buildStockScreeningResult(rows, '2026-12-31');

    expect(result.schemaVersion).toBe(1);
    expect(result.assetType).toBe('stock');
    expect(result.adjustment).toBe('qfq');
    expect(result.asOfDate).toBe('2026-12-31');
    expect(result.summary.total).toBe(3);
    expect(result.summary.verdictCounts).toEqual({ MATCH: 1, NO_MATCH: 0, UNKNOWN: 1, EXCLUDED: 1 });
    expect(result.summary.excluded).toBe(1);
    expect(result.summary.exclusionReasonCounts).toEqual({ st: 1 });
    expect(result.summary.unknownReasonCounts).toEqual({
      'STOCK_STATUS_EXCLUDED:st': 1,
      'HISTORY_UNAVAILABLE:NETWORK_DOWN': 1,
    });
    expect(result.summary.unknownStatusCounts).toEqual({
      stStatus: 0,
      delistingPeriod: 3,
      suspensionStatus: 3,
      listingStatus: 0,
    });
    expect(result.summary.adjustment).toBe('qfq');
    expect(result.summary.asOfDate).toBe('2026-12-31');

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.rows)).toBe(true);
    expect(Object.isFrozen(result.rows[0])).toBe(true);
    expect(Object.isFrozen(result.rows[0].strategyResults)).toBe(true);
    expect(Object.isFrozen(result.rows[0].strategyResults[0])).toBe(true);
    expect(Object.isFrozen(result.rows[0].exclusionReasons)).toBe(true);
    expect(Object.isFrozen(result.rows[0].unknownReasons)).toBe(true);
    expect(Object.isFrozen(result.rows[0].aggregate)).toBe(true);
    expect(Object.isFrozen(result.rows[0].aggregate.includedStrategyIds)).toBe(true);
    expect(Object.isFrozen(result.rows[0].adjustmentVerification)).toBe(true);
    expect(Object.isFrozen(result.summary)).toBe(true);
    expect(Object.isFrozen(result.summary.verdictCounts)).toBe(true);
    expect(Object.isFrozen(result.summary.unknownReasonCounts)).toBe(true);

    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  it('excluded row never leaks MATCH into summary.match-style verdict counts', () => {
    const stRow = evaluateStockScreening({
      listing: listing({ stStatus: 'st' }),
      history: historyOk(matchBars()),
    });
    const result = buildStockScreeningResult([stRow]);
    expect(result.summary.verdictCounts.MATCH).toBe(0);
    expect(result.summary.verdictCounts.EXCLUDED).toBe(1);
  });

  it('does not retain mutable references to input history bars', () => {
    const bars = matchBars();
    const row = evaluateStockScreening({ listing: listing(), history: historyOk(bars) });
    const snapshot = JSON.stringify(row);
    bars[20].close = 1;
    bars.push(completeBar('2030-01-01', 5));
    expect(JSON.stringify(row)).toBe(snapshot);
  });
});
