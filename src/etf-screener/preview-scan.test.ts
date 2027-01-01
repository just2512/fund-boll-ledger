import { describe, expect, it } from 'vitest';
import { aggregateMonthly, aggregateWeekly } from './aggregate';
import { evaluateEtfProductionStrategies } from './etf-production-strategies';
import type { DailyBar } from './history';
import { buildProvisionalBar, isProvisionalNewer } from './preview';
import {
  buildPreviewEtfScanSnapshot,
  buildPreviewScanRow,
  buildUnavailablePreviewRow,
} from './preview-scan';
import type { ScanInputRow } from './scan-engine';

function genTradingBars(count: number, start = '2017-01-02'): DailyBar[] {
  const bars: DailyBar[] = [];
  const day = new Date(`${start}T00:00:00.000Z`);
  while (bars.length < count) {
    const weekday = day.getUTCDay();
    if (weekday !== 0 && weekday !== 6) {
      const index = bars.length;
      bars.push({ date: day.toISOString().slice(0, 10), close: 10 + Math.sin(index / 7) * 0.5 + index * 0.003 });
    }
    day.setUTCDate(day.getUTCDate() + 1);
  }
  return bars;
}

function nextTradingDay(date: string): string {
  const day = new Date(`${date}T00:00:00.000Z`);
  do { day.setUTCDate(day.getUTCDate() + 1); } while (day.getUTCDay() === 0 || day.getUTCDay() === 6);
  return day.toISOString().slice(0, 10);
}

function inputRow(overrides: Partial<ScanInputRow> = {}): ScanInputRow {
  const daily = genTradingBars(2000);
  const tradingDate = nextTradingDay(daily[daily.length - 1].date);
  return {
    code: '510300',
    name: '沪深300ETF',
    exchange: 'SH',
    assetClass: 'unknown',
    marketScope: 'domestic',
    instrumentStatus: 'unknown',
    daily,
    historySource: '东方财富',
    quoteSource: '东方财富',
    quoteTime: `${tradingDate} 10:30:00（北京时间）`,
    tradingDate,
    ...overrides,
  };
}

