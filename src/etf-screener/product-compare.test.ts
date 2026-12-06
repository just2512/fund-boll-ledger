import { describe, it, expect } from 'vitest';
import {
  alignActiveReturns,
  annualize,
  dailyReturns,
  isStaleReference,
  premiumDiscountPercent,
  trackingDeviation,
  trackingError,
  ANNUALIZATION_TRADING_DAYS,
  type LevelPoint,
} from './product-compare';

function L(date: string, value: number): LevelPoint {
  return { date, value };
}

describe('P9 产品比较数学核心（§13）', () => {
  it('dailyReturns：首根丢弃，连续比值 − 1', () => {
    const r = dailyReturns([L('2026-01-05', 1.0), L('2026-01-06', 1.1), L('2026-01-07', 1.21)]);
    expect(r!.length).toBe(2);
    expect(r![0].date).toBe('2026-01-06');
    expect(r![0].r).toBeCloseTo(0.1, 10);
    expect(r![1].r).toBeCloseTo(0.1, 10);
  });

  it('alignActiveReturns：取日期交集、非同步跳过、主动收益 = ETF−指数', () => {
    const etf = [L('2026-01-05', 1.0), L('2026-01-06', 1.1), L('2026-01-07', 1.21)];
    const idx = [L('2026-01-05', 1.0), L('2026-01-06', 1.05), L('2026-01-07', 1.08)];
    const a = alignActiveReturns(etf, idx)!;
    expect(a).toHaveLength(2);
    expect(a[0].date).toBe('2026-01-06');
    expect(a[0].etfReturn).toBeCloseTo(0.1, 10);
    expect(a[0].indexReturn).toBeCloseTo(0.05, 10);
    expect(a[0].activeReturn).toBeCloseTo(0.05, 10);
  });

  it('alignActiveReturns：非同步日期跳过，不填零', () => {
    const etf = [L('2026-01-05', 1.0), L('2026-01-06', 1.1), L('2026-01-08', 1.2)];
    const idx = [L('2026-01-05', 1.0), L('2026-01-06', 1.05), L('2026-01-07', 1.06)]; // 01-07 仅指数，01-08 仅 ETF
    const a = alignActiveReturns(etf, idx)!;
    expect(a.map((p) => p.date)).toEqual(['2026-01-06']);
  });

  it('trackingDeviation：有符号与绝对值，n=对齐观测根数', () => {
    const etf = [L('2026-01-05', 1.0), L('2026-01-06', 1.2), L('2026-01-07', 1.4)];
    const idx = [L('2026-01-05', 1.0), L('2026-01-06', 1.1), L('2026-01-07', 1.1)];
    const d = trackingDeviation(etf, idx, '2026-01-05', '2026-01-07');
    expect(d).toBeDefined();
    // TD = ETF 总收益(40%) − 指数总收益(10%) = 30%
    expect(d!.signed).toBeCloseTo(0.3, 8);
    expect(d!.absolute).toBeCloseTo(0.3, 8);
    expect(d!.n).toBe(3);
  });

  it('trackingDeviation：观测不足 2 / 同日期冲突 → undefined（MISSING）', () => {
    expect(trackingDeviation([L('2026-01-05', 1.0)], [L('2026-01-05', 1.0)], '2026-01-01', '2026-01-31')).toBeUndefined();
    const conflict = [L('2026-01-05', 1.0), L('2026-01-05', 1.1)];
    expect(trackingDeviation(conflict, [L('2026-01-05', 1.0), L('2026-01-06', 1.0)], '2026-01-01', '2026-01-31')).toBeUndefined();
  });

  it('trackingError：std(active, ddof=1) × sqrt(252)', () => {
    // 主动收益序列 [0.01, -0.01, 0.01, -0.01]
    const active = [0.01, -0.01, 0.01, -0.01];
    const mean = 0;
    const variance = active.reduce((s, v) => s + (v - mean) ** 2, 0) / (active.length - 1);
    const expected = Math.sqrt(variance) * Math.sqrt(ANNUALIZATION_TRADING_DAYS);
    expect(trackingError(active)).toBeCloseTo(expected, 10);
  });

  it('trackingError：样本 <2 → undefined；premiumDiscountPercent 参考值为 0 → undefined', () => {
    expect(trackingError([0.01])).toBeUndefined();
    expect(premiumDiscountPercent(1.1, 0)).toBeUndefined();
    expect(premiumDiscountPercent(1.1, 1.0)).toBeCloseTo(10, 8);
  });

  it('isStaleReference：跨境参考市场收盘 / 参考值陈旧 / 正常', () => {
    expect(isStaleReference({ crossBorder: true, referenceMarketClosed: true, referenceAgeExceeds: false })).toBe('reference-market-closed');
    expect(isStaleReference({ crossBorder: false, referenceMarketClosed: false, referenceAgeExceeds: true })).toBe('reference-stale');
    expect(isStaleReference({ crossBorder: false, referenceMarketClosed: false, referenceAgeExceeds: false })).toBe('none');
  });

  it('annualize：年化总收益，totalReturn<=-1 或天数为 0 → undefined', () => {
    // 20 个交易日收益 10% → (1.1)^(252/20)-1
    expect(annualize(0.1, 20)).toBeCloseTo(1.1 ** (252 / 20) - 1, 10);
    expect(annualize(-1, 20)).toBeUndefined();
    expect(annualize(0.1, 0)).toBeUndefined();
  });
});