/** ETF 扫描器 —— P3 周/月聚合 vs 直连周/月行情逐根对照（live，§14.2）。
 *
 * 普通 `npm test` 跳过；显式运行：
 *   ETF_LIVE=1 npx vitest run src/etf-screener/aggregate-direct.live.test.ts
 *
 * 用同一来源（东方财富 push2his）分别取 klt=101 日线做周/月聚合，与直连 klt=102（周）、
 * klt=103（月）对照同一日历周期的收盘价。逐根报告差异，绝不把外部源故障改记 PASS。
 */
declare const process: { env: Record<string, string | undefined> };

import { describe, it, expect } from 'vitest';
import { aggregateWeekly, aggregateMonthly, weekKey, monthKey, type DailyBar } from './aggregate';
import { fetchEastmoneyEtfDailyHistory } from './eastmoney-scan-source';
import { calculateMacdFromConfirmedSeries, calculateMacdHistoryFromConfirmedSeries, MIN_MACD_BARS } from '../macd';

const HEADERS = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://quote.eastmoney.com/' };
const UT = 'bd1d9ddb04089700cf9c27f6f7426281';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function klinePage(secid: string, klt: string, lmt: number): Promise<DailyBar[]> {
  const url = new URL('https://push2his.eastmoney.com/api/qt/stock/kline/get');
  url.search = new URLSearchParams({
    secid, fields1: 'f1,f2,f3,f4,f5,f6', fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61',
    klt, fqt: '0', end: '20500101', lmt: String(lmt), ut: UT, _: String(Date.now()),
  }).toString();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const res = await fetch(url, { headers: HEADERS });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const klines = json?.data?.klines;
      if (!Array.isArray(klines)) throw new Error('无 klines');
      return klines.map((line: string) => { const [date, , close] = line.split(','); return { date, close: Number(close) }; });
    } catch (error) {
      if (attempt === 3) throw error;
      await sleep(800 * (2 ** attempt));
    }
  }
  return [];
}

// 覆盖宽基股票、成长股票、行业、债券、商品、跨境六类真实场内 ETF。
const SAMPLE: Array<[string, 'SH' | 'SZ', string]> = [
  ['510300', 'SH', '沪深300ETF'],
  ['159915', 'SZ', '创业板ETF'],
  ['512880', 'SH', '证券ETF'],
  ['511010', 'SH', '国债ETF'],
  ['518880', 'SH', '黄金ETF'],
  ['513100', 'SH', '纳指ETF'],
];
// Match the default strategy's history requirements (P0): weekly 160 / monthly 100.
const MIN_WEEKLY_OVERLAP = 160;
const MIN_MONTHLY_OVERLAP = 100;

// Official SSE fund-manager distribution notice:
// 510300 paid RMB 0.69 per 10 units; record date 2024-01-17; ex-dividend date 2024-01-18.
// https://www.sse.com.cn/disclosure/fund/announcement/c/new/2024-01-11/510300_20240111_QQFV.pdf
const EX_DIVIDEND_CASE = {
  code: '510300',
  recordDate: '2024-01-17',
  exDividendDate: '2024-01-18',
  cashPerUnit: 0.069,
} as const;

function toKeyMap(bars: DailyBar[], keyOf: (d: string) => string): Map<string, number> {
  const m = new Map<string, number>();
  for (const b of bars) m.set(keyOf(b.date), b.close);
  return m;
}

interface MacdParityEvidence {
  interval: 'weekly' | 'monthly';
  overlapBars: number;
  barsUsed?: number;
  asOfDate?: string;
  emaSeedDate?: string;
  dif: number;
  dea: number;
  histogram: number;
  difMinusDea: number;
  historyTail: Array<{ date: string; close: number; dif?: number; dea?: number; histogram?: number }>;
  exDividend?: {
    period: string; aggregate: Record<string, number>; direct: Record<string, number>;
  };
}

