import { describe, expect, it } from 'vitest';
import { selectConfirmedMacdBars } from './macd';

const bars = (...dates: string[]) => dates.map((date, index) => ({
  date,
  close: 10 + index,
}));

describe('源端交易日期与 K 线收盘确认（P0）', () => {
  it('缺少或格式错误的 source tradingDate 必须 fail closed', () => {
    expect(selectConfirmedMacdBars(bars('2024-01-02'), 'daily', {})).toMatchObject({
      valid: false,
      reason: expect.stringContaining('可信行情交易日期'),
    });
    expect(selectConfirmedMacdBars(bars('2024-01-02'), 'daily', {
      tradingDate: '2024-02-30',
    })).toMatchObject({ valid: false });
  });

  it('当日日线在 15:00 北京时间之前不确认', () => {
    const result = selectConfirmedMacdBars(
      bars('2024-01-02', '2024-01-03'),
      'daily',
      { tradingDate: '2024-01-03', quotedAt: '2024-01-03 14:59:59（北京时间）' },
    );
    expect(result).toEqual({
      valid: true,
      bars: [{ date: '2024-01-02', close: 10 }],
      excludedInProgressBar: true,
    });
  });

  it('当日日线在同一 source tradingDate 的 15:00 起确认', () => {
    const result = selectConfirmedMacdBars(
      bars('2024-01-02', '2024-01-03'),
      'daily',
      { tradingDate: '2024-01-03', quotedAt: '2024-01-03 15:00:00（北京时间）' },
    );
    expect(result).toEqual({
      valid: true,
      bars: [
        { date: '2024-01-02', close: 10 },
        { date: '2024-01-03', close: 11 },
      ],
      excludedInProgressBar: false,
    });
  });

  it('daily quote timestamp 日期不匹配或缺少时间时不确认同日 bar', () => {
    for (const quotedAt of ['2024-01-02 15:30:00（北京时间）', '2024-01-03（北京时间）', undefined]) {
      const result = selectConfirmedMacdBars(
        bars('2024-01-02', '2024-01-03'),
        'daily',
        { tradingDate: '2024-01-03', quotedAt },
      );
      expect(result).toMatchObject({
        valid: true,
        bars: [{ date: '2024-01-02', close: 10 }],
        excludedInProgressBar: true,
      });
    }
  });

  it('同一交易周内的 weekly bar 即使 15:00 之后也不确认', () => {
    const result = selectConfirmedMacdBars(
      bars('2023-12-29', '2024-01-03'),
      'weekly',
      { tradingDate: '2024-01-03', quotedAt: '2024-01-03 15:30:00（北京时间）' },
    );
    expect(result).toEqual({
      valid: true,
      bars: [{ date: '2023-12-29', close: 10 }],
      excludedInProgressBar: true,
    });
  });

  it('同一自然月内的 monthly bar 必须排除', () => {
    const result = selectConfirmedMacdBars(
      bars('2023-12-29', '2024-01-03'),
      'monthly',
      { tradingDate: '2024-01-03', quotedAt: '2024-01-03 15:30:00（北京时间）' },
    );
    expect(result).toEqual({
      valid: true,
      bars: [{ date: '2023-12-29', close: 10 }],
      excludedInProgressBar: true,
    });
  });

  it('quote tradingDate 进入下一周 / 月后才确认上一周期 bar', () => {
    const weekly = selectConfirmedMacdBars(
      bars('2024-01-03'),
      'weekly',
      { tradingDate: '2024-01-08', quotedAt: '2024-01-08 09:30:00（北京时间）' },
    );
    const monthly = selectConfirmedMacdBars(
      bars('2024-01-03'),
      'monthly',
      { tradingDate: '2024-02-01', quotedAt: '2024-02-01 09:30:00（北京时间）' },
    );
    expect(weekly).toMatchObject({ valid: true, excludedInProgressBar: false, bars: [{ date: '2024-01-03' }] });
    expect(monthly).toMatchObject({ valid: true, excludedInProgressBar: false, bars: [{ date: '2024-01-03' }] });
  });

  it('晚于可信 source tradingDate 的未来 K 线拒绝整个序列', () => {
    expect(selectConfirmedMacdBars(
      bars('2024-01-02', '2024-01-04'),
      'daily',
      { tradingDate: '2024-01-03', quotedAt: '2024-01-03 15:30:00（北京时间）' },
    )).toMatchObject({ valid: false, reason: expect.stringContaining('晚于') });
  });

  it('同日期冲突收盘价拒绝整个序列', () => {
    expect(selectConfirmedMacdBars([
      { date: '2024-01-02', close: 10 },
      { date: '2024-01-02', close: 11 },
    ], 'daily', {
      tradingDate: '2024-01-03',
      quotedAt: '2024-01-03 15:30:00（北京时间）',
    })).toMatchObject({ valid: false, reason: expect.stringContaining('冲突') });
  });
});
