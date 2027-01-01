import { runWithEastmoneyRequestLimit } from './eastmoney-request-limit';
import { fetchWithTransientRetry } from './eastmoney-request';
import {
  findCrossExchangeDuplicates,
  extractSzseEtfCode,
  normalizeSseEtfRow,
  normalizeSzseEtfRow,
  parseSseEtfPage,
  parseSzseEtfPage,
  SSE_ETF_API_URL,
  SSE_ETF_LIST_PAGE,
  SSE_ETF_QUERY,
  SSE_ETF_QUERY_WITH_CURRENCY,
  SSE_ETF_SUBCLASS_CODES,
  SZSE_ETF_API_URL,
  SZSE_ETF_INDEX_SUPPLEMENT_QUERY,
  SZSE_ETF_LIST_PAGE,
  SZSE_ETF_QUERY,
  type OfficialEtfListing,
  type OfficialEtfPage,
} from './official-universe';
import {
  mergeSzseIndexSupplement,
  parseSzseIndexLink,
  validateSzseIndexSupplementCache,
  type SzseIndexSupplementCache,
  type SzseIndexSupplementCacheAdapter,
  type SzseIndexSupplementEntry,
} from './szse-index-supplement';

const SSE_JSONP_CALLBACK = 'jsonpCallback';
const SSE_PAGE_SIZE = 25;
const REQUEST_TIMEOUT_MS = 12_000;
const MAX_PAGES = 200;
const SZSE_PAGE_FETCH_CONCURRENCY = 4;

export type OfficialUniverseRequest = typeof fetchWithTransientRetry;

export interface OfficialEtfUniverseOptions {
  includeCurrencyEtfs?: boolean;
  /**
   * 启用 SZSE 指数代码补充（fund_etf 报表）。未传时不抓取补充源，
   * 保持原有调用方的请求数与行为不变。
   */
  szseIndexSupplementCache?: SzseIndexSupplementCacheAdapter;
}

export interface SzseIndexSupplementStats {
  cacheHit: boolean;
  /** 本次实际发出的 fund_etf 分页请求数；缓存命中时为 0。 */
  requestCount: number;
  mapped: number;
  missing: number;
  saved: boolean;
  failed?: boolean;
}

export interface OfficialEtfSourceSnapshot {
  exchange: 'SSE' | 'SZSE';
  endpoint: string;
  requestedAt: string;
  snapshotDate: string | null;
  pageSize: number;
  pageCount: number;
  total: number;
  rows: OfficialEtfListing[];
}

export interface OfficialEtfUniverseSnapshot {
  schemaVersion: 1;
  fetchedAt: string;
  sse: OfficialEtfSourceSnapshot;
  szse: OfficialEtfSourceSnapshot;
  rows: OfficialEtfListing[];
  crossExchangeDuplicateCodes: string[];
  /** 仅当本次启用 SZSE 指数代码补充时存在。 */
  szseIndexSupplement?: SzseIndexSupplementStats;
}

function assertPageSequence(
  page: OfficialEtfPage<Record<string, unknown>>,
  requestedPage: number,
  previous: OfficialEtfPage<Record<string, unknown>> | undefined,
  exchange: 'SSE' | 'SZSE',
): void {
  if (page.pageNo !== requestedPage) {
    throw new Error(`${exchange} returned page ${page.pageNo} for requested page ${requestedPage}`);
  }
  if (page.pageCount > MAX_PAGES) throw new Error(`${exchange} pageCount exceeds safety limit`);
  if (previous && (
    page.pageCount !== previous.pageCount ||
    page.pageSize !== previous.pageSize ||
    page.total !== previous.total ||
    page.snapshotDate !== previous.snapshotDate
  )) {
    throw new Error(`${exchange} pagination metadata changed during retrieval`);
  }
}

