import { describe, it, expect } from 'vitest';
import { aggregateWeekly, aggregateMonthly, weekKey, monthKey, type DailyBar } from './aggregate';

function bars(datesAndCloses: Array<[string, number]>): DailyBar[] {
  return datesAndCloses.map(([date, close]) => ({ date, close }));
}

describe('周线 / 月线周期键（§6.1）', () => {
  it('weekKey：周一映射到自身', () => {
    expect(weekKey('2026-12-07')).toBe('2026-12-07');
  });

  it('weekKey：周五映射到本周周一', () => {
    expect(weekKey('2026-12-04')).toBe('2026-11-30');
  });

  it('weekKey：周日映射到本周周一', () => {
    expect(weekKey('2026-12-06')).toBe('2026-11-30');
  });

  it('monthKey：YYYY-MM', () => {
    expect(monthKey('2026-12-07')).toBe('2026-12');
    expect(monthKey('2026-11-30')).toBe('2026-11');
  });
});

describe('日线聚合周线（§6.1）', () => {
  it('完整交易周取周五收盘', () => {
    const weekly = aggregateWeekly(bars([
      ['2026-11-30', 1.0], ['2026-12-01', 1.1], ['2026-12-02', 1.2],
      ['2026-12-03', 1.3], ['2026-12-04', 1.4],
    ]));
    expect(weekly).toHaveLength(1);
    expect(weekly[0]).toEqual({ date: '2026-12-04', close: 1.4 });
  });

  it('短周（节假日周）只取实际最后交易日', () => {
    const weekly = aggregateWeekly(bars([['2026-12-01', 1.1], ['2026-12-02', 1.2]]));
    expect(weekly).toHaveLength(1);
    expect(weekly[0]).toEqual({ date: '2026-12-02', close: 1.2 });
  });

  it('跨周拆分两条', () => {
    const weekly = aggregateWeekly(bars([
      ['2026-11-30', 1.0], ['2026-12-04', 1.4], ['2026-12-07', 2.0], ['2026-12-11', 2.4],
    ]));
    expect(weekly).toHaveLength(2);
    expect(weekly[0]).toEqual({ date: '2026-12-04', close: 1.4 });
    expect(weekly[1]).toEqual({ date: '2026-12-11', close: 2.4 });
  });
});

describe('日线聚合月线（§6.1）', () => {
  it('同一自然月合并为月末最后交易日', () => {
    const monthly = aggregateMonthly(bars([
      ['2026-12-01', 1.1], ['2026-12-04', 1.4], ['2026-12-31', 2.0],
    ]));
    expect(monthly).toHaveLength(1);
    expect(monthly[0]).toEqual({ date: '2026-12-31', close: 2.0 });
  });

  it('跨月拆分两条，各取该月最后交易日', () => {
    const monthly = aggregateMonthly(bars([
      ['2026-11-30', 1.0], ['2026-12-01', 1.1], ['2026-12-04', 1.4],
    ]));
    expect(monthly).toHaveLength(2);
    expect(monthly[0]).toEqual({ date: '2026-11-30', close: 1.0 });
    expect(monthly[1]).toEqual({ date: '2026-12-04', close: 1.4 });
  });
});

