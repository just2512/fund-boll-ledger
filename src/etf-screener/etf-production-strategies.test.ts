import { describe, expect, it, vi } from 'vitest';
import type { DailyBar } from './history';
import {
  APPROVED_ETF_STRATEGY_DEFINITIONS,
  evaluateEtfProductionStrategies,
  hasRequiredEtfProductionStrategyHistory,
} from './etf-production-strategies';
import {
  MA_VOLUME_STRATEGY_ID,
  TURTLE_TRADE_STRATEGY_ID,
} from './sequoia-strategies';
import { runManualEtfScan, type ManualEtfScanDependencies } from './manual-scan';
import type { ScanUniverseItem } from './official-scan-universe';
import type { ScanInputRow } from './scan-engine';
import type { ApprovedStrategyId, EtfScanRow, PeriodMetricSnapshot } from './types';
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
});
