/** ETF 扫描器 —— P2/P8 全市场批量 → 静态 confirmed 快照（live 专项，§14.2 / §13 P8）。
 *
 * 普通 `npm test` 跳过；显式运行（冒烟，3 只 / 300 根）：
 *   ETF_LIVE=1 ETF_BATCH_LIMIT=3 ETF_BATCH_MIN_BARS=300 npx vitest run src/etf-screener/scan-batch.live.test.ts
 * 全市场（1430 只 / 月线深度）：
 *   ETF_LIVE=1 ETF_BATCH_LIMIT=1430 ETF_BATCH_MIN_BARS=2100 npx vitest run src/etf-screener/scan-batch.live.test.ts
 *
 * 复用已测 TS（buildEtfScanSnapshot / mapLimit）；仅内联东方财富 HTTP 适配器（与 fetch-universe /
 * fetch-history 一致）。断点续跑：已存在的 dist-etf-screener/history-*.json 不重抓。产物写
 * dist-etf-screener/confirmed-scan.json（静态发布，用户手动刷新）。
 */
import { describe, it, expect } from 'vitest';
import { mkdirSync, writeFileSync, readFileSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { runDualAssetPools } from './pool-orchestrator';
import { buildEtfScanSnapshot, type ScanInputRow } from './scan-engine';
import type { DailyBar } from './history';
import { createHistoryCacheRecord, validateHistoryCacheRecord } from './history-cache-manifest';

const LIMIT = Number(process.env.ETF_BATCH_LIMIT ?? '5');
const MIN_BARS = Number(process.env.ETF_BATCH_MIN_BARS ?? '2100');
const CONCURRENCY = Number(process.env.ETF_BATCH_CONCURRENCY ?? '4');
const OUT_DIR = join(process.cwd(), 'dist-etf-screener');

/** clist 列表源临时不可达时的兜底冒烟清单（push2his 历史源仍可用可测管道）。 */
const SAMPLE: UniverseRow[] = [
  { code: '510300', name: '沪深300ETF', exchange: 'SH' },
  { code: '159915', name: '创业板ETF', exchange: 'SZ' },
  { code: '512880', name: '证券ETF', exchange: 'SH' },
];

const HEADERS = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://quote.eastmoney.com/' };
const UT = 'bd1d9ddb04089700cf9c27f6f7426281';
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason ?? new DOMException('Aborted', 'AbortError')); return; }
  const onAbort = () => { clearTimeout(timer); reject(signal?.reason ?? new DOMException('Aborted', 'AbortError')); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();
});

interface UniverseRow { code: string; name: string; exchange: 'SH' | 'SZ'; }

async function clistPage(pn: number, pz: number, signal?: AbortSignal): Promise<{ total: number; rows: UniverseRow[] }> {
  const url = new URL('https://push2.eastmoney.com/api/qt/clist/get');
  url.search = new URLSearchParams({
    pn: String(pn), pz: String(pz), po: '1', np: '1', ut: UT, fltt: '2', invt: '2',
    fid: 'f3', fs: 'b:MK0021,b:MK0022', fields: 'f12,f13,f14', _: String(Date.now()),
  }).toString();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const res = await fetch(url, { headers: HEADERS, signal });
      if (!res.ok) throw new Error(`clist HTTP ${res.status}`);
      const json = await res.json();
      const data = json?.data;
      if (!data || !Array.isArray(data.diff)) throw new Error('clist 响应缺少 data.diff');
      const rows = data.diff
        .map((r: { f12?: string; f13?: number | string; f14?: string }) => ({
          code: String(r.f12 ?? '').trim(),
          name: String(r.f14 ?? '').trim(),
          exchange: (String(r.f13) === '1' ? 'SH' : 'SZ') as 'SH' | 'SZ',
        }))
        .filter((r: UniverseRow) => /^\d{6}$/.test(r.code));
      return { total: Number(data.total ?? 0), rows };
    } catch (error) {
      if (signal?.aborted || attempt === 3) throw error;
      await sleep(600 * (2 ** attempt), signal);
    }
  }
  return { total: 0, rows: [] };
}

async function fetchUniverseRows(limit: number, signal?: AbortSignal): Promise<UniverseRow[]> {
  const seen = new Set<string>();
  const out: UniverseRow[] = [];
  let pn = 1;
  while (out.length < limit && pn <= 200) {
    const page = await clistPage(pn, 100, signal);
    if (page.rows.length === 0) break;
    for (const r of page.rows) {
      if (!seen.has(r.code)) { seen.add(r.code); out.push(r); }
      if (out.length >= limit) break;
    }
    await sleep(150, signal);
    pn += 1;
  }
  return out;
}

async function klinePage(secid: string, end: string, lmt: number, signal?: AbortSignal): Promise<DailyBar[]> {
  const url = new URL('https://push2his.eastmoney.com/api/qt/stock/kline/get');
  url.search = new URLSearchParams({
    secid, fields1: 'f1,f2,f3,f4,f5,f6', fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61',
    klt: '101', fqt: '0', end, lmt: String(lmt), ut: UT, _: String(Date.now()),
  }).toString();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const res = await fetch(url, { headers: HEADERS, signal });
      if (!res.ok) throw new Error(`kline HTTP ${res.status}`);
      const json = await res.json();
      const klines = json?.data?.klines;
      if (!Array.isArray(klines)) throw new Error('无 klines');
      return klines.map((line: string) => { const [date, , close] = line.split(','); return { date, close: Number(close) }; });
    } catch (error) {
      if (signal?.aborted || attempt === 3) throw error;
      await sleep(800 * (2 ** attempt), signal);
    }
  }
  return [];
}

