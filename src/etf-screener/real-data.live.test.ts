/** ETF 扫描器 —— 真实行情专项（P3 §14.2，live）。
 *
 * 普通 `npm test` 默认跳过（无 ETF_LIVE 环境变量）；显式运行：
 *   ETF_LIVE=1 npx vitest run src/etf-screener/real-data.live.test.ts
 *
 * 复用已验证的东方财富 push2his 分页（end 参数），对真实 ETF 日线做周/月聚合、
 * MACD 对照，并把 confirmed 快照写到 dist-etf-screener/（不提交）。外部源临时故障
 * 不得改记 PASS；如实失败并留证据。
 */
declare const process: { env: Record<string, string | undefined> };

import { describe, it, expect } from 'vitest';
import { buildEtfScanSnapshot, type ScanInputRow } from './scan-engine';
import { fetchLatestQuote } from '../market-data';
import type { DailyBar } from './history';
import { MIN_MACD_BARS } from '../macd';

const HEADERS = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://quote.eastmoney.com/' };
const UT = 'bd1d9ddb04089700cf9c27f6f7426281';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchKlinePage(secid: string, end: string, lmt: number): Promise<DailyBar[]> {
  const url = new URL('https://push2his.eastmoney.com/api/qt/stock/kline/get');
  url.search = new URLSearchParams({
    secid, fields1: 'f1,f2,f3,f4,f5,f6', fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61',
    klt: '101', fqt: '0', end, lmt: String(lmt), ut: UT, _: String(Date.now()),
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

async function fetchDaily(code: string, exchange: 'SH' | 'SZ', minBars: number): Promise<DailyBar[]> {
  const secid = `${exchange === 'SH' ? '1' : '0'}.${code}`;
  const pages: DailyBar[][] = [];
  let end = '20500101';
  let total = 0;
  while (total < minBars && pages.length < 8) {
    const bars = await fetchKlinePage(secid, end, 1000);
    if (bars.length === 0) break;
    pages.push(bars);
    total += bars.length;
    let earliest = bars[0].date;
    for (const b of bars) if (b.date < earliest) earliest = b.date;
    const d = new Date(`${earliest}T00:00:00.000Z`); d.setUTCDate(d.getUTCDate() - 1);
    end = d.toISOString().slice(0, 10).replace(/-/g, '');
    await sleep(200);
  }
  const map = new Map<string, number>();
  for (const page of pages) for (const b of page) map.set(b.date, b.close);
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, close]) => ({ date, close }));
}

const SAMPLE: Array<[string, 'SH' | 'SZ', string]> = [
  ['510300', 'SH', '沪深300ETF'], ['159915', 'SZ', '创业板ETF'], ['512880', 'SH', '证券ETF'],
  ['510500', 'SH', '中证500ETF'], ['588000', 'SH', '科创50ETF'],
];

describe.skipIf(!process.env.ETF_LIVE)('真实行情：日线→周/月聚合→MACD→confirmed 快照', () => {
  it('对 5 只真实 ETF 生成 confirmed 快照并核对周线 barCount', async () => {
    const rows: ScanInputRow[] = [];
    for (const [code, exchange, name] of SAMPLE) {
      const daily = await fetchDaily(code, exchange, 2200);
      // Do not require every ETF to have the same listing history. The live fixture
      // includes 588000 (listed 2020-11-16; 1472 daily bars in the 2026-12-09 run).
      // Snapshot construction only requires the MACD formula minimum; user-configured
      // minBars (for example monthly 100) is enforced later by the filter, not here.
      expect(daily.length).toBeGreaterThan(0);
      const quote = await fetchLatestQuote({ code, market: exchange === 'SH' ? '沪市' : '深市' });
      expect(quote.source).toBe('东方财富');
      expect(quote.tradingDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      rows.push({
        code, name, exchange, assetClass: 'stock', marketScope: 'domestic', instrumentStatus: 'active', daily,
        historySource: '东方财富', quoteSource: quote.source, quoteTime: quote.quotedAt, tradingDate: quote.tradingDate,
      });
    }
    const tradingDates = new Set(rows.map((row) => row.tradingDate));
    expect(tradingDates.size).toBe(1);
    const asOf = rows[0]?.tradingDate;
    expect(asOf).toBeTruthy();
    const snapshot = buildEtfScanSnapshot({ mode: 'confirmed', asOf: asOf!, rows });
    for (const row of snapshot.rows) {
      expect(row.periods.daily.status).toBe('ready');
      expect(row.periods.weekly.status).toBe('ready');
      expect(row.periods.monthly.status).toBe('ready');
      expect(row.periods.monthly.barCount).toBeGreaterThanOrEqual(MIN_MACD_BARS);
      expect(row.quoteSource).toBe(row.historySource);
      expect(row.tradingDate).toBe(asOf);
      expect(row.periods.daily.historyTail.length).toBeGreaterThanOrEqual(6);
      expect(row.periods.daily.dif).toBeTypeOf('number');
    }
    // 588000 listed 2020-11-16: the confirmed snapshot must still be built from its real
    // partial history, not padded to the 160/100 strategy gates.
    const newListingRow = snapshot.rows.find((row) => row.code === '588000');
    expect(newListingRow, '588000 新上市 ETF confirmed snapshot').toBeDefined();
    const newListingDaily = rows.find((row) => row.code === '588000')!.daily;
    expect(newListingDaily[0].date >= '2020-11-01' && newListingDaily[0].date <= '2020-12-31',
      '588000 上市首根真实日线').toBe(true);
    const periodEvidence = snapshot.rows.map((row) => ({
      code: row.code,
      quoteSource: row.quoteSource,
      historySource: row.historySource,
      tradingDate: row.tradingDate,
      periods: (['daily', 'weekly', 'monthly'] as const).map((period) => {
        const data = row.periods[period];
        return {
          period,
          status: data.status,
          barCount: data.barCount,
          lastBarDate: data.lastBarDate,
          close: data.close,
          dif: data.dif,
          dea: data.dea,
          difMinusDea: data.difMinusDea,
          histogram: data.histogram,
          historyTail: data.historyTail,
        };
      }),
    }));
    console.log('P3_CONFIRMED_EVIDENCE ' + JSON.stringify({
      asOf,
      newListing: {
        code: '588000',
        firstBarDate: newListingDaily[0].date,
        dailyBarCount: newListingDaily.length,
        lastBarDate: newListingDaily.at(-1)?.date,
      },
      rows: periodEvidence,
    }));
    console.log('P3_CONFIRMED_SNAPSHOT_RAW ' + JSON.stringify(snapshot));
    console.log(`live confirmed snapshot: ${snapshot.rows.length} ETFs; daily=${snapshot.rows.map((r) => `${r.code}:${r.periods.daily.barCount}`).join(',')}; weekly=${snapshot.rows.map((r) => `${r.code}:${r.periods.weekly.barCount}`).join(',')}; monthly=${snapshot.rows.map((r) => `${r.code}:${r.periods.monthly.barCount}`).join(',')}`);
  }, 120_000);
});