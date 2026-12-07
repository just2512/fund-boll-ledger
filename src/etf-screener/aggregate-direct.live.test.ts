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
const MIN_WEEKLY_OVERLAP = 30;
const MIN_MONTHLY_OVERLAP = 12;

function toKeyMap(bars: DailyBar[], keyOf: (d: string) => string): Map<string, number> {
  const m = new Map<string, number>();
  for (const b of bars) m.set(keyOf(b.date), b.close);
  return m;
}

describe.skipIf(!process.env.ETF_LIVE)('P3 周/月聚合 vs 直连行情逐根对照', () => {
  it('日线聚合的周线/月线收盘价与直连 klt=102/103 一致', async () => {
    const mismatches: string[] = [];
    for (const [code, exchange, name] of SAMPLE) {
      const secid = `${exchange === 'SH' ? '1' : '0'}.${code}`;
      const daily = await klinePage(secid, '101', 500);
      const weeklyAgg = aggregateWeekly(daily);
      const monthlyAgg = aggregateMonthly(daily);
      const weeklyDirect = await klinePage(secid, '102', 100);
      const monthlyDirect = await klinePage(secid, '103', 30);
      await sleep(250);

      const wkAgg = toKeyMap(weeklyAgg, weekKey);
      const moAgg = toKeyMap(monthlyAgg, monthKey);
      const wkDir = toKeyMap(weeklyDirect, weekKey);
      const moDir = toKeyMap(monthlyDirect, monthKey);

      expect(daily.length, `${name} 日线历史覆盖`).toBeGreaterThanOrEqual(150);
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
      console.log(`${name}: 周线对照 ${wkSame} / ${wkDiff}；月线对照 ${moSame} / ${moDiff}`);
      expect(wkDiff).toBe(0);
      expect(moDiff).toBe(0);
    }
    expect(mismatches).toEqual([]);
    console.log('P3 逐根对照：3 只 ETF 周线/月线聚合收盘价与直连行情在交集上全部一致');
  }, 120_000);
});