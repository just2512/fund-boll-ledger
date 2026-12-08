import type { EtfExchange } from './types';
import { fetchWithTransientRetry } from './eastmoney-request';

const EASTMONEY_SOURCE = 'eastmoney-clist';
const PAGE_SIZE = 100;
const MAX_PAGES = 200;
const PAGE_REQUEST_TIMEOUT_MS = 12_000;

export interface EtfUniverseItem {
  code: string;
  name: string;
  exchange: EtfExchange;
  assetClass: 'unknown';
  marketScope: 'unknown';
  listingDate: 'unknown';
  instrumentStatus: 'unknown';
  classificationSource: typeof EASTMONEY_SOURCE;
}

export interface EtfUniverseSnapshot {
  schemaVersion: 1;
  source: typeof EASTMONEY_SOURCE;
  fetchedAt: string;
  total: number;
  count: number;
  rows: EtfUniverseItem[];
}

export function parseEastmoneyEtfUniversePage(payload: unknown): { total: number; rows: EtfUniverseItem[] } {
  if (!payload || typeof payload !== 'object') throw new Error('东方财富 ETF 列表响应无效');
  const data = (payload as { data?: unknown }).data;
  if (!data || typeof data !== 'object') throw new Error('东方财富 ETF 列表缺少 data');
  const result = data as Record<string, unknown>;
  const total = Number(result.total);
  if (!Number.isSafeInteger(total) || total <= 0) throw new Error('东方财富 ETF 列表总数无效');
  if (!Array.isArray(result.diff)) throw new Error('东方财富 ETF 列表缺少 diff 数组');
  const rows = result.diff.map((entry): EtfUniverseItem => {
    if (!entry || typeof entry !== 'object') throw new Error('东方财富 ETF 列表包含无效记录');
    const row = entry as Record<string, unknown>;
    const code = String(row.f12 ?? '').trim();
    const name = String(row.f14 ?? '').trim();
    const market = String(row.f13 ?? '').trim();
    if (!/^\d{6}$/.test(code)) throw new Error(`东方财富 ETF 列表包含非法代码：${code || '(empty)'}`);
    if (!name) throw new Error(`东方财富 ETF ${code} 缺少名称`);
    if (market !== '0' && market !== '1') throw new Error(`东方财富 ETF ${code} 返回未知市场代码：${market}`);
    return {
      code, name, exchange: market === '1' ? 'SH' : 'SZ',
      assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown',
      instrumentStatus: 'unknown', classificationSource: EASTMONEY_SOURCE,
    };
  });
  return { total, rows };
}

async function requestPage(page: number, signal: AbortSignal): Promise<{ total: number; rows: EtfUniverseItem[] }> {
  const params = new URLSearchParams({
    pn: String(page), pz: String(PAGE_SIZE), po: '1', np: '1',
    ut: 'bd1d9ddb04089700cf9c27f6f7426281', fltt: '2', invt: '2',
    fid: 'f3', fs: 'b:MK0021,b:MK0022', fields: 'f12,f13,f14', _: String(Date.now()),
  });
  if (signal.aborted) throw new Error('ETF 列表刷新已取消');
  const requestController = new AbortController();
  const onParentAbort = () => requestController.abort();
  signal.addEventListener('abort', onParentAbort, { once: true });
  const timeout = setTimeout(() => requestController.abort(), PAGE_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchWithTransientRetry('https://push2.eastmoney.com/api/qt/clist/get?' + params, {
      cache: 'no-store', signal: requestController.signal,
      headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://quote.eastmoney.com/' },
    }, '东方财富 ETF 列表');
    if (!response.ok) throw new Error(`东方财富 ETF 列表 HTTP ${response.status}`);
    let payload: unknown;
    try { payload = await response.json(); } catch { throw new Error('东方财富 ETF 列表返回无效 JSON'); }
    return parseEastmoneyEtfUniversePage(payload);
  } catch (error) {
    if (signal.aborted) throw new Error('ETF 列表刷新已取消');
    if (requestController.signal.aborted) throw new Error('东方财富 ETF 列表请求超时');
    throw error;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', onParentAbort);
  }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Error('ETF 列表刷新已取消')); return; }
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(new Error('ETF 列表刷新已取消'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Manual-refresh-only runtime universe. Source is Eastmoney's public list, not an exchange-official list. */
export async function fetchEastmoneyEtfUniverse(signal: AbortSignal): Promise<EtfUniverseSnapshot> {
  const first = await requestPage(1, signal);
  const expected = first.total;
  const firstExpectedRows = Math.min(PAGE_SIZE, expected);
  if (first.rows.length !== firstExpectedRows) {
    throw new Error(`东方财富 ETF 列表第 1 页行数不完整：${first.rows.length}/${firstExpectedRows}`);
  }
  const rows = [...first.rows];
  for (let page = 2; rows.length < expected && page <= MAX_PAGES; page += 1) {
    await wait(150, signal);
    const next = await requestPage(page, signal);
    if (next.total !== expected) throw new Error(`ETF 列表分页总数变化：${expected} → ${next.total}`);
    const expectedRows = Math.min(PAGE_SIZE, expected - rows.length);
    if (next.rows.length !== expectedRows) {
      throw new Error(`东方财富 ETF 列表第 ${page} 页行数不完整：${next.rows.length}/${expectedRows}`);
    }
    rows.push(...next.rows);
  }
  if (rows.length !== expected) throw new Error(`ETF 列表不完整：${rows.length}/${expected}`);
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.code)) throw new Error(`ETF 列表出现重复代码：${row.code}`);
    seen.add(row.code);
  }
  return {
    schemaVersion: 1, source: EASTMONEY_SOURCE, fetchedAt: new Date().toISOString(),
    total: expected, count: rows.length, rows,
  };
}
