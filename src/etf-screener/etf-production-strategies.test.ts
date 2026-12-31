import { describe, expect, it, vi } from 'vitest';
import type { DailyBar } from './history';
import {
  APPROVED_ETF_STRATEGY_DEFINITIONS,
  ETF_RPS_POOL_CONFIG,
  ETF_SELECTABLE_STRATEGY_DEFINITIONS,
  applyEtfRpsScanResults,
  evaluateEtfProductionStrategies,
  evaluateEtfRpsScan,
  hasRequiredEtfProductionStrategyHistory,
  type EtfRpsScanHistory,
} from './etf-production-strategies';
import {
  MA_VOLUME_STRATEGY_ID,
  TURTLE_TRADE_STRATEGY_ID,
} from './sequoia-strategies';
import { runManualEtfScan, type ManualEtfScanDependencies } from './manual-scan';
import type { ScanUniverseItem } from './official-scan-universe';
import { buildEtfRpsScanHistory, buildEtfScanRow, type ScanInputRow } from './scan-engine';
import { RPS_STRATEGY_ID } from './types';
import type { ApprovedStrategyId, EtfScanRow, PeriodDataStatus, PeriodMetricSnapshot } from './types';
import { emptyFilterConfig } from './presets';
import { validateFilterConfig } from './filter';
import { evaluateEtfRowWithStrategyPipeline } from './etf-strategy-adapter';

