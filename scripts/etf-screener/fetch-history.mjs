#!/usr/bin/env node
/** 拉取单只 ETF 的东方财富不复权日线，按 end 参数向前翻页直到达到目标根数。
 *
 * 实测（2026-12-06）：push2his kline klt=101 fqt=0 lmt 上限 1000，end 含当日的
 * YYYYMMDD 边界，翻页时用「本页最早交易日 - 1 天」作为下一页 end。
 * 纯函数（分页/合并/缓存键）见 src/etf-screener/history.ts；本脚本是网络适配器。
 *
 * 用法：node scripts/etf-screener/fetch-history.mjs <code> <exchange> [minBars]
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const HEADERS = {
  'User-Agent': 'Mozilla/5.0',
  Referer: 'https://quote.eastmoney.com/',
};
const UT = 'bd1d9ddb04089700cf9c27f6f7426281';
const PARSER_VERSION = 'kline-v1';

function nextEnd(bars) {
  let earliest = bars[0].date;
  for (const b of bars) if (b.date < earliest) earliest = b.date;
  const d = new Date(`${earliest}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

function merge(pages) {
  const map = new Map();
  for (const page of pages) {
    for (const bar of page) {
      const prev = map.get(bar.date);
      if (prev !== undefined && prev !== bar.close) throw new Error(`分页重叠冲突 ${bar.date}`);
      map.set(bar.date, bar.close);
    }
  }
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, close]) => ({ date, close }));
}

async function fetchOnePage(secid, end, lmt) {
  const url = new URL('https://push2his.eastmoney.com/api/qt/stock/kline/get');
  url.search = new URLSearchParams({
    secid,
    fields1: 'f1,f2,f3,f4,f5,f6',
    fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61',
    klt: '101', fqt: '0', end, lmt: String(lmt), ut: UT,
    _: String(Date.now()),
  }).toString();
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`kline HTTP ${res.status}`);
  const json = await res.json();
  const klines = json?.data?.klines;
  if (!Array.isArray(klines)) throw new Error('kline 响应缺少 data.klines');
  return klines.map((line) => {
    const [date, , close] = line.split(',');
    return { date, close: Number(close) };
  });
}

export async function fetchDailyHistory({ code, exchange, minBars = 160, maxBarsPerPage = 1000 }) {
  if (!/^\\d{6}$/.test(code)) throw new Error('code 必须为 6 位证券代码');
  if (exchange !== 'SH' && exchange !== 'SZ') throw new Error('exchange 必须为 SH 或 SZ');
  if (!Number.isInteger(minBars) || minBars < 1) throw new Error('minBars 必须为正整数');
  if (!Number.isInteger(maxBarsPerPage) || maxBarsPerPage < 1 || maxBarsPerPage > 1000) {
    throw new Error('maxBarsPerPage 必须为 1～1000 的整数');
  }
  const market = exchange === 'SH' ? '1' : '0';
  const secid = `${market}.${code}`;
  const pages = [];
  let end = '20500101';
  let total = 0;
  while (total < minBars && pages.length < 20) {
    const bars = await fetchOnePage(secid, end, maxBarsPerPage);
    if (bars.length === 0) break;
    pages.push(bars);
    total += bars.length;
    end = nextEnd(bars);
  }
  const bars = merge(pages);
  return {
    schemaVersion: 1,
    code,
    exchange,
    historySource: '东方财富',
    adjustment: 'none',
    parserVersion: PARSER_VERSION,
    fetchedAt: new Date().toISOString(),
    barCount: bars.length,
    firstBarDate: bars[0]?.date,
    lastBarDate: bars[bars.length - 1]?.date,
    bars,
  };
}

const isMain = process.argv[1] && process.argv[1].endsWith('fetch-history.mjs');
if (isMain) {
  const code = process.argv[2];
  const exchange = (process.argv[3] ?? 'SH').toUpperCase();
  const minBars = Number(process.argv[4] ?? 160);
  if (!/^\d{6}$/.test(code)) throw new Error('用法：fetch-history.mjs <code> <SH|SZ> [minBars]');
  const out = await fetchDailyHistory({ code, exchange, minBars });
  const outDir = join(process.cwd(), 'dist-etf-screener');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, `history-${exchange}-${code}.json`), JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log(`${exchange} ${code}: barCount=${out.barCount} first=${out.firstBarDate} last=${out.lastBarDate}`);
}