function assertMacdParity(
  aggregateBars: DailyBar[],
  directBars: DailyBar[],
  keyOf: (date: string) => string,
  interval: 'weekly' | 'monthly',
  name: string,
  exDividendDate?: string,
): MacdParityEvidence {
  const directByKey = new Map(directBars.map((bar) => [keyOf(bar.date), bar]));
  const overlap = aggregateBars.flatMap((bar) => {
    const direct = directByKey.get(keyOf(bar.date));
    return direct ? [{ aggregate: bar, direct }] : [];
  });
  expect(overlap.length, `${name} ${interval} MACD 对照样本`).toBeGreaterThanOrEqual(MIN_MACD_BARS);

  const aggregateSeriesBars = overlap.map(({ aggregate }) => aggregate);
  const directSeriesBars = overlap.map(({ aggregate, direct }) => ({
    date: aggregate.date,
    close: direct.close,
  }));
  for (const { aggregate, direct } of overlap) {
    expect(direct.date, `${name} ${interval} lastBarDate`).toBe(aggregate.date);
    expect(direct.close, `${name} ${interval} close`).toBeCloseTo(aggregate.close, 10);
  }

  const calculate = (bars: DailyBar[]) => {
    const series = {
      interval,
      asOfDate: bars[bars.length - 1].date,
      bars,
      excludedInProgressBar: false,
    };
    return {
      state: calculateMacdFromConfirmedSeries(series),
      history: calculateMacdHistoryFromConfirmedSeries(series),
    };
  };
  const aggregateResult = calculate(aggregateSeriesBars);
  const directResult = calculate(directSeriesBars);
  expect(aggregateResult.state.availability, `${name} ${interval} 聚合 MACD`).toBe('ready');
  expect(directResult.state.availability, `${name} ${interval} 直连 MACD`).toBe('ready');

  for (const field of ['barsUsed', 'asOfDate', 'emaSeedDate'] as const) {
    expect(directResult.state[field], `${name} ${interval} ${field}`)
      .toBe(aggregateResult.state[field]);
  }
  for (const field of ['dif', 'dea', 'histogram'] as const) {
    expect(directResult.state[field], `${name} ${interval} ${field}`)
      .toBeCloseTo(aggregateResult.state[field] as number, 10);
  }
  const tail = (points: typeof aggregateResult.history) => points.slice(-10).map((point) => ({
    date: point.date, close: point.close, dif: point.dif, dea: point.dea, histogram: point.histogram,
  }));
  expect(tail(directResult.history), `${name} ${interval} historyTail`)
    .toEqual(tail(aggregateResult.history));

  const evidence: MacdParityEvidence = {
    interval,
    overlapBars: overlap.length,
    barsUsed: aggregateResult.state.barsUsed,
    asOfDate: aggregateResult.state.asOfDate,
    emaSeedDate: aggregateResult.state.emaSeedDate,
    dif: aggregateResult.state.dif as number,
    dea: aggregateResult.state.dea as number,
    histogram: aggregateResult.state.histogram as number,
    difMinusDea: (aggregateResult.state.dif as number) - (aggregateResult.state.dea as number),
    historyTail: tail(aggregateResult.history),
  };

  if (exDividendDate) {
    const eventPeriodKey = keyOf(exDividendDate);
    const eventPair = overlap.find(({ aggregate }) => keyOf(aggregate.date) === eventPeriodKey);
    expect(eventPair, `${name} ${interval} 除息周期必须在日线聚合与直连交集中`).toBeDefined();
    if (!eventPair) throw new Error(name + ' ' + interval + ' 缺少除息周期 ' + eventPeriodKey);

    const eventDate = eventPair.aggregate.date;
    const aggregateEvent = aggregateResult.history.find((point) => point.date === eventDate);
    const directEvent = directResult.history.find((point) => point.date === eventDate);
    expect(aggregateEvent, `${name} ${interval} 聚合除息周期 MACD`).toBeDefined();
    expect(directEvent, `${name} ${interval} 直连除息周期 MACD`).toBeDefined();
    if (!aggregateEvent || !directEvent) throw new Error(name + ' ' + interval + ' 缺少除息周期 MACD 历史点');

    for (const field of ['close', 'dif', 'dea', 'histogram'] as const) {
      const aggregateValue = aggregateEvent[field];
      const directValue = directEvent[field];
      expect(aggregateValue, `${name} ${interval} 聚合除息周期 ${field}`).toBeTypeOf('number');
      expect(directValue, `${name} ${interval} 直连除息周期 ${field}`).toBeTypeOf('number');
      if (typeof aggregateValue !== 'number' || typeof directValue !== 'number') {
        throw new Error(name + ' ' + interval + ' 除息周期缺少 ' + field);
      }
      expect(directValue, `${name} ${interval} 除息周期 ${field}`)
        .toBeCloseTo(aggregateValue, 10);
    }

    // The normalized comparison operand is H/2 and must equal DIF - DEA on both sources.
    const aggregateNormalized = aggregateEvent.histogram! / 2;
    const directNormalized = directEvent.histogram! / 2;
    const aggregateDifMinusDea = aggregateEvent.dif! - aggregateEvent.dea!;
    const directDifMinusDea = directEvent.dif! - directEvent.dea!;
    expect(aggregateNormalized, `${name} ${interval} 聚合除息周期 H/2`)
      .toBeCloseTo(aggregateDifMinusDea, 10);
    expect(directNormalized, `${name} ${interval} 直连除息周期 H/2`)
      .toBeCloseTo(directDifMinusDea, 10);
    expect(directNormalized, `${name} ${interval} 除息周期规范化值`)
      .toBeCloseTo(aggregateNormalized, 10);

    evidence.exDividend = {
      period: eventDate,
      aggregate: {
        close: aggregateEvent.close as number,
        dif: aggregateEvent.dif as number,
        dea: aggregateEvent.dea as number,
        histogram: aggregateEvent.histogram as number,
      },
      direct: {
        close: directEvent.close as number,
        dif: directEvent.dif as number,
        dea: directEvent.dea as number,
        histogram: directEvent.histogram as number,
      },
    };
  }
  return evidence;
}