function weekdayDates(count: number): string[] {
  const dates: string[] = [];
  const cursor = new Date('2025-01-01T00:00:00.000Z');
  while (dates.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

function bar(date: string, close: number, overrides: Partial<DailyBar> = {}): DailyBar {
  return {
    date,
    open: close,
    high: close + 0.2,
    low: close - 0.2,
    close,
    volume: 1000,
    amount: 100_000_000,
    ...overrides,
  };
}

function maVolumeGoldenCrossBars(): DailyBar[] {
  const dates = weekdayDates(21);
  const closes = [
    ...Array.from({ length: 15 }, () => 10),
    ...Array.from({ length: 5 }, () => 9),
    20,
  ];
  return closes.map((close, index) => bar(dates[index], close, {
    volume: index === closes.length - 1 ? 200 : 100,
    amount: 50_000_000,
  }));
}

function turtleBreakoutBars(): DailyBar[] {
  const dates = weekdayDates(21);
  return dates.map((date, index) => {
    const latest = index === 20;
    return bar(date, latest ? 12 : 10, {
      open: 10,
      high: latest ? 12.2 : 10.2,
      low: latest ? 9.5 : 9.8,
      volume: 1000,
      amount: latest ? 150_000_000 : 50_000_000,
    });
  });
}

function productionResults(bars: readonly DailyBar[], instrumentStatus: EtfScanRow['instrumentStatus'] = 'active') {
  return evaluateEtfProductionStrategies({ daily: bars, instrumentStatus });
}

describe('ETF production strategy wiring', () => {
  it('runs only the approved MaVolume and TurtleTrade definitions through the shared pipeline', () => {
    expect(APPROVED_ETF_STRATEGY_DEFINITIONS.map((definition) => definition.id)).toEqual([
      MA_VOLUME_STRATEGY_ID,
      TURTLE_TRADE_STRATEGY_ID,
    ]);
    expect(APPROVED_ETF_STRATEGY_DEFINITIONS.some((definition) => definition.id.includes('rps'))).toBe(false);
  });

  it('computes MATCH/NO_MATCH from confirmed OHLCV bars', () => {
    const ma = productionResults(maVolumeGoldenCrossBars());
    expect(ma).toEqual([
      { strategyId: MA_VOLUME_STRATEGY_ID, assetType: 'etf', status: 'MATCH' },
      { strategyId: TURTLE_TRADE_STRATEGY_ID, assetType: 'etf', status: 'NO_MATCH' },
    ]);
    const turtle = productionResults(turtleBreakoutBars());
    expect(turtle.map((result) => result.status)).toEqual(['NO_MATCH', 'MATCH']);
  });

  it('returns UNKNOWN (not NO_MATCH) for missing OHLCV, insufficient history, stale rows or bad instrument status', () => {
    const bars = turtleBreakoutBars();
    const closeOnly = bars.map(({ date, close }) => ({ date, close }));
    expect(productionResults(closeOnly)).toEqual([
      expect.objectContaining({ strategyId: MA_VOLUME_STRATEGY_ID, status: 'UNKNOWN', reason: expect.stringContaining('MISSING_FIELD') }),
      expect.objectContaining({ strategyId: TURTLE_TRADE_STRATEGY_ID, status: 'UNKNOWN', reason: expect.stringContaining('MISSING_FIELD') }),
    ]);
    expect(productionResults(bars.slice(0, 20))).toEqual([
      expect.objectContaining({ strategyId: MA_VOLUME_STRATEGY_ID, status: 'UNKNOWN', reason: expect.stringContaining('INSUFFICIENT_HISTORY') }),
      expect.objectContaining({ strategyId: TURTLE_TRADE_STRATEGY_ID, status: 'UNKNOWN', reason: expect.stringContaining('INSUFFICIENT_HISTORY') }),
    ]);
    expect(productionResults(bars, 'suspended')).toEqual([
      expect.objectContaining({ status: 'UNKNOWN', reason: 'INSTRUMENT_SUSPENDED' }),
      expect.objectContaining({ status: 'UNKNOWN', reason: 'INSTRUMENT_SUSPENDED' }),
    ]);
    expect(evaluateEtfProductionStrategies({
      daily: bars,
      instrumentStatus: 'active',
      stale: true,
    })).toEqual([
      expect.objectContaining({ status: 'UNKNOWN', reason: 'STALE_DATA' }),
      expect.objectContaining({ status: 'UNKNOWN', reason: 'STALE_DATA' }),
    ]);
  });

  it('rejects an invalid asOfDate calendar date through both strategies', () => {
    const bars = maVolumeGoldenCrossBars();
    expect(evaluateEtfProductionStrategies({
      daily: bars,
      instrumentStatus: 'active',
      asOfDate: '2025-13-40',
    })).toEqual([
      expect.objectContaining({ strategyId: MA_VOLUME_STRATEGY_ID, status: 'UNKNOWN', reason: 'INVALID_AS_OF_DATE' }),
      expect.objectContaining({ strategyId: TURTLE_TRADE_STRATEGY_ID, status: 'UNKNOWN', reason: 'INVALID_AS_OF_DATE' }),
    ]);
  });

  it('uses asOfDate so future bars cannot leak into production evaluation', () => {
    const bars = maVolumeGoldenCrossBars();
    const matchedDate = bars[bars.length - 1].date;
    const futureDates = weekdayDates(22);
    const withFuture = [...bars, bar(futureDates[21], 100, { volume: 100, amount: 50_000_000 })];
    const result = evaluateEtfProductionStrategies({
      daily: withFuture,
      instrumentStatus: 'active',
      asOfDate: matchedDate,
    });
    expect(result.find((entry) => entry.strategyId === MA_VOLUME_STRATEGY_ID)?.status).toBe('MATCH');
  });

  it('uses the same confirmed daily cutoff for strategy readiness as MACD', () => {
    const priorBars = maVolumeGoldenCrossBars().slice(0, 20);
    const today = weekdayDates(21)[20];
    const twentyPriorAndCurrent = [...priorBars, bar(today, 100)];

    // Before 15:00 Beijing, today's bar is still in progress and cannot count as bar 21.
    expect(hasRequiredEtfProductionStrategyHistory(twentyPriorAndCurrent, {
      tradingDate: today,
      quotedAt: `${today} 14:59:59`,
    })).toBe(false);

    // At/after the close, the same bar is confirmed and the 21-bar window is ready.
    expect(hasRequiredEtfProductionStrategyHistory(twentyPriorAndCurrent, {
      tradingDate: today,
      quotedAt: `${today} 15:00:00`,
    })).toBe(true);

    // The prior 21 bars are enough during the next session before close,
    // but not after the quote says that session has closed and its bar is still absent.
    const previousSessionBars = maVolumeGoldenCrossBars();
    const nextTradingDate = weekdayDates(22)[21];
    expect(hasRequiredEtfProductionStrategyHistory(previousSessionBars, {
      tradingDate: nextTradingDate,
      quotedAt: `${nextTradingDate} 14:59:59`,
    })).toBe(true);
    expect(hasRequiredEtfProductionStrategyHistory(previousSessionBars, {
      tradingDate: nextTradingDate,
      quotedAt: `${nextTradingDate} 15:00:00`,
    })).toBe(false);

    // A bar dated after the trusted quote date invalidates readiness rather than filling the window.
    const lastPriorDate = priorBars[priorBars.length - 1]!.date;
    expect(hasRequiredEtfProductionStrategyHistory(
      [...priorBars, bar(today, 100)],
      { tradingDate: lastPriorDate, quotedAt: `${lastPriorDate} 15:00:00` },
    )).toBe(false);
  });

  it('keeps stock and ETF parameter sets separate in the production definitions', () => {
    for (const definition of APPROVED_ETF_STRATEGY_DEFINITIONS) {
      expect(definition.parametersByAsset.stock).not.toBe(definition.parametersByAsset.etf);
      expect(definition.parametersByAsset.stock).toEqual(definition.parametersByAsset.etf);
    }
  });

  it('attaches production strategy results in the real manual ETF scan snapshot', async () => {
    const bars = maVolumeGoldenCrossBars();
    const last = bars[bars.length - 1];
    const item: ScanUniverseItem = {
      code: '510300',
      name: '沪深300ETF',
      exchange: 'SH',
      assetClass: 'unknown',
      marketScope: 'unknown',
      listingDate: 'unknown',
      instrumentStatus: 'unknown',
    };
    const input: ScanInputRow = {
      code: item.code,
      name: item.name,
      exchange: item.exchange,
      assetClass: item.assetClass,
      marketScope: item.marketScope,
      instrumentStatus: item.instrumentStatus,
      daily: bars,
      historySource: '东方财富',
      quoteSource: '东方财富',
      quoteTime: `${last.date} 15:00:00（北京时间）`,
      tradingDate: last.date,
    };
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: [item] })),
      loadInput: vi.fn(async () => input),
    };
    const snapshot = await runManualEtfScan(new AbortController().signal, () => undefined, deps);
    expect(snapshot.rows[0].strategyResults).toEqual([
      { strategyId: MA_VOLUME_STRATEGY_ID, assetType: 'etf', status: 'MATCH' },
      { strategyId: TURTLE_TRADE_STRATEGY_ID, assetType: 'etf', status: 'NO_MATCH' },
    ]);
  });
});

