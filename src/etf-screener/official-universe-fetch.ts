import { runWithEastmoneyRequestLimit } from './eastmoney-request-limit';
import { fetchWithTransientRetry } from './eastmoney-request';
import {
  findCrossExchangeDuplicates,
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
  SZSE_ETF_LIST_PAGE,
  SZSE_ETF_QUERY,
  type OfficialEtfListing,
  type OfficialEtfPage,
} from './official-universe';

const SSE_JSONP_CALLBACK = 'jsonpCallback';
const SSE_PAGE_SIZE = 25;
const REQUEST_TIMEOUT_MS = 12_000;
const MAX_PAGES = 200;

export type OfficialUniverseRequest = typeof fetchWithTransientRetry;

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
    return await runWithEastmoneyRequestLimit(controller.signal, () => request(url, {
      method: 'GET',
      cache: 'no-store',
      headers: { Referer: referer },
      signal: controller.signal,
    }, sourceLabel));
  } catch (error) {
    if (signal.aborted) throw new Error(`${sourceLabel} 已取消`);
    if (controller.signal.aborted) throw new Error(`${sourceLabel} 请求超时（${REQUEST_TIMEOUT_MS} ms）`);
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onParentAbort);
  }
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
  const rows: OfficialEtfListing[] = [];
  let previous: OfficialEtfPage<Record<string, unknown>> | undefined;
  for (let pageNo = 1; !previous || pageNo <= previous.pageCount; pageNo += 1) {
    if (signal.aborted) throw new Error('SZSE ETF 列表获取已取消');
    const requestParams: Record<string, string> = {
      ...SZSE_ETF_QUERY,
      PAGENO: String(pageNo),
    };
    const url = new URL(SZSE_ETF_API_URL);
    url.search = new URLSearchParams(requestParams).toString();
    const response = await requestPage(url, SZSE_ETF_LIST_PAGE, signal, request, 'SZSE ETF 列表');
    const page = parseSzseEtfPage(await response.json());
    assertPageSequence(page, pageNo, previous, 'SZSE');
    rows.push(...page.rows.map((row) => normalizeSzseEtfRow(
      row,
      requestedAt,
      page.snapshotDate,
      requestParams,
    )));
    previous = page;
  }
  if (!previous || rows.length !== previous.total) {
    throw new Error(`SZSE ETF 列表不完整：${rows.length}/${previous?.total ?? 0}`);
  }
  if (!isIsoDate(previous.snapshotDate)) {
    throw new Error('SZSE ETF 列表缺少可核验的源端快照日期');
  }
  assertUniqueCodes(rows, 'SZSE');
  return {
    exchange: 'SZSE',
    endpoint: SZSE_ETF_API_URL,
    requestedAt,
    snapshotDate: previous.snapshotDate,
    pageSize: previous.pageSize,
    pageCount: previous.pageCount,
    total: previous.total,
    rows,
  };
}

/**
 * Fetch the audited SSE FUND_LIST and SZSE 1000_lf ETF lists.
 * This is an evidence/reconciliation source, not the production manual-scan pool:
 * listingStatus remains UNKNOWN and must never be inferred from list membership.
 * The default SSE query excludes currency ETFs; SSE subClass=05 is a separate opt-in.
 */
export async function fetchOfficialEtfUniverse(
  signal: AbortSignal,
  request: OfficialUniverseRequest = fetchWithTransientRetry,
  now: () => string = () => new Date().toISOString(),
  options: { includeCurrencyEtfs?: boolean } = {},
): Promise<OfficialEtfUniverseSnapshot> {
  if (signal.aborted) throw new Error('官方 ETF 列表获取已取消');
  const acquisition = new AbortController();
  const onParentAbort = () => acquisition.abort();
  signal.addEventListener('abort', onParentAbort, { once: true });
  if (signal.aborted) acquisition.abort();

  try {
    // P1 reconciliation is an operator-triggered evidence fetch. Keep exchange
    // requests sequential so the official endpoints are not hit concurrently.
    const sse = await fetchSseSnapshot(
      acquisition.signal,
      request,
      now,
      options.includeCurrencyEtfs ? SSE_ETF_QUERY_WITH_CURRENCY : SSE_ETF_QUERY,
    );
    const szse = await fetchSzseSnapshot(acquisition.signal, request, now);
    if (signal.aborted) throw new Error('官方 ETF 列表获取已取消');
    const rows = [...sse.rows, ...szse.rows];
    return {
      schemaVersion: 1,
      fetchedAt: now(),
      sse,
      szse,
      rows,
      crossExchangeDuplicateCodes: findCrossExchangeDuplicates(rows),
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