async function requestPage(
  url: URL,
  referer: string,
  signal: AbortSignal,
  request: OfficialUniverseRequest,
  sourceLabel: string,
): Promise<Response> {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  signal.addEventListener('abort', onParentAbort, { once: true });
  if (signal.aborted) controller.abort();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    // Use the same composed signal for queue admission and the HTTP request.
    // A timeout must also remove a request that is still waiting for a shared permit.
    const response = await runWithEastmoneyRequestLimit(controller.signal, () => request(url, {
      method: 'GET',
      cache: 'no-store',
      headers: { Referer: referer },
      signal: controller.signal,
    }, sourceLabel));
    if (!response.ok) {
      try { await response.body?.cancel(); } catch { /* Preserve the HTTP status error. */ }
      throw new Error(`${sourceLabel} HTTP ${response.status}`);
    }
    return response;
  } catch (error) {
    if (signal.aborted) throw new Error(`${sourceLabel} 已取消`);
    if (controller.signal.aborted) throw new Error(`${sourceLabel} 请求超时（${REQUEST_TIMEOUT_MS} ms）`);
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Fetch pages 2..pageCount after page 1 establishes the immutable page contract.
 * The shared request limiter still caps provider concurrency at 4 and start
 * cadence at 150 ms; a bounded worker pool avoids queuing more requests than the
 * 12 s per-request timeout can admit while preserving page-order assembly.
 */
async function fetchRemainingSzsePages<T>(
  firstPage: OfficialEtfPage<T>,
  signal: AbortSignal,
  fetchPage: (pageNo: number, pageSignal: AbortSignal) => Promise<OfficialEtfPage<T>>,
): Promise<Array<OfficialEtfPage<T>>> {
  const pages = new Array<OfficialEtfPage<T>>(firstPage.pageCount);
  pages[0] = firstPage;
  if (firstPage.pageCount === 1) return pages;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  if (signal.aborted) controller.abort();
  let nextPageNo = 2;
  let failure: unknown;
  const worker = async () => {
    while (failure === undefined) {
      if (controller.signal.aborted) {
        failure = new Error('SZSE 分页获取已取消');
        return;
      }
      const pageNo = nextPageNo;
      if (pageNo > firstPage.pageCount) return;
      nextPageNo += 1;
      try {
        const page = await fetchPage(pageNo, controller.signal);
        pages[pageNo - 1] = page;
      } catch (error) {
        if (failure === undefined) failure = error;
        controller.abort();
        return;
      }
    }
  };
  try {
    const workerCount = Math.min(SZSE_PAGE_FETCH_CONCURRENCY, firstPage.pageCount - 1);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  if (failure !== undefined) throw failure;
  return pages;
}

function assertUniqueCodes(rows: readonly OfficialEtfListing[], exchange: 'SSE' | 'SZSE'): void {
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.exchange !== exchange) throw new Error(`${exchange} returned a row for another exchange`);
    if (seen.has(row.code)) throw new Error(`${exchange} duplicate ETF code: ${row.code}`);
    seen.add(row.code);
  }
}