function readyPeriod(period: 'monthly' | 'weekly' | 'daily'): PeriodMetricSnapshot {
  return {
    period,
    status: 'ready',
    dif: 0.2,
    dea: 0.1,
    difMinusDea: 0.1,
    histogram: 0.2,
    close: 1,
    barCount: 80,
    lastBarDate: '2026-12-04',
    provisional: false,
    historyTail: Array.from({ length: 10 }, (_, index) => ({
      date: `2026-11-${String(index + 1).padStart(2, '0')}`,
      close: 1,
      dif: 0.2,
      dea: 0.1,
      histogram: 0.2,
      provisional: false,
    })),
    source: 'eastmoney-push2his',
  };
}

function scanRow(strategyResults?: EtfScanRow['strategyResults']): EtfScanRow {
  return {
    code: '510300',
    name: '沪深300ETF',
    exchange: 'SH',
    assetClass: 'stock',
    marketScope: 'domestic',
    instrumentStatus: 'active',
    historySource: 'eastmoney-push2his',
    periods: { monthly: readyPeriod('monthly'), weekly: readyPeriod('weekly'), daily: readyPeriod('daily') },
    ...(strategyResults ? { strategyResults } : {}),
    fetchedAt: '2026-12-06T00:00:00.000Z',
    issues: [],
  };
}

