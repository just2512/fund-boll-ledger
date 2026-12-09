/** P3 真实行情：日/周/月完整 MACD 历史前缀一致性（live）。
 *
 * 普通测试默认跳过；本地真实数据验收：
 *   ETF_LIVE=1 npx vitest run src/etf-screener/real-history-prefix-invariance.live.test.ts
 *
 * 使用既有东方财富不复权日线 Provider，覆盖股票宽基、成长、行业、债券、
 * 商品、跨境及较新上市 ETF。将真实日线尾部切去 5 根，分别重建历史截止点，
 * 验证扩展行情不回溯改写此前所有已确认 MACD 历史点。
 * 本测试只验证公式历史序列一致性；不把历史不足的标的判为策略合格。
 */
declare const process: { env: Record<string, string | undefined> };

import { describe, expect, it } from 'vitest';
import { aggregateMonthly, aggregateWeekly, type DailyBar } from './aggregate';
import {
  fetchEastmoneyEtfDailyHistory,
  fetchEastmoneyEtfScanQuote,
} from './eastmoney-scan-source';
import {
  calculateMacdHistoryFromConfirmedSeries,
  selectConfirmedMacdBars,
  type MacdInterval,
} from '../macd';
import type { ConfirmedTechnicalSeries } from '../technical-state/types';

const SAMPLE: Array<[string, 'SH' | 'SZ', string]> = [
  ['510300', 'SH', '沪深300ETF（权益宽基）'],
  ['159915', 'SZ', '创业板ETF（成长权益）'],
  ['512880', 'SH', '证券ETF（行业权益）'],
  ['511010', 'SH', '国债ETF（债券）'],
  ['518880', 'SH', '黄金ETF（商品）'],
  ['513100', 'SH', '纳指ETF（跨境）'],
  ['588000', 'SH', '科创50ETF（较新上市权益）'],
];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function assertNormalizedHistogram(
  points: ReturnType<typeof calculateMacdHistoryFromConfirmedSeries>,
  label: string,
): void {
  for (const point of points) {
    expect(point.dif, label + ' ' + point.date + ' DIF').toBeTypeOf('number');
    expect(point.dea, label + ' ' + point.date + ' DEA').toBeTypeOf('number');
    expect(point.histogram, label + ' ' + point.date + ' histogram').toBeTypeOf('number');
    if (typeof point.dif !== 'number' || typeof point.dea !== 'number' ||
        typeof point.histogram !== 'number') {
      throw new Error(label + ' ' + point.date + ' MACD 历史字段缺失');
    }
    expect(point.histogram / 2, label + ' ' + point.date + ' H/2')
      .toBeCloseTo(point.dif - point.dea, 10);
  }
}

function confirmedHistory(
  daily: readonly DailyBar[],
  interval: MacdInterval,
  tradingDate: string,
  quotedAt: string,
) {
  const sourceBars = interval === 'daily'
    ? [...daily]
    : interval === 'weekly'
      ? aggregateWeekly(daily)
      : aggregateMonthly(daily);
  const selection = selectConfirmedMacdBars(sourceBars, interval, { tradingDate, quotedAt });
  expect(selection.valid, `${interval} source bars must be valid`).toBe(true);
  if (!selection.valid) throw new Error(selection.reason);

  const bars = selection.bars;
  const series: ConfirmedTechnicalSeries = {
    interval,
    asOfDate: bars[bars.length - 1]?.date ?? '',
    bars,
    excludedInProgressBar: selection.excludedInProgressBar,
  };
  return calculateMacdHistoryFromConfirmedSeries(series);
}

describe.skipIf(!process.env.ETF_LIVE)('P3 真实行情完整历史前缀一致性', () => {
  it('追加真实日线后，所有共同的已确认日/周/月 MACD 历史点逐点不变', async () => {
    const results: string[] = [];

    for (const [code, exchange, name] of SAMPLE) {
      const signal = new AbortController().signal;
      const daily = await fetchEastmoneyEtfDailyHistory(code, exchange, signal);
      const quote = await fetchEastmoneyEtfScanQuote(code, exchange, signal);
      expect(daily.length, `${name} daily history`).toBeGreaterThan(500);
      expect(daily[daily.length - 1].date <= quote.tradingDate, `${name} quote date must not precede history`).toBe(true);
      expect(daily.length, `${name} needs a five-bar extension`).toBeGreaterThan(5);

      const prefixDaily = daily.slice(0, -5);
      const prefixDate = prefixDaily[prefixDaily.length - 1].date;
      // Reconstruct the earlier historical cutoff at the source daily-close boundary.
      // This is not derived from device time or from a future quote.
      const prefixQuotedAt = `${prefixDate} 15:00:00（北京时间）`;
      console.log(`${name} ${code}: source=东方财富/fqt=0; quote=${quote.tradingDate} ${quote.quoteTime}; dailyBars=${daily.length}; prefixDailyBars=${prefixDaily.length}`);

      for (const interval of ['daily', 'weekly', 'monthly'] as const) {
        const prefixHistory = confirmedHistory(prefixDaily, interval, prefixDate, prefixQuotedAt);
        const extendedHistory = confirmedHistory(daily, interval, quote.tradingDate, quote.quoteTime);
        const extendedByDate = new Map(extendedHistory.map((point) => [point.date, point]));
        assertNormalizedHistogram(prefixHistory, name + ' ' + interval + ' prefix');
        assertNormalizedHistogram(extendedHistory, name + ' ' + interval + ' extended');

        const minimumPoints = interval === 'daily' ? 500 : interval === 'weekly' ? 100 : 35;
        expect(prefixHistory.length, `${name} ${interval} prefix history`).toBeGreaterThanOrEqual(minimumPoints);
        expect(extendedHistory.length, `${name} ${interval} extended history`).toBeGreaterThanOrEqual(prefixHistory.length);

        for (const point of prefixHistory) {
          expect(
            extendedByDate.get(point.date),
            `${name} ${interval} ${point.date} must remain unchanged`,
          ).toEqual(point);
        }

        results.push(`${code}/${interval}: prefix=${prefixHistory.length}, extended=${extendedHistory.length}, all shared points equal`);
      }

      console.log(`${name}: ${results.slice(-3).join('; ')}`);
      await sleep(250);
    }

    console.log(`P3 live prefix parity PASS candidates: ${SAMPLE.length}; ${results.join(' | ')}`);
  }, 180_000);
});
