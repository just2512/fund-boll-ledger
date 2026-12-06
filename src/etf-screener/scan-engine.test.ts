import { describe, it, expect } from 'vitest';
import { buildEtfScanRow, buildEtfScanSnapshot, type ScanInputRow } from './scan-engine';
import type { DailyBar } from './history';

function genTradingBars(count: number): DailyBar[] {
  const bars: DailyBar[] = [];
  const d = new Date('2024-01-01T00:00:00.000Z');
  while (bars.length < count) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) {
      const i = bars.length;
      bars.push({ date: d.toISOString().slice(0, 10), close: 10 + Math.sin(i / 7) * 0.5 + i * 0.003 });
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return bars;
}

function inputRow(overrides: Partial<ScanInputRow> = {}): ScanInputRow {
  return {
    code: '510300',
    name: '沪深300ETF',
    exchange: 'SH',
    assetClass: 'stock',
    marketScope: 'domestic',
    instrumentStatus: 'active',
    daily: genTradingBars(200),
    historySource: '东方财富',
    ...overrides,
  };
}

describe('buildEtfScanRow（§7）', () => {
  it('三周期快照齐全，日线 ready', () => {
    const row = buildEtfScanRow(inputRow());
    expect(row.code).toBe('510300');
    expect(row.name).toBe('沪深300ETF');
    expect(row.exchange).toBe('SH');
    expect(['monthly', 'weekly', 'daily']).toEqual(Object.keys(row.periods));
    expect(row.periods.daily.status).toBe('ready');
    expect(row.periods.weekly.status).toBe('ready');
    expect(row.periods.monthly.status).toBe('insufficient_history'); // 200 交易日 ≈ 8 月 < 35 月
  });

  it('可选字段与资产分类如实透传', () => {
    const row = buildEtfScanRow(inputRow({ code: '159915', exchange: 'SZ', assetClass: 'stock', marketScope: 'domestic', listingDate: '2013-01-08' }));
    expect(row.exchange).toBe('SZ');
    expect(row.listingDate).toBe('2013-01-08');
    expect(row.marketScope).toBe('domestic');
  });
});

describe('buildEtfScanSnapshot（§7）', () => {
  it('整批快照头字段显式记录（模式/调整/各版本/愉悦数）', () => {
    const snap = buildEtfScanSnapshot({ mode: 'confirmed', asOf: '2026-12-04', rows: [inputRow(), inputRow({ code: '159915', exchange: 'SZ' })] });
    expect(snap.schemaVersion).toBe(1);
    expect(snap.mode).toBe('confirmed');
    expect(snap.asOf).toBe('2026-12-04');
    expect(snap.adjustment).toBe('none');
    expect(snap.macdFormulaVersion).toBeTruthy();
    expect(snap.emaSeedPolicy).toBe('first-close-seed');
    expect(snap.aggregationVersion).toBe('aggregation-v1');
    expect(snap.rows).toHaveLength(2);
    expect(new Set(snap.rows.map((r) => r.code))).toEqual(new Set(['510300', '159915']));
  });
});