describe.skipIf(!process.env.ETF_LIVE)('P3 周/月聚合 vs 直连行情逐根对照', () => {
  it('日线聚合的周线/月线收盘价与直连 klt=102/103 一致', async () => {
    const mismatches: string[] = [];
    for (const [code, exchange, name] of SAMPLE) {
      const secid = `${exchange === 'SH' ? '1' : '0'}.${code}`;
      const daily = await fetchEastmoneyEtfDailyHistory(code, exchange, new AbortController().signal);
      const exDividendCase = code === EX_DIVIDEND_CASE.code ? EX_DIVIDEND_CASE : undefined;
      if (exDividendCase) {
        const dailyByDate = new Map(daily.map((bar) => [bar.date, bar.close]));
        expect(dailyByDate.get(exDividendCase.recordDate), '除息前权益登记日真实不复权日线').toBeGreaterThan(0);
        expect(dailyByDate.get(exDividendCase.exDividendDate), '官方除息日真实不复权日线').toBeGreaterThan(0);
        console.log(code + ' official distribution: RMB ' + exDividendCase.cashPerUnit + '/unit; record=' + exDividendCase.recordDate + '; ex-date=' + exDividendCase.exDividendDate + '; source=Eastmoney fqt=0');
      }
      const weeklyAgg = aggregateWeekly(daily);
      const monthlyAgg = aggregateMonthly(daily);
      const weeklyDirect = await klinePage(secid, '102', 200);
      const monthlyDirect = await klinePage(secid, '103', 120);
      await sleep(250);

      const wkAgg = toKeyMap(weeklyAgg, weekKey);
      const moAgg = toKeyMap(monthlyAgg, monthKey);
      const wkDir = toKeyMap(weeklyDirect, weekKey);
      const moDir = toKeyMap(monthlyDirect, monthKey);

      expect(daily.length, `${name} 生产分页日线历史覆盖`).toBeGreaterThan(0);
      expect(weeklyDirect.length, `${name} 直连周线历史覆盖`).toBeGreaterThanOrEqual(MIN_WEEKLY_OVERLAP);
      expect(monthlyDirect.length, `${name} 直连月线历史覆盖`).toBeGreaterThanOrEqual(MIN_MONTHLY_OVERLAP);

      let wkSame = 0, wkDiff = 0, moSame = 0, moDiff = 0;
      for (const [k, v] of wkAgg) {
        const d = wkDir.get(k);
        if (d === undefined) continue;
        if (Math.abs(d - v) < 1e-9) wkSame += 1; else { wkDiff += 1; mismatches.push(`${name} 周 ${k}: 聚合 ${v} vs 直连 ${d}`); }
      }
      for (const [k, v] of moAgg) {
        const d = moDir.get(k);
        if (d === undefined) continue;
        if (Math.abs(d - v) < 1e-9) moSame += 1; else { moDiff += 1; mismatches.push(`${name} 月 ${k}: 聚合 ${v} vs 直连 ${d}`); }
      }
      expect(wkSame + wkDiff, `${name} 周线有效对照交集`).toBeGreaterThanOrEqual(MIN_WEEKLY_OVERLAP);
      expect(moSame + moDiff, `${name} 月线有效对照交集`).toBeGreaterThanOrEqual(MIN_MONTHLY_OVERLAP);
      expect(wkDiff).toBe(0);
      expect(moDiff).toBe(0);
      const weeklyAggLast = weeklyAgg.at(-1);
      const weeklyDirectLast = weeklyDirect.at(-1);
      const monthlyAggLast = monthlyAgg.at(-1);
      const monthlyDirectLast = monthlyDirect.at(-1);
      expect(weeklyDirectLast && weekKey(weeklyDirectLast.date), `${name} 周线 lastBarDate`)
        .toBe(weeklyAggLast && weekKey(weeklyAggLast.date));
      expect(monthlyDirectLast && monthKey(monthlyDirectLast.date), `${name} 月线 lastBarDate`)
        .toBe(monthlyAggLast && monthKey(monthlyAggLast.date));
      const weeklyEvidence = assertMacdParity(weeklyAgg, weeklyDirect, weekKey, 'weekly', name, exDividendCase?.exDividendDate);
      const monthlyEvidence = assertMacdParity(monthlyAgg, monthlyDirect, monthKey, 'monthly', name, exDividendCase?.exDividendDate);
      console.log('P3_PARITY ' + JSON.stringify({
        code,
        name,
        daily: {
          barCount: daily.length,
          firstBarDate: daily[0]?.date,
          lastBarDate: daily.at(-1)?.date,
          lastClose: daily.at(-1)?.close,
        },
        weekly: {
          aggregateBarCount: weeklyAgg.length,
          directBarCount: weeklyDirect.length,
          directFirstBarDate: weeklyDirect[0]?.date,
          directLastBarDate: weeklyDirect.at(-1)?.date,
          overlap: wkSame + wkDiff,
          same: wkSame,
          diff: wkDiff,
        },
        monthly: {
          aggregateBarCount: monthlyAgg.length,
          directBarCount: monthlyDirect.length,
          directFirstBarDate: monthlyDirect[0]?.date,
          directLastBarDate: monthlyDirect.at(-1)?.date,
          overlap: moSame + moDiff,
          same: moSame,
          diff: moDiff,
        },
        weeklyMacd: weeklyEvidence,
        monthlyMacd: monthlyEvidence,
      }));
    }
    expect(mismatches).toEqual([]);
    console.log('P3 逐根对照：6 类 ETF 周线/月线聚合收盘价与直连行情在交集上全部一致');
  }, 120_000);
});