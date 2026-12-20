import { describe, expect, it } from 'vitest';
import { buildEtfScanRow, type ScanInputRow } from './scan-engine';
import { evaluateEtfRowWithStrategyPipeline } from './etf-strategy-adapter';
import { validateFilterConfig } from './filter';
import { emptyFilterConfig } from './presets';
import { migrateFilterConfig, stripLegacyStrategies } from './migration';
import type { DailyBar } from './history';
import type { EtfScanRow, FilterConfig, PeriodMetricSnapshot } from './types';

function genTradingBars(count: number): DailyBar[] {
  const bars: DailyBar[] = [];
  const cursor = new Date('2024-01-01T00:00:00.000Z');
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

const LEGACY_STRATEGY_IDS = ['sequoia-ma-volume', 'sequoia-turtle-trade'];

describe('strategy ownership scope correction', () => {
  it('does not emit removed production strategy results in new scan rows', () => {
    const row = buildEtfScanRow(inputRow(genTradingBars(200)));
    expect('strategyResults' in row).toBe(false);
    expect(JSON.stringify(row)).not.toMatch(/sequoia|strategyResults/i);
  });

  it('reads legacy strategy selections as ignored compatibility data and evaluates only MACD conditions', () => {
    const legacyConfig = {
      ...monthlyDifConfig(),
      strategies: [...LEGACY_STRATEGY_IDS, 'unknown-legacy-id'],
    } as unknown as FilterConfig;

    expect(validateFilterConfig(legacyConfig)).toEqual([]);
    expect(migrateFilterConfig(legacyConfig)).toMatchObject({ ok: true });
    const migrated = migrateFilterConfig(legacyConfig);
    if (migrated.ok) {
      expect('strategies' in migrated.config).toBe(false);
      expect(migrated.config.monthly).toEqual(monthlyDifConfig().monthly);
    }
    const stripped = stripLegacyStrategies(legacyConfig as unknown as Record<string, unknown>);
    expect('strategies' in stripped).toBe(false);

    const rowWithLegacyResults = {
      ...scanRow(),
      strategyResults: [
        { strategyId: 'sequoia-ma-volume', assetType: 'etf', status: 'NO_MATCH' },
        { strategyId: 'sequoia-turtle-trade', assetType: 'etf', status: 'UNKNOWN', reason: 'LEGACY' },
      ],
    } as unknown as EtfScanRow;
    const result = evaluateEtfRowWithStrategyPipeline(rowWithLegacyResults, legacyConfig, 'none');
    expect(result.overall).toBe('match');
    expect(result.periods).toEqual({ monthly: 'true', weekly: 'disabled', daily: 'disabled' });
    expect('strategyResults' in result).toBe(false);
  });

  it('rejects a legacy strategy-only configuration instead of turning it into a match', () => {
    const legacyOnly = { ...emptyFilterConfig(), strategies: LEGACY_STRATEGY_IDS } as unknown as FilterConfig;
    expect(validateFilterConfig(legacyOnly)).toContain('至少启用一个周期，禁止默认匹配全部 ETF');
    expect(evaluateEtfRowWithStrategyPipeline(scanRow(), legacyOnly, 'none')).toMatchObject({
      overall: 'invalid_config',
      reason: 'INVALID_FILTER_CONFIG',
    });
  });

  it('does not reintroduce legacy strategy fields when migrating v1 configuration', () => {
    const migrated = migrateFilterConfig({
      schemaVersion: 1,
      monthly: { enabled: true, minBars: 100, rules: [{ left: 'dif', op: 'gt', right: { kind: 'zero' } }] },
      weekly: { enabled: false, minBars: 160, rules: [] },
      daily: { enabled: false, minBars: 160, rules: [] },
      combine: 'and',
      tolerance: { version: 'tolerance-v1', mode: 'relative-to-close', value: 1e-4 },
    });
    expect(migrated.ok).toBe(true);
    if (migrated.ok) expect('strategies' in migrated.config).toBe(false);
  });
});
