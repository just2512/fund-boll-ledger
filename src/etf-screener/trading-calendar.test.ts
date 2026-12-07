import { describe, it, expect } from 'vitest';
import { isTradingDay, previousNonTradingDay } from './trading-calendar';

const CAL = {
  holidays: new Set(['2026-10-01', '2026-10-02', '2026-10-05', '2026-10-06', '2026-10-07']), // 国庆
  makeupDays: new Set(['2026-10-10']), // 调休补班周六
};

describe('A 股交易日历（§6.2 确认 / §13 P8 调度）', () => {
  it('周末默认休市；工作日默认开市', () => {
    expect(isTradingDay('2026-11-28', CAL)).toBe(false); // 周六
    expect(isTradingDay('2026-11-29', CAL)).toBe(false); // 周日
    expect(isTradingDay('2026-11-27', CAL)).toBe(true); // 周五
  });

  it('法定假期工作日休市；调休补班周末开市', () => {
    expect(isTradingDay('2026-10-01', CAL)).toBe(false); // 国庆
    expect(isTradingDay('2026-10-10', CAL)).toBe(true); // 调休周六
  });

  it('非法日期 → false', () => {
    expect(isTradingDay('2026-13-99', CAL)).toBe(false);
    expect(isTradingDay('not-a-date', CAL)).toBe(false);
  });

  it('previousNonTradingDay 对非法日期和非法回看范围安全返回 undefined', () => {
    expect(previousNonTradingDay('2026-02-30', CAL, 7)).toBeUndefined();
    expect(previousNonTradingDay('not-a-date', CAL, 7)).toBeUndefined();
    expect(previousNonTradingDay('2026-11-27', CAL, -1)).toBeUndefined();
    expect(previousNonTradingDay('2026-11-27', CAL, 1.5)).toBeUndefined();
    expect(previousNonTradingDay('2026-11-28', CAL, 0)).toBe('2026-11-28');
  });

  it('previousNonTradingDay 向前找非交易日', () => {
    // 2026-11-28 是周六，前一天 11-27 周五是交易日 → 应返回 11-28
    expect(previousNonTradingDay('2026-11-28', CAL, 7)).toBe('2026-11-28');
    // 从 11-27(周五交易) 向前找，最近是 11-22(周日)
    expect(previousNonTradingDay('2026-11-27', CAL, 7)).toBe('2026-11-22');
  });
});