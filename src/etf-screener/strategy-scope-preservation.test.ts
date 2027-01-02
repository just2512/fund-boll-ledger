/** Scope guard for PR #310 repair.
 *
 * Main handbook §4 keeps Sequoia-X strategies inside the approved scope; the
 * production wiring must therefore keep emitting and evaluating approved
 * strategies (MaVolume / TurtleTrade). Legacy persisted `strategies` selections
 * remain active, unknown/duplicate ids still fail closed, and strategies-only
 * configs cannot accidentally match the whole ETF pool when results are missing.
 */
import { describe, expect, it } from 'vitest';
import { buildEtfScanRow, type ScanInputRow } from './scan-engine';
import { evaluateEtfRowWithStrategyPipeline } from './etf-strategy-adapter';
import { validateFilterConfig } from './filter';
import { emptyFilterConfig } from './presets';
import { migrateFilterConfig } from './migration';
import { APPROVED_STRATEGY_IDS, RPS_STRATEGY_ID } from './types';
import type { DailyBar } from './history';
import type { EtfScanRow, FilterConfig, PeriodMetricSnapshot } from './types';
import {
  APPROVED_ETF_STRATEGY_DEFINITIONS,
  ETF_SELECTABLE_STRATEGY_DEFINITIONS,
} from './etf-production-strategies';
import {
  HIGH_TIGHT_FLAG_STRATEGY_ID,
  MA_ALIGNMENT_STRATEGY_ID,
  MA_VOLUME_STRATEGY_ID,
  TURTLE_TRADE_STRATEGY_ID,
} from './sequoia-strategies';

function genTradingBars(count: number): DailyBar[] {
  const bars: DailyBar[] = [];
  const cursor = new Date('2025-01-01T00:00:00.000Z');
  while (bars.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) {
      const index = bars.length;
      bars.push({ date: cursor.toISOString().slice(0, 10), close: 10 + Math.sin(index / 7) * 0.5 + index * 0.003 });
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return bars;
}

function inputRow(daily: DailyBar[]): ScanInputRow {
  const tradingDate = daily[daily.length - 1]!.date;
  return {
    code: '510300',
    name: '沪深300ETF',
    exchange: 'SH',
    assetClass: 'stock',
    marketScope: 'domestic',
    instrumentStatus: 'active',
    daily,
    historySource: '东方财富',
    quoteSource: '东方财富',
    quoteTime: `${tradingDate} 15:00:00（北京时间）`,
    tradingDate,
  };
}

function readyPeriod(period: 'monthly' | 'weekly' | 'daily'): PeriodMetricSnapshot {
  const point = (date: string) => ({ date, close: 1, dif: 0.2, dea: 0.1, histogram: 0.2, provisional: false });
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
    historyTail: Array.from({ length: 10 }, (_, index) => point(`2026-11-${String(index + 1).padStart(2, '0')}`)),
    source: 'eastmoney-push2his',
  };
}

function scanRow(): EtfScanRow {
  return {
    code: '510300',
    name: '沪深300ETF',
    exchange: 'SH',
    assetClass: 'stock',
    marketScope: 'domestic',
    instrumentStatus: 'active',
    historySource: 'eastmoney-push2his',
    periods: { monthly: readyPeriod('monthly'), weekly: readyPeriod('weekly'), daily: readyPeriod('daily') },
    fetchedAt: '2026-12-06T00:00:00.000Z',
    issues: [],
  };
}

