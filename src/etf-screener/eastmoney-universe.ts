import type { EtfExchange } from './types';
import { fetchWithTransientRetry } from './eastmoney-request';
import { runWithEastmoneyRequestLimit } from './eastmoney-request-limit';

const EASTMONEY_SOURCE = 'eastmoney-clist';
const PAGE_SIZE = 100;
const MAX_PAGES = 200;
const PAGE_REQUEST_TIMEOUT_MS = 12_000;
const PRIMARY_EASTMONEY_HOST = 'push2.eastmoney.com';
const DELAY_EASTMONEY_HOST = 'push2delay.eastmoney.com';

export interface EastmoneyEtfUniverseOptions {
  /** Enable the Eastmoney ETF clist delay mirror for source reconciliation only. */
  allowDelayMirrorFallback?: boolean;
}

class EastmoneyHostUnavailableError extends Error {
  constructor(host: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    const prefix = detail.startsWith('请求超时')
      ? '东方财富 ETF 列表请求超时'
      : detail;
    super(`${prefix}（主机 ${host}）`);
    this.name = 'EastmoneyHostUnavailableError';
  }
}

function isHostFailoverEligible(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /fetch failed|socketerror|other side closed|econnreset|etimedout|eai_again|enotfound|network error|connection reset|connection refused|error sending request for url|HTTP (408|425|429|500|502|503|504)/i.test(message);
}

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
  requestedAt: string;
  fetchedAt: string;
  snapshotDate: null;
  total: number;
  count: number;
  pageSize: number;
  pageCount: number;
  endpoint: string;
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

async function requestPage(page: number, signal: AbortSignal, host: string): Promise<{ total: number; rows: EtfUniverseItem[] }> {
  const params = new URLSearchParams({
    pn: String(page), pz: String(PAGE_SIZE), po: '1', np: '1',
    ut: 'bd1d9ddb04089700cf9c27f6f7426281', fltt: '2', invt: '2',
    fid: 'f3', fs: 'b:MK0021,b:MK0022', fields: 'f12,f13,f14', _: String(Date.now()),
  });

  try {
    return await runWithEastmoneyRequestLimit(signal, async () => {
      if (signal.aborted) throw new Error('ETF 列表刷新已取消');
      const requestController = new AbortController();
      const onParentAbort = () => requestController.abort();
      signal.addEventListener('abort', onParentAbort, { once: true });
      const timeout = setTimeout(() => requestController.abort(), PAGE_REQUEST_TIMEOUT_MS);
      try {
        const endpoint = `https://${host}/api/qt/clist/get`;
        let response: Response;
        try {
          response = await fetchWithTransientRetry(endpoint + '?' + params, {
            cache: 'no-store', signal: requestController.signal,
            headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://quote.eastmoney.com/' },
          }, '东方财富 ETF 列表');
        } catch (error) {
          if (signal.aborted) throw new Error('ETF 列表刷新已取消');
          if (requestController.signal.aborted) {
            throw new EastmoneyHostUnavailableError(host, new Error(`请求超时（${PAGE_REQUEST_TIMEOUT_MS} ms）`));
          }
          if (isHostFailoverEligible(error)) throw new EastmoneyHostUnavailableError(host, error);
          throw error;
        }
        if (!response.ok) throw new Error(`东方财富 ETF 列表 HTTP ${response.status}`);
        let payload: unknown;
        try { payload = await response.json(); } catch { throw new Error('东方财富 ETF 列表返回无效 JSON'); }
        return parseEastmoneyEtfUniversePage(payload);
      } catch (error) {
        if (signal.aborted) throw new Error('ETF 列表刷新已取消');
        throw error;
      } finally {
        clearTimeout(timeout);
        signal.removeEventListener('abort', onParentAbort);
      }
    });
  } catch (error) {
    if (signal.aborted) throw new Error('ETF 列表刷新已取消');
    throw error;
  }
}
async function fetchSnapshotFromHost(signal: AbortSignal, host: string): Promise<EtfUniverseSnapshot> {
  const requestedAt = new Date().toISOString();
  const first = await requestPage(1, signal, host);
  const expected = first.total;
  const firstExpectedRows = Math.min(PAGE_SIZE, expected);
  if (first.rows.length !== firstExpectedRows) {
    throw new Error(`东方财富 ETF 列表第 1 页行数不完整：${first.rows.length}/${firstExpectedRows}`);
  }
  const rows = [...first.rows];
  let pagesRead = 1;
  for (let page = 2; rows.length < expected && page <= MAX_PAGES; page += 1) {
    const next = await requestPage(page, signal, host);
    if (next.total !== expected) throw new Error(`ETF 列表分页总数变化：${expected} → ${next.total}`);
    const expectedRows = Math.min(PAGE_SIZE, expected - rows.length);
    if (next.rows.length !== expectedRows) {
      throw new Error(`东方财富 ETF 列表第 ${page} 页行数不完整：${next.rows.length}/${expectedRows}`);
    }
    rows.push(...next.rows);
    pagesRead = page;
  }
  if (rows.length !== expected) throw new Error(`ETF 列表不完整：${rows.length}/${expected}`);
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.code)) throw new Error(`ETF 列表出现重复代码：${row.code}`);
    seen.add(row.code);
  }
  return {
    schemaVersion: 1, source: EASTMONEY_SOURCE,
    requestedAt, fetchedAt: new Date().toISOString(), snapshotDate: null,
    total: expected, count: rows.length, pageSize: PAGE_SIZE, pageCount: pagesRead,
    endpoint: `https://${host}/api/qt/clist/get`, rows,
  };
}

/**
 * Eastmoney's ETF universe remains the source. The delay mirror is opt-in for
 * P1 reconciliation only; production scans stay on the primary host by default.
 */
export async function fetchEastmoneyEtfUniverse(
  signal: AbortSignal,
  options: EastmoneyEtfUniverseOptions = {},
): Promise<EtfUniverseSnapshot> {
  if (signal.aborted) throw new Error('ETF 列表刷新已取消');
  const hosts = options.allowDelayMirrorFallback
    ? [PRIMARY_EASTMONEY_HOST, DELAY_EASTMONEY_HOST]
    : [PRIMARY_EASTMONEY_HOST];

  for (let index = 0; index < hosts.length; index += 1) {
    const host = hosts[index];
    try {
      return await fetchSnapshotFromHost(signal, host);
    } catch (error) {
      if (signal.aborted) throw new Error('ETF 列表刷新已取消');
      // Only fail over for transport / transient HTTP failures, never parser or completeness errors.
      if (!(error instanceof EastmoneyHostUnavailableError) || index === hosts.length - 1) throw error;
    }
  }
  throw new Error('东方财富 ETF 列表抓取失败');
}