describe('聚合输入校验', () => {
  it('同一交易日冲突收盘价 → 抛错', () => {
    expect(() => aggregateDailyList([{ date: '2026-12-04', close: 1.0 }, { date: '2026-12-04', close: 2.0 }])).toThrow(/冲突/);
  });

  it('无效日期 → 抛错', () => {
    expect(() => aggregateWeekly(bars([['2026-13-99', 1.0]]))).toThrow(/无效日期/);
  });

  it('非正收盘价 → 抛错', () => {
    expect(() => aggregateWeekly(bars([['2026-12-04', 0]]))).toThrow(/无效收盘价/);
  });

  it('same-date duplicate with equal close dedupes while sorted fast path stays in effect', () => {
    const weekly = aggregateWeekly(bars([
      ['2026-12-01', 1.1], ['2026-12-01', 1.1], ['2026-12-04', 1.4], ['2026-12-04', 1.4],
    ]));
    expect(weekly).toEqual([{ date: '2026-12-04', close: 1.4 }]);
  });

  it('unsorted duplicate with equal close still dedupes through the legacy path', () => {
    const weekly = aggregateWeekly(bars([
      ['2026-12-04', 1.4], ['2026-12-01', 1.1], ['2026-12-04', 1.4],
    ]));
    expect(weekly).toEqual([{ date: '2026-12-04', close: 1.4 }]);
  });

  it('乱序输入按升序处理后结果仍取每周期最后一根', () => {
    const weekly = aggregateWeekly(bars([
      ['2026-12-04', 1.4], ['2026-11-30', 1.0], ['2026-12-02', 1.2],
    ]));
    expect(weekly).toHaveLength(1);
    expect(weekly[0]).toEqual({ date: '2026-12-04', close: 1.4 });
  });
});

function aggregateDailyList(list: DailyBar[]) {
  return aggregateWeekly(list);
}

describe('§6.1 边界：跨年周 / 月末周末 / 次月首交易日 / 缺口 / 未来不改过去', () => {
  it('weekKey 跨年：12-31(周三) 与 1-01(周四) 同属 12-29 当周', () => {
    expect(weekKey('2025-12-31')).toBe('2025-12-29');
    expect(weekKey('2026-01-01')).toBe('2025-12-29');
  });

  it('monthKey 跨年：1-01 归次年 1 月，不落回 12 月', () => {
    expect(monthKey('2026-01-01')).toBe('2026-01');
    expect(monthKey('2025-12-31')).toBe('2025-12');
  });

  it('月末落在周末：取月末前最后交易日为月线收官', () => {
    // 2026-02 最后一天 28 号是周六，实际最后交易日 28 号之前；这里 2-27 为末根，次月首交易日 3-02
    const monthly = aggregateMonthly(bars([
      ['2026-02-26', 1.2], ['2026-02-27', 1.3], ['2026-03-02', 1.4],
    ]));
    expect(monthly).toHaveLength(2);
    expect(monthly[0]).toEqual({ date: '2026-02-27', close: 1.3 });
    expect(monthly[1]).toEqual({ date: '2026-03-02', close: 1.4 });
  });

  it('数据缺口（缺失交易日）：周线仍取该周实际最后一根', () => {
    // 跳过 12-03（周四），只剩 12-01、12-02、12-04
    const weekly = aggregateWeekly(bars([
      ['2026-12-01', 1.1], ['2026-12-02', 1.2], ['2026-12-04', 1.4],
    ]));
    expect(weekly).toHaveLength(1);
    expect(weekly[0]).toEqual({ date: '2026-12-04', close: 1.4 });
  });

  it('未来 K 线不改过去周期键与收官值（幂等前缀）', () => {
    const past = bars([['2026-12-01', 1.1], ['2026-12-04', 1.4]]);
    const withFuture = bars([
      ['2026-12-01', 1.1], ['2026-12-04', 1.4],
      ['2026-12-07', 2.0], ['2026-12-11', 2.4],
    ]);
    const pastWeekly = aggregateWeekly(past);
    const fullWeekly = aggregateWeekly(withFuture);
    expect(fullWeekly[0]).toEqual(pastWeekly[0]); // 过去周不变
    expect(fullWeekly).toHaveLength(2);
  });
});
describe('导出的周期键拒绝非法日历日期', () => {
  it('weekKey 与 monthKey 都拒绝格式错误和不存在的日期', () => {
    for (const invalid of ['2026-13-01', '2026-02-30', '2026/12/07', '']) {
      expect(() => weekKey(invalid)).toThrow(/无效日期/);
      expect(() => monthKey(invalid)).toThrow(/无效日期/);
    }
  });

  it('合法闰日仍可计算周期键', () => {
    expect(weekKey('2024-02-29')).toBe('2024-02-26');
    expect(monthKey('2024-02-29')).toBe('2024-02');
  });
});