function strategyConfig(strategies: ApprovedStrategyId[], enableDaily = false) {
  const config = emptyFilterConfig();
  config.strategies = strategies;
  if (enableDaily) {
    config.daily = {
      enabled: true,
      minBars: 35,
      combine: 'and',
      rules: [{
        kind: 'compare',
        left: { kind: 'metric', metric: 'dif', lagBars: 0 },
        op: 'gt',
        right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' },
      }],
    };
  }
  return config;
}

describe('ETF strategy selection in production evaluation', () => {
  it('allows strategy-only configuration and keeps empty configuration invalid', () => {
    expect(validateFilterConfig(strategyConfig([MA_VOLUME_STRATEGY_ID]))).toEqual([]);
    expect(validateFilterConfig(emptyFilterConfig())).toContain('至少启用一个周期或策略，禁止默认匹配全部 ETF');
    const bad = strategyConfig([]);
    (bad.strategies as string[]).push('unknown-strategy');
    expect(validateFilterConfig(bad)).toContain('未知策略：unknown-strategy');
  });

  it('evaluates a selected stored strategy without any enabled MACD period', () => {
    const row = scanRow([{ strategyId: MA_VOLUME_STRATEGY_ID, assetType: 'etf', status: 'MATCH' }]);
    const result = evaluateEtfRowWithStrategyPipeline(row, strategyConfig([MA_VOLUME_STRATEGY_ID]), 'none');
    expect(result.overall).toBe('match');
    expect(result.periods).toEqual({ monthly: 'disabled', weekly: 'disabled', daily: 'disabled' });
    expect(result.strategyResults).toEqual([
      { strategyId: MA_VOLUME_STRATEGY_ID, assetType: 'etf', status: 'MATCH' },
    ]);
  });

  it('combines MACD and selected strategies with three-valued AND semantics', () => {
    const row = scanRow([
      { strategyId: MA_VOLUME_STRATEGY_ID, assetType: 'etf', status: 'MATCH' },
      { strategyId: TURTLE_TRADE_STRATEGY_ID, assetType: 'etf', status: 'NO_MATCH' },
    ]);
    const result = evaluateEtfRowWithStrategyPipeline(
      row,
      strategyConfig([MA_VOLUME_STRATEGY_ID, TURTLE_TRADE_STRATEGY_ID], true),
      'none',
    );
    expect(result.overall).toBe('no_match');
    expect(result.periods.daily).toBe('true');
  });

  it('returns UNKNOWN when a selected strategy result is missing instead of NO_MATCH', () => {
    const result = evaluateEtfRowWithStrategyPipeline(
      scanRow(),
      strategyConfig([MA_VOLUME_STRATEGY_ID]),
      'none',
    );
    expect(result.overall).toBe('unjudgeable');
    expect(result.reason).toBe(`STRATEGY_RESULT_MISSING:${MA_VOLUME_STRATEGY_ID}`);
  });

  it('includes RPS in AND aggregation only when it is selected', () => {
    const row = scanRow([
      { strategyId: MA_VOLUME_STRATEGY_ID, assetType: 'etf', status: 'MATCH' },
      { strategyId: RPS_STRATEGY_ID, assetType: 'etf', status: 'NO_MATCH', rps: 40, poolCoverage: 0.9, poolRankable: 18, poolTotal: 20 },
    ]);
    const withoutRps = evaluateEtfRowWithStrategyPipeline(row, strategyConfig([MA_VOLUME_STRATEGY_ID]), 'none');
    expect(withoutRps.overall).toBe('match');
    expect(withoutRps.strategyResults?.map((result) => result.strategyId)).toEqual([MA_VOLUME_STRATEGY_ID]);
    const withRps = evaluateEtfRowWithStrategyPipeline(row, strategyConfig([MA_VOLUME_STRATEGY_ID, RPS_STRATEGY_ID]), 'none');
    expect(withRps.overall).toBe('no_match');
    expect(withRps.strategyResults?.map((result) => result.strategyId)).toEqual([MA_VOLUME_STRATEGY_ID, RPS_STRATEGY_ID]);
  });
});

