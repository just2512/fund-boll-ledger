#!/usr/bin/env node
/** 拉取东方财富场内 ETF 列表（b:MK0021 + b:MK0022），输出 universe JSON。
 *
 * 实测（2026-12-06）：clist `b:MK0021,b:MK0022` 返回约 1430 只场内 ETF。
 * 字段：f12=代码、f14=名称、f13=市场（1=沪市/0=深市）。
 * 产出为公开市场数据，不含用户账本；不得提交到源码分支（见手册 §8.2）。
 *
 * 用法：node scripts/etf-screener/fetch-universe.mjs [输出目录]
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const HEADERS = {
  'User-Agent': 'Mozilla/5.0',
  Referer: 'https://quote.eastmoney.com/',
};
const UT = 'bd1d9ddb04089700cf9c27f6f7426281';
const PARSER_VERSION = 'clist-v2';

function exchangeOf(market) {
  // Eastmoney secid market：1 = 沪，0 = 深（与 src/market-data.ts eastmoneyMarket 一致）
  const value = String(market);
  if (value === '1') return 'SH';
  if (value === '0') return 'SZ';
  throw new Error(`clist 返回未知市场代码：${value}`);
}

async function fetchOnePage(pn, pz) {
  const url = new URL('https://push2.eastmoney.com/api/qt/clist/get');
  url.search = new URLSearchParams({
    pn: String(pn), pz: String(pz), po: '1', np: '1', ut: UT, fltt: '2', invt: '2',
    fid: 'f3', fs: 'b:MK0021,b:MK0022', fields: 'f12,f13,f14',
    _: String(Date.now()),
  }).toString();
  let lastError;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const res = await fetch(url, { headers: HEADERS });
      if (!res.ok) throw new Error(`clist HTTP ${res.status}`);
      const json = await res.json();
      const data = json?.data;
      if (!data || !Array.isArray(data.diff)) throw new Error('clist 响应缺少 data.diff');
      return { total: Number(data.total ?? 0), rows: data.diff };
    } catch (error) {
      lastError = error;
      if (attempt < 3) await sleep(600 * (2 ** attempt)); // 指数退避，规避远端关闭连接/429
    }
  }
  throw lastError;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function fetchUniverse({ pz = 100 } = {}) {
  if (!Number.isInteger(pz) || pz < 1 || pz > 100) {
    throw new Error('pz 必须为 1～100 的整数');
  }

  const first = await fetchOnePage(1, pz);
  const total = first.total;
  if (!Number.isSafeInteger(total) || total <= 0) {
    throw new Error(`clist 返回无效 ETF 总数：${String(total)}`);
  }
  if (first.rows.length === 0) {
    throw new Error('clist 第 1 页为空');
  }
  if (first.rows.length > pz) {
    throw new Error(`clist 第 1 页超过请求页容量：${first.rows.length} > ${pz}`);
  }

  const rows = [...first.rows];
  let pn = 2;
  // 分页过程中 total 必须稳定；空页、超页数或总数变化都不能静默发布不完整池。
  while (rows.length < total && pn <= 200) {
    await sleep(150); // 温和限流，避免「远端关闭连接」
    const page = await fetchOnePage(pn, pz);
    if (page.total !== total) {
      throw new Error(`clist 分页期间总数变化：page 1=${total}, page ${pn}=${page.total}`);
    }
    if (page.rows.length === 0) {
      throw new Error(`clist 提前返回空页：page ${pn}, received=${rows.length}, expected=${total}`);
    }
    if (page.rows.length > pz) {
      throw new Error(`clist 第 ${pn} 页超过请求页容量：${page.rows.length} > ${pz}`);
    }
    rows.push(...page.rows);
    pn += 1;
  }

  if (rows.length !== total) {
    throw new Error(`clist ETF 列表不完整：received=${rows.length}, expected=${total}`);
  }

  const seen = new Set();
  const universe = [];
  for (const r of rows) {
    const code = String(r.f12 ?? '').trim();
    const name = String(r.f14 ?? '').trim();
    if (!/^\d{6}$/.test(code)) {
      throw new Error(`clist 返回非法 ETF 代码：${code || '(empty)'}`);
    }
    if (seen.has(code)) {
      throw new Error(`clist 分页出现重复 ETF 代码：${code}`);
    }
    if (!name) throw new Error(`clist ETF ${code} 缺少名称`);
    seen.add(code);
    universe.push({
      code,
      name,
      exchange: exchangeOf(r.f13),
      // 资产类别 / 市场范围 / 上市日期 / 交易状态：官方来源未提供，先标 unknown（手册 §4.2）
      assetClass: 'unknown',
      marketScope: 'unknown',
      listingDate: 'unknown',
      instrumentStatus: 'unknown',
      classificationSource: 'eastmoney-clist',
      sourceUpdatedAt: new Date().toISOString(),
    });
  }

  if (universe.length !== total) {
    throw new Error(`clist ETF 唯一代码数与总数不一致：parsed=${universe.length}, expected=${total}`);
  }

  const snapshot = {
    schemaVersion: 1,
    source: 'eastmoney-clist',
    parserVersion: PARSER_VERSION,
    fetchedAt: new Date().toISOString(),
    total,
    count: universe.length,
    rows: universe,
  };
  return snapshot;
}
const isMain = process.argv[1] && process.argv[1].replaceAll('\\', '/').endsWith('scripts/etf-screener/fetch-universe.mjs');
if (isMain) {
  const outDir = process.argv[2] ?? join(process.cwd(), 'dist-etf-screener');
  const snapshot = await fetchUniverse();
  mkdirSync(outDir, { recursive: true });
  const outFile = join(outDir, 'universe.json');
  writeFileSync(outFile, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
  console.log(`universe: total=${snapshot.total} parsed=${snapshot.count}`);
  console.log(`wrote ${outFile}`);
  console.log('sample:', snapshot.rows.slice(0, 3).map((r) => `${r.code}:${r.name}:${r.exchange}`).join(', '));
}