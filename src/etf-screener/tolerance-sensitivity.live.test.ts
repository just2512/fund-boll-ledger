/** P0 真实 ETF 容差敏感性专项。
 *
 * 显式运行：
 *   ETF_TOLERANCE_LIVE=1 npx vitest run src/etf-screener/tolerance-sensitivity.live.test.ts
 *
 * 只请求东方财富不复权日线，分别对日/周/月真实 MACD 历史序列评估多个候选 EPS。
 * 不写入仓库数据文件，不调整默认容差；外部源失败必须保留为失败/UNKNOWN。
 */
declare const process: { env: Record<string, string | undefined> };

import { describe, expect, it } from 'vitest';
import { calculateMacdHistoryFromConfirmedSeries } from '../macd';
import type { MacdHistoryPoint } from '../macd';
import type { ConfirmedTechnicalSeries, TechnicalInterval } from '../technical-state/types';
import { aggregateMonthly, aggregateWeekly } from './aggregate';
import type { DailyBar } from './history';
import { TOLERANCE_VALUE } from './presets';

const HEADERS = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://quote.eastmoney.com/' };
const UT = 'bd1d9ddb04089700cf9c27f6f7426281';
const CANDIDATE_TOLERANCES = [5e-5, 1e-4, 2e-4, 5e-4] as const;
const SAMPLE: Array<[string, 'SH' | 'SZ', string]> = [
  ['510300', 'SH', '沪深300ETF'],
  ['159915', 'SZ', '创业板ETF'],
  ['512880', 'SH', '证券ETF'],
  ['510050', 'SH', 'ETF-510050'],
  ['513100', 'SH', '纳指ETF'],
];

async function fetchDaily(code: string, exchange: 'SH' | 'SZ', minBars = 1000): Promise<DailyBar[]> {
  const secid = `${exchange === 'SH' ? '1' : '0'}.${code}`;
  const pages: DailyBar[][] = [];
  let end = '20500101';
  let total = 0;

  while (total < minBars && pages.length < 4) {
    const url = new URL('https://push2his.eastmoney.com/api/qt/stock/kline/get');
    url.search = new URLSearchParams({
      secid,
      fields1: 'f1,f2,f3,f4,f5,f6',
      fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61',
      klt: '101',
      fqt: '0',
      end,
      lmt: '1000',
      ut: UT,
      _: String(Date.now()),
    }).toString();

    let page: DailyBar[] | undefined;
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const response = await fetch(url, { headers: HEADERS });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const json = await response.json();
        const klines = json?.data?.klines;
        if (!Array.isArray(klines)) throw new Error('响应缺少 data.klines');
        page = klines.map((line: string) => {
          const [date, , rawClose] = line.split(',');
          return { date, close: Number(rawClose) };
        });
        break;
      } catch (error) {
        lastError = error;
        if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 800 * (2 ** attempt)));
      }
    }
    if (!page) throw new Error(`${code} 拉取失败：${String(lastError)}`);
    if (page.length === 0) break;
    pages.push(page);
    total += page.length;

    let earliest = page[0].date;
    for (const bar of page) if (bar.date < earliest) earliest = bar.date;
    const previous = new Date(`${earliest}T00:00:00.000Z`);
    previous.setUTCDate(previous.getUTCDate() - 1);
    end = previous.toISOString().slice(0, 10).replace(/-/g, '');
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  const byDate = new Map<string, number>();
  for (const page of pages) {
    for (const bar of page) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(bar.date) || !Number.isFinite(bar.close) || bar.close <= 0) {
        throw new Error(`${code} 存在无效日线：${JSON.stringify(bar)}`);
      }
      const previous = byDate.get(bar.date);
      if (previous !== undefined && previous !== bar.close) throw new Error(`${code} 分页重叠冲突：${bar.date}`);
      byDate.set(bar.date, bar.close);
    }
  }
  return [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, close]) => ({ date, close }));
}

function intervalHistory(daily: readonly DailyBar[], interval: TechnicalInterval) {
  // 历史接口没有可信 quoteTime / period-close 证明：保守排除最新日线，
  // 周/月聚合后再排除最新周期，避免把进行中周期当作 confirmed 样本。
  const confirmedDaily = daily.slice(0, -1);
  const aggregated = interval === 'daily'
    ? confirmedDaily
    : interval === 'weekly'
      ? aggregateWeekly(confirmedDaily)
      : aggregateMonthly(confirmedDaily);
  const bars = interval === 'daily' ? aggregated : aggregated.slice(0, -1);
  const last = bars.at(-1);
  if (!last) throw new Error(`${interval} 无聚合数据`);
  const series: ConfirmedTechnicalSeries = {
    interval,
    asOfDate: last.date,
    bars: bars.map((bar) => ({ date: bar.date, close: bar.close })),
    excludedInProgressBar: false,
  };
  return { bars, history: calculateMacdHistoryFromConfirmedSeries(series) };
}