function rpsDailyBars(count = 121, startClose = 100, endClose = 110): DailyBar[] {
  const dates = weekdayDates(count);
  return dates.map((date, index) => {
    const ratio = count === 1 ? 0 : index / (count - 1);
    const close = Number((startClose + (endClose - startClose) * ratio).toFixed(6));
    return bar(date, close, { high: Number((close * 1.05).toFixed(6)) });
  });
}

function rpsRow(
  code: string,
  exchange: 'SH' | 'SZ',
  tradingDate: string,
  overrides: Partial<EtfScanRow> = {},
): EtfScanRow {
  const dailyStatus: PeriodDataStatus = overrides.periods?.daily.status ?? 'ready';
  return {
    code,
    name: `ETF ${code}`,
    exchange,
    assetClass: 'stock',
    marketScope: 'domestic',
    instrumentStatus: 'active',
    tradingDate,
    historySource: '腾讯行情',
    quoteSource: '腾讯行情',
    quoteTime: `${tradingDate} 15:00:00（北京时间）`,
    periods: {
      monthly: readyPeriod('monthly'),
      weekly: readyPeriod('weekly'),
      daily: { ...readyPeriod('daily'), status: dailyStatus, barCount: 121, lastBarDate: dailyStatus === 'data_error' ? undefined : tradingDate, close: 100 },
    },
    fetchedAt: '2026-12-06T00:00:00.000Z',
    issues: [],
    ...overrides,
  };
}

function rpsHistory(
  code: string,
  exchange: 'SH' | 'SZ',
  bars: EtfRpsScanHistory['bars'],
  overrides: Partial<EtfRpsScanHistory> = {},
): EtfRpsScanHistory {
  const lastDate = bars.at(-1)?.date ?? '2025-06-18';
  return {
    code,
    exchange,
    symbol: `${exchange}:${code}`,
    assetType: 'etf',
    provider: '腾讯行情',
    quoteSource: '腾讯行情',
    adjustment: 'none',
    tradingDate: lastDate,
    dailyStatus: 'ready',
    bars,
    ...overrides,
  };
}