describe('P7 盘中预览三周期同源构造', () => {
  it('同一 confirmed 日线 + 同一 provisional bar 生成日/周/月快照并标记 provisional', () => {
    const input = inputRow();
    const quoteDate = nextTradingDay(input.daily[input.daily.length - 1].date);
    const price = input.daily[input.daily.length - 1].close + 0.5;
    const quote = { date: quoteDate, price, quoteTime: `${quoteDate} 10:30:00（北京时间）` };

    const row = buildPreviewScanRow(input, quote, quoteDate);
    const expected = {
      daily: [...input.daily, { date: quoteDate, close: price }],
      weekly: aggregateWeekly([...input.daily, { date: quoteDate, close: price }]),
      monthly: aggregateMonthly([...input.daily, { date: quoteDate, close: price }]),
    };

    for (const period of ['daily', 'weekly', 'monthly'] as const) {
      const snapshot = row.periods[period];
      expect(snapshot.status).toBe('ready');
      expect(snapshot.provisional).toBe(true);
      expect(snapshot.lastBarDate).toBe(quoteDate);
      expect(snapshot.close).toBe(price);
      expect(snapshot.barCount).toBe(expected[period].length);
      expect(snapshot.historyTail.at(-1)).toMatchObject({
        date: quoteDate,
        close: price,
        provisional: true,
      });
      expect(snapshot.historyTail.slice(0, -1).every((point) => point.provisional === false)).toBe(true);
      expect(snapshot.dif).toBeTypeOf('number');
      expect(snapshot.dea).toBeTypeOf('number');
      expect(snapshot.histogram).toBeCloseTo(2 * ((snapshot.dif as number) - (snapshot.dea as number)), 10);
    }
    // 三周期共用同一根 provisional bar，不得混入 confirmed 之外的其它序列。
    expect(row.periods.weekly.historyTail.at(-1)?.date).toBe(quoteDate);
    expect(row.periods.monthly.historyTail.at(-1)?.date).toBe(quoteDate);
    expect(row.tradingDate).toBe(quoteDate);
    expect(row.issues).toEqual([]);
  });

  it('日线 MACD 与仅 confirmed 历史计算结果隔离，同一输入可重复得到确定性结果', () => {
    const input = inputRow();
    const quoteDate = nextTradingDay(input.daily[input.daily.length - 1].date);
    const quote = { date: quoteDate, price: 12.34, quoteTime: `${quoteDate} 10:30:00（北京时间）` };
    const first = buildPreviewScanRow(input, quote, quoteDate);
    const second = buildPreviewScanRow(input, { ...quote }, quoteDate);
    expect(first.periods.daily.dif).toBe(second.periods.daily.dif);
    expect(first.periods.weekly.status).toBe('ready');

    // 已确认历史不足 35 根时 preview 也保持 insufficient_history，不伪造指标。
    const shortBars = genTradingBars(10, '2026-01-05');
    const shortDate = nextTradingDay(shortBars[shortBars.length - 1].date);
    const shortRow = buildPreviewScanRow(
      inputRow({ daily: shortBars, tradingDate: shortDate }),
      { date: shortDate, price: 11 },
      shortDate,
    );
    expect(shortRow.periods.daily.status).toBe('insufficient_history');
    expect(shortRow.periods.daily.provisional).toBe(true);
    expect(shortRow.periods.daily.barCount).toBe(11);
    expect(shortRow.periods.daily.historyTail).toEqual([]);
    expect(shortRow.periods.daily.dif).toBeUndefined();
    expect(shortRow.periods.daily.histogram).toBeUndefined();
  });

  it('provisional bar 不进入策略计算，极端盘中价不能制造新策略结果', () => {
    const input = inputRow();
    const quoteDate = nextTradingDay(input.daily[input.daily.length - 1].date);
    const expected = evaluateEtfProductionStrategies({
      daily: input.daily,
      instrumentStatus: input.instrumentStatus,
      asOfDate: input.daily[input.daily.length - 1].date,
      stale: false,
    });
    const normal = buildPreviewScanRow(input, { date: quoteDate, price: input.daily[input.daily.length - 1].close + 0.1 }, quoteDate);
    const extreme = buildPreviewScanRow(input, { date: quoteDate, price: 9999 }, quoteDate);
    expect(normal.strategyResults).toEqual(expected);
    expect(extreme.strategyResults).toEqual(expected);
    expect(extreme.strategyResults).toEqual(normal.strategyResults);
  });

  it.each([
    { label: '报价日期等于确认最后一根', quote: (last: string) => ({ date: last, price: 4.5 }), reason: '不晚于已确认最后一根' },
    { label: '报价日期早于确认最后一根', quote: () => ({ date: '2020-01-02', price: 4.5 }), reason: '不晚于已确认最后一根' },
    { label: '报价价格为 NaN', quote: (last: string) => ({ date: nextTradingDay(last), price: Number.NaN }), reason: '盘中报价无效' },
    { label: '报价价格为零', quote: (last: string) => ({ date: nextTradingDay(last), price: 0 }), reason: '盘中报价无效' },
    { label: '报价日期非法', quote: () => ({ date: '2026-02-30', price: 4.5 }), asOf: '2026-12-30', reason: '盘中报价无效' },
  ])('拒绝非法/过期报价并返回不可用行：$label', ({ quote, reason, asOf: explicitAsOf }) => {
    const input = inputRow();
    const lastDate = input.daily[input.daily.length - 1].date;
    const resolved = quote(lastDate);
    const asOf = explicitAsOf ?? resolved.date;
    const row = buildPreviewScanRow(input, resolved, asOf);
    expect(row.periods.daily.status).toBe('unavailable');
    expect(row.periods.weekly.status).toBe('unavailable');
    expect(row.periods.monthly.status).toBe('unavailable');
    expect(row.periods.daily.provisional).toBe(false);
    expect(row.periods.daily.historyTail).toEqual([]);
    expect(row.periods.daily.reason).toContain(reason);
    expect(row.issues[0]).toContain(reason);
    // 绝不覆盖确认 K 线：调用方传入的 confirmed 序列保持不变。
    expect(input.daily[input.daily.length - 1]).toEqual({ date: lastDate, close: input.daily[input.daily.length - 1].close });
  });

  it('报价日期与预览 asOf 不一致时拒绝混合日期', () => {
    const input = inputRow();
    const quoteDate = nextTradingDay(input.daily[input.daily.length - 1].date);
    const row = buildPreviewScanRow(
      input,
      { date: quoteDate, price: 12.5 },
      nextTradingDay(quoteDate),
    );
    expect(row.periods.daily.status).toBe('unavailable');
    expect(row.periods.daily.reason).toContain('asOf');
    expect(row.periods.daily.reason).toContain('拒绝混合日期');
  });

  it('缺少已确认历史时返回 unavailable 行，不凭空生成指标', () => {
    const input = inputRow({ daily: [] });
    const row = buildPreviewScanRow(input, { date: '2026-12-30', price: 4.2 }, '2026-12-30');
    expect(row.periods.daily.status).toBe('unavailable');
    expect(row.periods.daily.reason).toContain('缺少已确认日线历史');
    expect(row.periods.daily.historyTail).toEqual([]);
    expect(row.periods.daily.dif).toBeUndefined();
  });

  it('buildUnavailablePreviewRow 保留 metadata 并提供清晰 reason', () => {
    const input = inputRow({ daily: [] });
    const row = buildUnavailablePreviewRow(input, '无有效已确认历史缓存（cache_missing）');
    expect(row.code).toBe('510300');
    expect(row.name).toBe('沪深300ETF');
    expect(row.periods.daily.status).toBe('unavailable');
    expect(row.periods.daily.reason).toBe('无有效已确认历史缓存（cache_missing）');
    expect(row.issues).toEqual(['无有效已确认历史缓存（cache_missing）']);
  });

  it('组装 mode=preview 快照且 asOf 使用传入的可信报价日期', () => {
    const input = inputRow();
    const quoteDate = nextTradingDay(input.daily[input.daily.length - 1].date);
    const snapshot = buildPreviewEtfScanSnapshot({
      asOf: quoteDate,
      rows: [{ input, quote: { date: quoteDate, price: 12.5, quoteTime: `${quoteDate} 10:30:00（北京时间）` } }],
    });
    expect(snapshot.mode).toBe('preview');
    expect(snapshot.asOf).toBe(quoteDate);
    expect(snapshot.adjustment).toBe('none');
    expect(snapshot.rows).toHaveLength(1);
    expect(snapshot.rows[0].periods.daily.provisional).toBe(true);
    expect(snapshot.rows[0].periods.daily.lastBarDate).toBe(quoteDate);
  });

  it('复用 buildProvisionalBar / isProvisionalNewer 语义', () => {
    const confirmed = genTradingBars(5, '2026-12-01');
    const last = confirmed[confirmed.length - 1].date;
    const next = nextTradingDay(last);
    expect(isProvisionalNewer(last, next)).toBe(true);
    expect(buildProvisionalBar(confirmed, { date: next, price: 4.2 })).toEqual({ date: next, close: 4.2 });
  });
});