async function fetchDaily(code: string, exchange: 'SH' | 'SZ', minBars: number, signal?: AbortSignal): Promise<DailyBar[]> {
  const secid = `${exchange === 'SH' ? '1' : '0'}.${code}`;
  const pages: DailyBar[][] = [];
  let end = '20500101';
  let total = 0;
  while (total < minBars && pages.length < 20) {
    const bars = await klinePage(secid, end, 1000, signal);
    if (bars.length === 0) break;
    pages.push(bars);
    total += bars.length;
    let earliest = bars[0].date;
    for (const b of bars) if (b.date < earliest) earliest = b.date;
    const d = new Date(`${earliest}T00:00:00.000Z`); d.setUTCDate(d.getUTCDate() - 1);
    end = d.toISOString().slice(0, 10).replace(/-/g, '');
    await sleep(200, signal);
  }
  const map = new Map<string, number>();
  for (const page of pages) for (const b of page) map.set(b.date, b.close);
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, close]) => ({ date, close }));
}

// 资产类型进入文件名；缓存记录内部还会校验交易所、Provider、复权、周期和版本。
const historyFile = (u: UniverseRow) => join(OUT_DIR, `history-etf-${u.exchange}-${u.code}.json`);
const legacyHistoryFile = (u: UniverseRow) => join(OUT_DIR, `history-${u.exchange}-${u.code}.json`);

describe.skipIf(!process.env.ETF_LIVE)('P2/P8 全市场批量 → 静态 confirmed 快照', () => {
  it(`批量 ${LIMIT} 只 → 聚合 → 快照 → 写 confirmed-scan.json`, async () => {
    mkdirSync(OUT_DIR, { recursive: true });
    const poolResults = await runDualAssetPools({
      selectedAssets: ['etf'],
      maxConcurrent: CONCURRENCY,
      loadPool: async (_assetType, signal) => (
        process.env.ETF_BATCH_SAMPLE ? SAMPLE.slice(0, LIMIT) : fetchUniverseRows(LIMIT, signal)
      ),
      scanOne: async (_assetType, u, _index, signal) => {
        const file = historyFile(u);
        const legacyFile = legacyHistoryFile(u);
        try {
          const identity = {
            assetType: 'etf' as const,
            code: u.code,
            exchange: u.exchange,
            provider: 'eastmoney',
            adjustment: 'none' as const,
            timeframe: '1d' as const,
            schemaVersion: 1,
            parserVersion: 'kline-v1',
          };
          let daily: DailyBar[] | undefined;
          // 兼容定位旧文件，但旧结构缺少完整身份契约时会被 validator 拒绝，不会被误用。
          const cachedFile = existsSync(file) ? file : (existsSync(legacyFile) ? legacyFile : undefined);
          if (cachedFile) {
            try {
              const cached: unknown = JSON.parse(readFileSync(cachedFile, 'utf8'));
              const validation = validateHistoryCacheRecord(cached, identity);
              if (validation.valid) {
                daily = validation.record.bars;
              } else {
                console.log(`  CACHE MISS ${u.code}: ${validation.reason}`);
              }
            } catch {
              console.log(`  CACHE MISS ${u.code}: malformed_json`);
            }
          }
          if (daily === undefined) {
            daily = await fetchDaily(u.code, u.exchange, MIN_BARS, signal);
            if (daily.length > 0) {
              const cacheRecord = createHistoryCacheRecord({
                identity,
                fetchedAt: new Date().toISOString(),
                bars: daily,
              });
              const temporaryFile = `${file}.tmp`;
              writeFileSync(temporaryFile, JSON.stringify(cacheRecord, null, 2) + '\n', 'utf8');
              renameSync(temporaryFile, file); // 同目录 rename，避免中断时暴露半写入缓存
            }
          }
          return { u, daily, error: undefined as string | undefined };
        } catch (error) {
          if (signal?.aborted) throw error;
          return { u, daily: [] as DailyBar[], error: String(error) };
        }
      },
      onProgress: (progress) => {
        if (progress.completed === progress.total || progress.completed % 50 === 0) {
          console.log(`  ${progress.assetType} progress ${progress.completed}/${progress.total} ok=${progress.succeeded} failed=${progress.failed} cancelled=${progress.cancelled}`);
        }
      },
    });
    const universeCount = poolResults.etf?.total ?? 0;
    const results = poolResults.etf?.results ?? [];
    expect(universeCount).toBeGreaterThan(0);

    const rows: ScanInputRow[] = [];
    const tooShort: string[] = [];
    for (const r of results) {
      if (!r.ok) { console.log(`  UNEXPECTED ${String(r.error)}`); continue; }
      const { u, daily, error } = r.value;
      if (error) { console.log(`  FAIL ${u.code}: ${error}`); continue; }
      if (daily.length < 35) { tooShort.push(`${u.code}:${daily.length}根`); continue; }
      rows.push({
        code: u.code, name: u.name, exchange: u.exchange,
        assetClass: 'unknown', marketScope: 'unknown', instrumentStatus: 'unknown',
        daily, historySource: '东方财富',
      });
    }

    const snapshot = buildEtfScanSnapshot({ mode: 'confirmed', asOf: new Date().toISOString().slice(0, 10), rows });
    const outFile = join(OUT_DIR, 'confirmed-scan.json');
    writeFileSync(outFile, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');

    console.log(`batch: universe=${universeCount} ok=${rows.length} tooShort=${tooShort.length} → ${outFile}`);
    for (const t of tooShort) console.log(`  SHORT ${t}`);
    expect(rows.length).toBeGreaterThan(0);
    expect(snapshot.rows).toHaveLength(rows.length);
    expect(existsSync(outFile)).toBe(true);
  }, 60 * 60 * 1000);
});