describe('ETF scan-level RPS adapter', () => {
  it('evaluates the official ETF pool once and records percentile, return, rolling high and coverage', () => {
    const bars = rpsDailyBars(121, 100, 110);
    const topBars = rpsDailyBars(121, 100, 120);
    const asOf = bars.at(-1)!.date;
    const rows = Array.from({ length: 20 }, (_, index) =>
      rpsRow(`5100${String(index).padStart(2, '0')}`, 'SH', asOf));
    const histories = rows.map((row, index) =>
      rpsHistory(row.code, row.exchange, index === 0 ? topBars : bars));

    const evaluation = evaluateEtfRpsScan(rows, histories, asOf);
    expect(ETF_RPS_POOL_CONFIG).toMatchObject({
      benchmarkPool: 'official-etf-universe',
      period: 120,
      minimumCloseBars: 121,
      highWindow: 120,
      highMinPeriods: 60,
      threshold: 90,
      breakoutRatio: 0.90,
      minimumPoolCoverage: 0.85,
    });
    expect(ETF_SELECTABLE_STRATEGY_DEFINITIONS.map((definition) => definition.id)).toEqual([
      MA_VOLUME_STRATEGY_ID,
      TURTLE_TRADE_STRATEGY_ID,
      RPS_STRATEGY_ID,
    ]);
    expect(evaluation.summary).toEqual({
      officialPoolCount: 20,
      returnRankCount: 20,
      rankableCount: 20,
      unknownCount: 0,
      coverage: 1,
      minimumCoverage: 0.85,
      minimumPoolCount: 17,
      suppressed: false,
    });
    expect(evaluation.results).toHaveLength(20);
    expect(evaluation.results[0]).toMatchObject({
      strategyId: RPS_STRATEGY_ID,
      assetType: 'etf',
      status: 'MATCH',
      rps: 100,
      poolCoverage: 1,
      poolRankable: 20,
      poolTotal: 20,
      rollingHigh: expect.any(Number),
    });
    expect(evaluation.results[0].periodReturn).toBeCloseTo(0.2, 10);
    expect(evaluation.results[1]).toMatchObject({
      strategyId: RPS_STRATEGY_ID,
      assetType: 'etf',
      status: 'NO_MATCH',
      rps: 50,
      poolCoverage: 1,
      poolRankable: 20,
      poolTotal: 20,
    });
  });

  it('keeps high-incomplete valid returns in the rank denominator while leaving the symbol UNKNOWN', () => {
    const baseBars = rpsDailyBars(121, 100, 110);
    const topBars = rpsDailyBars(121, 100, 130);
    const highIncompleteTop = topBars.map((item, index) =>
      index < 62 ? { date: item.date, close: item.close } : item);
    const asOf = baseBars.at(-1)!.date;
    const rows = Array.from({ length: 20 }, (_, index) =>
      rpsRow(`1590${String(index).padStart(2, '0')}`, 'SZ', asOf));
    const histories = rows.map((row, index) =>
      rpsHistory(row.code, row.exchange, index === 0 ? highIncompleteTop : baseBars));

    const evaluation = evaluateEtfRpsScan(rows, histories, asOf);
    expect(evaluation.summary).toMatchObject({
      officialPoolCount: 20,
      returnRankCount: 20,
      rankableCount: 19,
      unknownCount: 1,
      coverage: 0.95,
      suppressed: false,
    });
    expect(evaluation.results[0]).toMatchObject({
      strategyId: RPS_STRATEGY_ID,
      status: 'UNKNOWN',
      reason: 'INSUFFICIENT_HIGH_HISTORY:required=60,available=59',
      rps: 100,
    });
    expect(evaluation.results[0].periodReturn).toBeCloseTo(0.3, 10);
    expect(evaluation.results[1].rps).toBe(50);
    expect(evaluation.results[1].status).toBe('NO_MATCH');
  });

  it('suppresses the whole pool below 85% coverage and reports actual counts in every reason', () => {
    const baseBars = rpsDailyBars(121, 100, 110);
    const shortBars = baseBars.slice(1);
    const asOf = baseBars.at(-1)!.date;
    const rows = Array.from({ length: 20 }, (_, index) =>
      rpsRow(`5101${String(index).padStart(2, '0')}`, 'SH', asOf));
    const histories = rows.map((row, index) =>
      rpsHistory(row.code, row.exchange, index < 16 ? baseBars : shortBars));

    const evaluation = evaluateEtfRpsScan(rows, histories, asOf);
    expect(evaluation.summary).toMatchObject({
      officialPoolCount: 20,
      returnRankCount: 16,
      rankableCount: 16,
      unknownCount: 4,
      coverage: 0.8,
      minimumCoverage: 0.85,
      minimumPoolCount: 17,
      suppressed: true,
    });
    const reason = 'RPS_POOL_COVERAGE_INSUFFICIENT:rankable=16,pool=20,coverage=80.00%,required=85.00%';
    for (const result of evaluation.results) {
      expect(result).toMatchObject({
        strategyId: RPS_STRATEGY_ID,
        assetType: 'etf',
        status: 'UNKNOWN',
        reason,
        poolCoverage: 0.8,
        poolRankable: 16,
        poolTotal: 20,
      });
      expect(result.rps).toBeUndefined();
      expect(result.periodReturn).toBeUndefined();
      expect(result.rollingHigh).toBeUndefined();
    }
  });

  it('allows exactly 85% coverage and leaves only short-history symbols UNKNOWN', () => {
    const baseBars = rpsDailyBars(121, 100, 110);
    const shortBars = baseBars.slice(1);
    const asOf = baseBars.at(-1)!.date;
    const rows = Array.from({ length: 20 }, (_, index) =>
      rpsRow(`5102${String(index).padStart(2, '0')}`, 'SH', asOf));
    const histories = rows.map((row, index) =>
      rpsHistory(row.code, row.exchange, index < 17 ? baseBars : shortBars));

    const evaluation = evaluateEtfRpsScan(rows, histories, asOf);
    expect(evaluation.summary).toMatchObject({
      officialPoolCount: 20,
      rankableCount: 17,
      coverage: 0.85,
      minimumPoolCount: 17,
      suppressed: false,
    });
    expect(evaluation.results.slice(17).every((result) =>
      result.status === 'UNKNOWN' && result.reason === 'INSUFFICIENT_HISTORY:required=121,available=120')).toBe(true);
    expect(evaluation.results.slice(0, 17).every((result) =>
      result.status === 'NO_MATCH' || result.status === 'MATCH')).toBe(true);
  });

  it('keeps provenance, stale data and trading-date mismatches UNKNOWN without polluting the denominator', () => {
    const baseBars = rpsDailyBars(121, 100, 110);
    const staleDates: string[] = [];
    const cursor = new Date('2024-12-01T00:00:00.000Z');
    while (staleDates.length < 121) {
      if (cursor.getUTCDay() !== 0 && cursor.getUTCDay() !== 6) staleDates.push(cursor.toISOString().slice(0, 10));
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    const staleOldBars = baseBars.map((item, index) => ({ ...item, date: staleDates[index] }));
    const asOf = baseBars.at(-1)!.date;
    const rows = Array.from({ length: 20 }, (_, index) =>
      rpsRow(`5103${String(index).padStart(2, '0')}`, 'SH', asOf));
    const histories: Array<EtfRpsScanHistory | undefined> = rows.map((row) =>
      rpsHistory(row.code, row.exchange, baseBars));
    histories[17] = rpsHistory(rows[17].code, rows[17].exchange, [], { provider: null });
    histories[18] = rpsHistory(rows[18].code, rows[18].exchange, staleOldBars, { tradingDate: asOf });
    histories[19] = rpsHistory(rows[19].code, rows[19].exchange, baseBars, { provider: '东方财富' });
    rows[17] = rpsRow(rows[17].code, 'SH', asOf, { historySource: undefined, quoteSource: undefined });
    rows[18] = rpsRow(rows[18].code, 'SH', asOf, {
      periods: { ...rows[18].periods, daily: { ...rows[18].periods.daily, status: 'data_error', lastBarDate: undefined, barCount: 0 } },
    });

    const evaluation = evaluateEtfRpsScan(rows, histories, asOf);
    expect(evaluation.summary).toMatchObject({
      officialPoolCount: 20,
      returnRankCount: 17,
      rankableCount: 17,
      unknownCount: 3,
      coverage: 0.85,
      suppressed: false,
    });
    expect(evaluation.results[17]).toMatchObject({ status: 'UNKNOWN', reason: 'NO_HISTORY_SOURCE' });
    expect(evaluation.results[18]).toMatchObject({
      status: 'UNKNOWN',
      reason: expect.stringContaining('MISSING_LATEST_BAR'),
    });
    expect(evaluation.results[19]).toMatchObject({ status: 'UNKNOWN', reason: 'RPS_SOURCE_MISMATCH' });
  });

  it('does not attach RPS by default and attaches one scan-level result when selected', async () => {
    const bars = rpsDailyBars(121, 100, 110);
    const last = bars.at(-1)!;
    const items: ScanUniverseItem[] = Array.from({ length: 20 }, (_, index) => ({
      code: `5104${String(index).padStart(2, '0')}`,
      name: `ETF ${index}`,
      exchange: 'SH',
      assetClass: 'unknown',
      marketScope: 'unknown',
      listingDate: 'unknown',
      instrumentStatus: 'unknown',
    }));
    const inputs = new Map(items.map((item, index) => [item.code, {
      code: item.code,
      name: item.name,
      exchange: item.exchange,
      assetClass: item.assetClass,
      marketScope: item.marketScope,
      instrumentStatus: item.instrumentStatus,
      daily: index === 0 ? rpsDailyBars(121, 100, 120) : bars,
      historySource: '腾讯行情',
      quoteSource: '腾讯行情',
      quoteTime: `${last.date} 15:00:00（北京时间）`,
      tradingDate: last.date,
    } satisfies ScanInputRow]));
    const deps: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: items })),
      loadInput: vi.fn(async (item) => inputs.get(item.code)!),
    };

    const withoutRps = await runManualEtfScan(new AbortController().signal, () => undefined, deps);
    expect(withoutRps.rows.every((row) =>
      !(row.strategyResults ?? []).some((result) => result.strategyId === RPS_STRATEGY_ID))).toBe(true);

    const rpsConfig = { ...emptyFilterConfig(), strategies: [RPS_STRATEGY_ID] as const };
    expect(validateFilterConfig(rpsConfig)).toEqual([]);
    const withRps = await runManualEtfScan(new AbortController().signal, () => undefined, deps, rpsConfig);
    expect(withRps.rows).toHaveLength(20);
    for (const row of withRps.rows) {
      expect(row.strategyResults?.filter((result) => result.strategyId === RPS_STRATEGY_ID)).toHaveLength(1);
    }
    expect(withRps.rows[0].strategyResults?.find((result) => result.strategyId === RPS_STRATEGY_ID)).toMatchObject({
      status: 'MATCH',
      rps: 100,
      poolCoverage: 1,
      poolRankable: 20,
      poolTotal: 20,
    });
    expect(withRps.rows[1].strategyResults?.find((result) => result.strategyId === RPS_STRATEGY_ID)).toMatchObject({
      status: 'NO_MATCH',
      rps: 50,
      poolCoverage: 1,
      poolRankable: 20,
      poolTotal: 20,
    });

    const historiesForRows = withRps.rows.map((row, index) => rpsHistory(
      row.code,
      row.exchange,
      index === 0 ? rpsDailyBars(121, 100, 120) : bars,
    ));
    const withExisting = applyEtfRpsScanResults(withRps.rows, historiesForRows, last.date);
    expect(withExisting[0].strategyResults?.filter((result) => result.strategyId === RPS_STRATEGY_ID)).toHaveLength(1);
  });

  it('retains only the last 121 confirmed daily bars for scan-level RPS', () => {
    const bars = rpsDailyBars(200, 100, 130);
    const last = bars.at(-1)!;
    const input: ScanInputRow = {
      code: '510500',
      name: '中证500ETF',
      exchange: 'SH',
      assetClass: 'stock',
      marketScope: 'domestic',
      instrumentStatus: 'active',
      daily: bars,
      historySource: '腾讯行情',
      quoteSource: '腾讯行情',
      quoteTime: `${last.date} 15:00:00（北京时间）`,
      tradingDate: last.date,
    };
    const row = buildEtfScanRow(input, last.date);
    const history = buildEtfRpsScanHistory(input, row);
    expect(history.bars).toHaveLength(121);
    expect(history.bars[0]).toEqual({ date: bars[79].date, close: bars[79].close, high: bars[79].high });
    expect(history.bars.at(-1)).toEqual({ date: last.date, close: last.close, high: last.high });
    expect(history).toMatchObject({
      code: '510500',
      exchange: 'SH',
      symbol: 'SH:510500',
      assetType: 'etf',
      provider: '腾讯行情',
      adjustment: 'none',
      tradingDate: last.date,
      dailyStatus: 'ready',
    });
  });
});