function summarize(code: string, name: string, interval: TechnicalInterval, history: ReturnType<typeof calculateMacdHistoryFromConfirmedSeries>) {
  const valid = history.filter((point) =>
    point.formulaReady && Number.isFinite(point.close) && Number.isFinite(point.dif) &&
    Number.isFinite(point.dea) && Number.isFinite(point.histogram),
  );
  if (valid.length < 35) throw new Error(`${code} ${interval} 有效 MACD 历史不足 35 根：${valid.length}`);

  const byTolerance = CANDIDATE_TOLERANCES.map((tolerance) => {
    let difNearZero = 0;
    let spreadNearZero = 0;
    let crossUp = 0;
    let crossDown = 0;
    let histogramUp = 0;
    let histogramDown = 0;
    for (let index = 0; index < valid.length; index += 1) {
      const point = valid[index];
      const epsilon = tolerance * Math.abs(point.close);
      const spread = (point.dif as number) - (point.dea as number);
      const normalizedHistogram = (point.histogram as number) / 2;
      if (Math.abs(point.dif as number) <= epsilon) difNearZero += 1;
      if (Math.abs(spread) <= epsilon) spreadNearZero += 1;
      if (Math.abs(normalizedHistogram - spread) > Math.max(1e-12, Math.abs(spread) * 1e-10)) {
        throw new Error(`${code} ${interval} ${point.date} histogram/2 与 DIF-DEA 不一致`);
      }
      if (index === 0) continue;
      const previous = valid[index - 1];
      const previousSpread = (previous.dif as number) - (previous.dea as number);
      // Production evaluates this transition as of the current point: one epsilon
      // derived from the current close applies to both sides of the cross.
      if (previousSpread < -epsilon && spread > epsilon) crossUp += 1;
      if (previousSpread > epsilon && spread < -epsilon) crossDown += 1;
      const histogramDelta = normalizedHistogram - (previous.histogram as number) / 2;
      // Histogram changes use the same as-of epsilon as production compare rules.
      if (histogramDelta > epsilon) histogramUp += 1;
      if (histogramDelta < -epsilon) histogramDown += 1;
    }
    return { tolerance, difNearZero, spreadNearZero, crossUp, crossDown, histogramUp, histogramDown };
  });

  const baseline = byTolerance.find((item) => item.tolerance === TOLERANCE_VALUE);
  if (!baseline) throw new Error('候选列表缺少当前默认 tolerance-v1');
  const changes = byTolerance.map((candidate) => ({
    tolerance: candidate.tolerance,
    difNearZeroDelta: candidate.difNearZero - baseline.difNearZero,
    spreadNearZeroDelta: candidate.spreadNearZero - baseline.spreadNearZero,
    crossUpDelta: candidate.crossUp - baseline.crossUp,
    crossDownDelta: candidate.crossDown - baseline.crossDown,
    histogramUpDelta: candidate.histogramUp - baseline.histogramUp,
    histogramDownDelta: candidate.histogramDown - baseline.histogramDown,
  }));

  return {
    code,
    name,
    interval,
    bars: valid.length,
    firstDate: valid[0].date,
    lastDate: valid.at(-1)?.date,
    latestClose: valid.at(-1)?.close,
    byTolerance,
    changesVsCurrentDefault: changes,
  };
}


describe('P0 tolerance sensitivity evaluator semantics', () => {
  it('uses the current as-of close epsilon for both sides of a cross and histogram delta', () => {
    const neutralHistory: MacdHistoryPoint[] = Array.from({ length: 33 }, (_, index) => ({
      date: new Date(Date.UTC(2026, 0, index + 1)).toISOString().slice(0, 10),
      close: 100,
      dif: 0,
      dea: 0,
      histogram: 0,
      formulaReady: true,
      zeroAxis: 'at-zero',
      lineRelation: 'equal',
      crossEvent: 'none',
      lastCross: 'unknown',
      arrangement: 'neutral',
      momentum: 'neutral',
    }));
    const history: MacdHistoryPoint[] = [
      ...neutralHistory,
      {
        date: '2026-02-03',
        close: 100,
        dif: 0,
        dea: 0.0005,
        histogram: -0.001,
        formulaReady: true,
        zeroAxis: 'at-zero',
        lineRelation: 'bearish',
        crossEvent: 'none',
        lastCross: 'unknown',
        arrangement: 'unknown',
        momentum: 'neutral',
      },
      {
        date: '2026-02-04',
        close: 1,
        dif: 0.0002,
        dea: 0,
        histogram: 0.0004,
        formulaReady: true,
        zeroAxis: 'above',
        lineRelation: 'bullish',
        crossEvent: 'golden',
        lastCross: 'golden',
        arrangement: 'new-golden',
        momentum: 'bull-strengthening',
      },
    ];

    const report = summarize('510300', '沪深300ETF', 'daily', history);
    const currentDefault = report.byTolerance.find((item) => item.tolerance === TOLERANCE_VALUE);
    expect(currentDefault).toMatchObject({ crossUp: 1, histogramUp: 1 });
  });
});

describe.skipIf(!process.env.ETF_TOLERANCE_LIVE)('P0 真实 ETF 容差敏感性（东方财富 fqt=0）', () => {
  it('覆盖 5 只 ETF × 日/周/月，并输出 EPS 候选对分类边界的影响', async () => {
    const report = [];
    for (const [code, exchange, name] of SAMPLE) {
      const requestedAt = new Date().toISOString();
      const daily = await fetchDaily(code, exchange, 1800);
      expect(daily.length, `${code} 日线历史不足`).toBeGreaterThanOrEqual(1800);
      for (const interval of ['daily', 'weekly', 'monthly'] as const) {
        const { history } = intervalHistory(daily, interval);
        report.push({ requestedAt, ...summarize(code, name, interval, history) });
      }
    }

    expect(report).toHaveLength(SAMPLE.length * 3);
    console.log(JSON.stringify({
      runAt: new Date().toISOString(),
      source: 'Eastmoney push2his',
      adjustment: 'none',
      toleranceVersion: 'tolerance-v1',
      currentDefault: TOLERANCE_VALUE,
      candidates: CANDIDATE_TOLERANCES,
      sampleCount: SAMPLE.length,
      intervalCount: 3,
      observations: report,
    }, null, 2));
  }, 240_000);
});