function monthlyDifConfig(): FilterConfig {
  const config = emptyFilterConfig();
  config.monthly = {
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
  return config;
}

describe('approved strategy scope preservation', () => {
  it('keeps the approved ETF strategy set wired and emitted by buildEtfScanRow', () => {
    expect(APPROVED_STRATEGY_IDS).toEqual([
      MA_VOLUME_STRATEGY_ID,
      TURTLE_TRADE_STRATEGY_ID,
      HIGH_TIGHT_FLAG_STRATEGY_ID,
      MA_ALIGNMENT_STRATEGY_ID,
      RPS_STRATEGY_ID,
    ]);
    expect(APPROVED_ETF_STRATEGY_DEFINITIONS.map((definition) => definition.id)).toEqual([
      MA_VOLUME_STRATEGY_ID,
      TURTLE_TRADE_STRATEGY_ID,
      HIGH_TIGHT_FLAG_STRATEGY_ID,
      MA_ALIGNMENT_STRATEGY_ID,
    ]);
    expect(ETF_SELECTABLE_STRATEGY_DEFINITIONS.map((definition) => definition.id)).toEqual([
      MA_VOLUME_STRATEGY_ID,
      TURTLE_TRADE_STRATEGY_ID,
      HIGH_TIGHT_FLAG_STRATEGY_ID,
      MA_ALIGNMENT_STRATEGY_ID,
      RPS_STRATEGY_ID,
    ]);
    const row = buildEtfScanRow(inputRow(genTradingBars(200)));
    expect(row.strategyResults?.map((result) => result.strategyId)).toEqual([
      MA_VOLUME_STRATEGY_ID,
      TURTLE_TRADE_STRATEGY_ID,
      HIGH_TIGHT_FLAG_STRATEGY_ID,
      MA_ALIGNMENT_STRATEGY_ID,
    ]);
    const ohlcvStrategies = row.strategyResults?.filter((result) => result.strategyId !== MA_ALIGNMENT_STRATEGY_ID) ?? [];
    expect(ohlcvStrategies.every((result) => result.status === 'UNKNOWN')).toBe(true);
    expect(ohlcvStrategies.every((result) => result.reason?.includes('MISSING_FIELD'))).toBe(true);
    // Close-only history is valid input for the close-based MA alignment rule.
    const alignment = row.strategyResults?.find((result) => result.strategyId === MA_ALIGNMENT_STRATEGY_ID);
    expect(['MATCH', 'NO_MATCH']).toContain(alignment?.status);
    expect(alignment?.reason).toBeUndefined();
  });

  it('evaluates legacy persisted strategies together with enabled MACD conditions instead of silently ignoring them', () => {
    const config: FilterConfig = { ...monthlyDifConfig(), strategies: [MA_VOLUME_STRATEGY_ID] };
    expect(validateFilterConfig(config)).toEqual([]);
    const row: EtfScanRow = {
      ...scanRow(),
      strategyResults: [{ strategyId: MA_VOLUME_STRATEGY_ID, assetType: 'etf', status: 'NO_MATCH' }],
    };
    const result = evaluateEtfRowWithStrategyPipeline(row, config, 'none');
    expect(result.periods.monthly).toBe('true');
    expect(result.overall).toBe('no_match');
    expect(result.strategyResults).toEqual([
      { strategyId: MA_VOLUME_STRATEGY_ID, assetType: 'etf', status: 'NO_MATCH' },
    ]);
  });

  it('keeps strategies-only legacy configs valid but unjudgeable, never matching the whole ETF pool', () => {
    const strategiesOnly: FilterConfig = {
      ...emptyFilterConfig(),
      strategies: [MA_VOLUME_STRATEGY_ID, TURTLE_TRADE_STRATEGY_ID],
    };
    expect(validateFilterConfig(strategiesOnly)).toEqual([]);
    const result = evaluateEtfRowWithStrategyPipeline(scanRow(), strategiesOnly, 'none');
    expect(result.overall).toBe('unjudgeable');
    expect(result.reason).toContain('STRATEGY_RESULT_MISSING');
    expect(result.strategyResults?.map((item) => item.strategyId)).toEqual([
      MA_VOLUME_STRATEGY_ID,
      TURTLE_TRADE_STRATEGY_ID,
    ]);
  });

  it('still rejects unknown or duplicate strategy ids instead of silently accepting corrupted config', () => {
    const unknown = { ...monthlyDifConfig(), strategies: ['unknown-legacy-id'] } as unknown as FilterConfig;
    expect(validateFilterConfig(unknown)).toContain('未知策略：unknown-legacy-id');
    expect(evaluateEtfRowWithStrategyPipeline(scanRow(), unknown, 'none')).toMatchObject({
      overall: 'invalid_config',
      reason: 'INVALID_FILTER_CONFIG',
    });
    const duplicate = {
      ...monthlyDifConfig(),
      strategies: [MA_VOLUME_STRATEGY_ID, MA_VOLUME_STRATEGY_ID],
    } as unknown as FilterConfig;
    expect(validateFilterConfig(duplicate)).toContain(`策略重复：${MA_VOLUME_STRATEGY_ID}`);
  });

  it('preserves persisted v2 strategies during migration and writes empty strategies for v1 migration', () => {
    const legacy = { ...monthlyDifConfig(), strategies: [...APPROVED_STRATEGY_IDS] };
    const migratedV2 = migrateFilterConfig(legacy);
    expect(migratedV2.ok).toBe(true);
    if (migratedV2.ok) expect(migratedV2.config.strategies).toEqual([...APPROVED_STRATEGY_IDS]);

    const migratedV1 = migrateFilterConfig({
      schemaVersion: 1,
      monthly: { enabled: true, minBars: 100, rules: [{ left: 'dif', op: 'gt', right: { kind: 'zero' } }] },
      weekly: { enabled: false, minBars: 160, rules: [] },
      daily: { enabled: false, minBars: 160, rules: [] },
      combine: 'and',
      tolerance: { version: 'tolerance-v1', mode: 'relative-to-close', value: 1e-4 },
    });
    expect(migratedV1.ok).toBe(true);
    if (migratedV1.ok) expect(migratedV1.config.strategies).toEqual([]);
  });
});