function isIsoDate(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

async function fetchSseSnapshot(
  signal: AbortSignal,
  request: OfficialUniverseRequest,
  now: () => string,
  query: Readonly<Record<string, string>>,
): Promise<OfficialEtfSourceSnapshot> {
  const requestedAt = now();
  const rows: OfficialEtfListing[] = [];
  let previous: OfficialEtfPage<Record<string, unknown>> | undefined;
  for (let pageNo = 1; !previous || pageNo <= previous.pageCount; pageNo += 1) {
    if (signal.aborted) throw new Error('SSE ETF 列表获取已取消');
    const requestParams: Record<string, string> = {
      ...query,
      jsonCallBack: SSE_JSONP_CALLBACK,
      'pageHelp.pageSize': String(SSE_PAGE_SIZE),
      'pageHelp.pageNo': String(pageNo),
    };
    const url = new URL(SSE_ETF_API_URL);
    url.search = new URLSearchParams(requestParams).toString();
    const response = await requestPage(url, SSE_ETF_LIST_PAGE, signal, request, 'SSE ETF 列表');
    const page = parseSseEtfPage(await response.text(), SSE_JSONP_CALLBACK);
    assertPageSequence(page, pageNo, previous, 'SSE');
    rows.push(...page.rows.map((row) => normalizeSseEtfRow(row, requestedAt, requestParams)));
    previous = page;
  }
  if (!previous || rows.length !== previous.total) {
    throw new Error(`SSE ETF 列表不完整：${rows.length}/${previous?.total ?? 0}`);
  }
  assertUniqueCodes(rows, 'SSE');
  return {
    exchange: 'SSE',
    endpoint: SSE_ETF_API_URL,
    requestedAt,
    snapshotDate: null,
    pageSize: previous.pageSize,
    pageCount: previous.pageCount,
    total: previous.total,
    rows,
  };
}

async function fetchSzseSnapshot(
  signal: AbortSignal,
  request: OfficialUniverseRequest,
  now: () => string,
): Promise<OfficialEtfSourceSnapshot> {
  const requestedAt = now();
  const fetchPage = async (
    pageNo: number,
    pageSignal: AbortSignal,
  ): Promise<OfficialEtfPage<Record<string, unknown>>> => {
    if (pageSignal.aborted) throw new Error('SZSE ETF 列表获取已取消');
    const requestParams: Record<string, string> = {
      ...SZSE_ETF_QUERY,
      PAGENO: String(pageNo),
    };
    const url = new URL(SZSE_ETF_API_URL);
    url.search = new URLSearchParams(requestParams).toString();
    const response = await requestPage(url, SZSE_ETF_LIST_PAGE, pageSignal, request, 'SZSE ETF 列表');
    return parseSzseEtfPage(await response.json());
  };
  const first = await fetchPage(1, signal);
  assertPageSequence(first, 1, undefined, 'SZSE');
  const pages = first.pageCount === 1
    ? [first]
    : await fetchRemainingSzsePages(first, signal, async (pageNo, pageSignal) => {
        const page = await fetchPage(pageNo, pageSignal);
        assertPageSequence(page, pageNo, first, 'SZSE');
        return page;
      });
  const rows: OfficialEtfListing[] = [];
  for (const page of pages) {
    const requestParams: Record<string, string> = {
      ...SZSE_ETF_QUERY,
      PAGENO: String(page.pageNo),
    };
    rows.push(...page.rows.map((row) => normalizeSzseEtfRow(
      row,
      requestedAt,
      page.snapshotDate,
      requestParams,
    )));
  }
  if (rows.length !== first.total) {
    throw new Error(`SZSE ETF 列表不完整：${rows.length}/${first.total}`);
  }
  if (!isIsoDate(first.snapshotDate)) {
    throw new Error('SZSE ETF 列表缺少可核验的源端快照日期');
  }
  assertUniqueCodes(rows, 'SZSE');
  return {
    exchange: 'SZSE',
    endpoint: SZSE_ETF_API_URL,
    requestedAt,
    snapshotDate: first.snapshotDate,
    pageSize: first.pageSize,
    pageCount: first.pageCount,
    total: first.total,
    rows,
  };
}

/**
 * Fetch the SZSE fund_etf report (page size is fixed at 10 by the report) and
 * extract nhzs only. Validation is strict: every page must agree on pagination
 * metadata and snapshot date, the code set must be unique and complete, and the
 * report snapshot date must be a real calendar date.
 */
async function fetchSzseIndexSupplement(
  signal: AbortSignal,
  request: OfficialUniverseRequest,
  now: () => string,
): Promise<{ cache: SzseIndexSupplementCache; requestCount: number }> {
  const fetchedAt = now();
  const fetchPage = async (
    pageNo: number,
    pageSignal: AbortSignal,
  ): Promise<OfficialEtfPage<Record<string, unknown>>> => {
    if (pageSignal.aborted) throw new Error('SZSE 指数补充获取已取消');
    const requestParams: Record<string, string> = {
      ...SZSE_ETF_INDEX_SUPPLEMENT_QUERY,
      PAGENO: String(pageNo),
    };
    const url = new URL(SZSE_ETF_API_URL);
    url.search = new URLSearchParams(requestParams).toString();
    const response = await requestPage(url, SZSE_ETF_LIST_PAGE, pageSignal, request, 'SZSE 指数补充');
    return parseSzseEtfPage(await response.json());
  };
  const first = await fetchPage(1, signal);
  assertPageSequence(first, 1, undefined, 'SZSE');
  const pages = first.pageCount === 1
    ? [first]
    : await fetchRemainingSzsePages(first, signal, async (pageNo, pageSignal) => {
        const page = await fetchPage(pageNo, pageSignal);
        assertPageSequence(page, pageNo, first, 'SZSE');
        return page;
      });
  const entries: SzseIndexSupplementEntry[] = [];
  const seenCodes = new Set<string>();
  for (const page of pages) {
    for (const row of page.rows) {
      const code = extractSzseEtfCode(row);
      if (seenCodes.has(code)) throw new Error(`SZSE 指数补充存在重复 ETF 代码：${code}`);
      seenCodes.add(code);
      const rawIndex = typeof row.nhzs === 'string' ? row.nhzs : '';
      const parsed = parseSzseIndexLink(rawIndex);
      if (!parsed) continue;
      entries.push(parsed.indexName
        ? { code, indexCode: parsed.indexCode, indexName: parsed.indexName }
        : { code, indexCode: parsed.indexCode });
    }
  }
  if (seenCodes.size !== first.total) {
    throw new Error(`SZSE 指数补充不完整：${seenCodes.size}/${first.total}`);
  }
  if (!isIsoDate(first.snapshotDate)) {
    throw new Error('SZSE 指数补充缺少可核验的源端快照日期');
  }
  return {
    cache: {
      schemaVersion: 1,
      sourceSnapshotDate: first.snapshotDate,
      fetchedAt,
      entries,
    },
    requestCount: pages.length,
  };
}

/**
 * Apply the SZSE index-code supplement on top of the primary 1000_lf snapshot.
 * The cache is usable only when its source snapshot date equals the primary
 * snapshot date. Any failure keeps the primary rows untouched.
 */
async function applySzseIndexSupplement(
  szse: OfficialEtfSourceSnapshot,
  adapter: SzseIndexSupplementCacheAdapter,
  request: OfficialUniverseRequest,
  signal: AbortSignal,
  now: () => string,
): Promise<{ rows: OfficialEtfListing[]; stats: SzseIndexSupplementStats }> {
  const stats: SzseIndexSupplementStats = {
    cacheHit: false, requestCount: 0, mapped: 0, missing: 0, saved: false,
  };
  let supplement: SzseIndexSupplementCache | null = null;
  try {
    const cachedRaw = await adapter.load().catch(() => undefined);
    supplement = validateSzseIndexSupplementCache(cachedRaw, szse.snapshotDate);
    if (supplement) {
      stats.cacheHit = true;
    } else {
      const fetched = await fetchSzseIndexSupplement(signal, request, now);
      stats.requestCount = fetched.requestCount;
      // A supplement carrying a different source date must not be used or cached.
      if (fetched.cache.sourceSnapshotDate !== szse.snapshotDate) {
        return { rows: szse.rows, stats };
      }
      supplement = fetched.cache;
      await adapter.save(supplement).then(() => { stats.saved = true; }).catch(() => undefined);
    }
  } catch (error) {
    if (signal.aborted) throw new Error('官方 ETF 列表获取已取消');
    stats.failed = true;
    return { rows: szse.rows, stats };
  }
  const merged = mergeSzseIndexSupplement(szse.rows, supplement.entries);
  stats.mapped = merged.mapped;
  stats.missing = merged.missing;
  return { rows: merged.rows, stats };
}

/**
 * Fetch the audited SSE FUND_LIST and SZSE 1000_lf ETF lists. The manual scan
 * pool consumes this fetcher through official-scan-universe; the optional
 * SZSE fund_etf pass supplies index codes without replacing primary fields.
 * listingStatus remains UNKNOWN and must never be inferred from list membership.
 * The default SSE query excludes currency ETFs; SSE subClass=05 is a separate opt-in.
 */
export async function fetchOfficialEtfUniverse(
  signal: AbortSignal,
  request: OfficialUniverseRequest = fetchWithTransientRetry,
  now: () => string = () => new Date().toISOString(),
  options: OfficialEtfUniverseOptions = {},
): Promise<OfficialEtfUniverseSnapshot> {
  if (signal.aborted) throw new Error('官方 ETF 列表获取已取消');
  const acquisition = new AbortController();
  const onParentAbort = () => acquisition.abort();
  signal.addEventListener('abort', onParentAbort, { once: true });
  if (signal.aborted) acquisition.abort();

  try {
    // Keep SSE then SZSE source acquisition sequential. SZSE page requests after
    // page 1 may run concurrently inside the shared 4-request/150ms limiter and
    // each page is still validated against page 1's immutable metadata.
    const sse = await fetchSseSnapshot(
      acquisition.signal,
      request,
      now,
      options.includeCurrencyEtfs ? SSE_ETF_QUERY_WITH_CURRENCY : SSE_ETF_QUERY,
    );
    const szse = await fetchSzseSnapshot(acquisition.signal, request, now);
    let szseRows = szse.rows;
    let szseIndexSupplement: SzseIndexSupplementStats | undefined;
    if (options.szseIndexSupplementCache) {
      const applied = await applySzseIndexSupplement(
        szse, options.szseIndexSupplementCache, request, acquisition.signal, now,
      );
      szseRows = applied.rows;
      szseIndexSupplement = applied.stats;
    }
    if (signal.aborted) throw new Error('官方 ETF 列表获取已取消');
    const rows = [...sse.rows, ...szseRows];
    return {
      schemaVersion: 1,
      fetchedAt: now(),
      sse,
      szse: { ...szse, rows: szseRows },
      rows,
      crossExchangeDuplicateCodes: findCrossExchangeDuplicates(rows),
      ...(szseIndexSupplement ? { szseIndexSupplement } : {}),
    };
  } catch (error) {
    // Both exchanges are required for a complete snapshot. Abort the acquisition
    // on failure so any active page request is stopped before returning.
    acquisition.abort();
    if (signal.aborted) throw new Error('官方 ETF 列表获取已取消');
    throw error;
  } finally {
    signal.removeEventListener('abort', onParentAbort);
  }
}

/** Audited default SSE classes; 05 remains an explicit opt-in query. */
export const OFFICIAL_SSE_DEFAULT_SUBCLASS_CODES = SSE_ETF_SUBCLASS_CODES;
