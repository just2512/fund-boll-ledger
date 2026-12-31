import { fetchWithTransientRetry } from '../etf-screener/eastmoney-request';
import { runWithEastmoneyRequestLimit } from '../etf-screener/eastmoney-request-limit';
import {
  classifySseStockType,
  normalizeSseStockRow,
  normalizeSzseStockRow,
  parseSseStockPage,
  parseSzseStockPage,
  SSE_STOCK_API_URL,
  SSE_STOCK_PAGE_SIZE,
  SSE_STOCK_QUERY,
  SSE_STOCK_REFERER,
  STOCK_EXCHANGE_COVERAGE,
  STOCK_TECHNICAL_SCREENING_GATE,
  StockUniverseError,
  SZSE_STOCK_API_URL,
  SZSE_STOCK_QUERY,
  SZSE_STOCK_REFERER,
  type OfficialStockListing,
  type OfficialStockPage,
  type OfficialStockSourceSnapshot,
  type OfficialStockUniverseSnapshot,
  type StockExchange,
} from './official-stock-universe';

const REQUEST_TIMEOUT_MS = 20_000;
const MAX_PAGES = 500;
const SZSE_PAGE_FETCH_CONCURRENCY = 4;

export type OfficialStockUniverseRequest = typeof fetchWithTransientRetry;

async function requestPage(
  url: URL,
  referer: string,
  signal: AbortSignal,
  request: OfficialStockUniverseRequest,
  sourceLabel: string,
): Promise<Response> {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  signal.addEventListener('abort', onParentAbort, { once: true });
  if (signal.aborted) controller.abort();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    // Reuse the shared provider scheduler (4 in flight / 150 ms start cadence) so the
    // stock universe never bypasses the existing ETF/quote/history request limiter.
    const response = await runWithEastmoneyRequestLimit(controller.signal, () => request(url, {
      method: 'GET',
      cache: 'no-store',
      headers: { Referer: referer },
      signal: controller.signal,
    }, sourceLabel));
    if (!response.ok) {
      try { await response.body?.cancel(); } catch { /* Preserve the HTTP status error. */ }
      throw new StockUniverseError('HTTP_ERROR', `${sourceLabel} HTTP ${response.status}`, {
        sourceLabel,
        status: response.status,
        url: url.href,
      });
    }
    return response;
  } catch (error) {
    if (error instanceof StockUniverseError) throw error;
    if (signal.aborted) {
      throw new StockUniverseError('ABORTED', `${sourceLabel} 已取消`, { sourceLabel });
    }
    if (controller.signal.aborted) {
      throw new StockUniverseError('TIMEOUT', `${sourceLabel} 请求超时（${REQUEST_TIMEOUT_MS} ms）`, {
        sourceLabel,
        timeoutMs: REQUEST_TIMEOUT_MS,
      });
    }
    const message = error instanceof Error ? error.message : String(error);
    const statusMatch = message.match(/HTTP (\d{3})/);
    if (statusMatch) {
      throw new StockUniverseError('HTTP_ERROR', message, {
        sourceLabel,
        status: Number(statusMatch[1]),
        url: url.href,
      });
    }
    throw new StockUniverseError('REQUEST_FAILED', message, { sourceLabel, url: url.href });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onParentAbort);
  }
}

async function readJson(response: Response, sourceLabel: string): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new StockUniverseError('INVALID_OFFICIAL_PAYLOAD', `${sourceLabel} 响应不是合法 JSON: ${message}`, {
      sourceLabel,
    });
  }
}

function assertPageSequence(
  page: OfficialStockPage,
  requestedPage: number,
  previous: OfficialStockPage | undefined,
  exchange: StockExchange,
): void {
  if (page.pageNo !== requestedPage) {
    throw new StockUniverseError('PAGE_SEQUENCE_MISMATCH', `${exchange} returned page ${page.pageNo} for requested page ${requestedPage}`, {
      exchange, requestedPage, returnedPage: page.pageNo,
    });
  }
  if (page.pageCount > MAX_PAGES) {
    throw new StockUniverseError('INVALID_PAGE_METADATA', `${exchange} pageCount exceeds safety limit`, {
      exchange, pageCount: page.pageCount, maxPages: MAX_PAGES,
    });
  }
  if (previous && (
    page.pageCount !== previous.pageCount
    || page.pageSize !== previous.pageSize
    || page.total !== previous.total
    || page.snapshotDate !== previous.snapshotDate
  )) {
    throw new StockUniverseError('PAGE_SEQUENCE_MISMATCH', `${exchange} pagination metadata changed during retrieval`, {
      exchange,
      requestedPage,
      previous: {
        pageCount: previous.pageCount,
        pageSize: previous.pageSize,
        total: previous.total,
        snapshotDate: previous.snapshotDate,
      },
      current: {
        pageCount: page.pageCount,
        pageSize: page.pageSize,
        total: page.total,
        snapshotDate: page.snapshotDate,
      },
    });
  }
}

function assertUniqueCodes(rows: readonly OfficialStockListing[], exchange: StockExchange): void {
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.exchange !== exchange) {
      throw new StockUniverseError('EXCHANGE_MISMATCH', `${exchange} returned a row for another exchange`, {
        exchange, rowExchange: row.exchange, code: row.code,
      });
    }
    if (seen.has(row.code)) {
      throw new StockUniverseError('DUPLICATE_CODE', `${exchange} 重复股票代码: ${row.code}`, {
        exchange, code: row.code,
      });
    }
    seen.add(row.code);
  }
}

function isIsoDate(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function buildSseRequestParams(pageNo: number): Record<string, string> {
  return {
    ...SSE_STOCK_QUERY,
    'pageHelp.cacheSize': '1',
    'pageHelp.beginPage': String(pageNo),
    'pageHelp.endPage': String(pageNo),
    'pageHelp.pageSize': String(SSE_STOCK_PAGE_SIZE),
    'pageHelp.pageNo': String(pageNo),
  };
}

async function fetchSseStockSnapshot(
  signal: AbortSignal,
  request: OfficialStockUniverseRequest,
  now: () => string,
): Promise<OfficialStockSourceSnapshot> {
  const requestedAt = now();
  const rows: OfficialStockListing[] = [];
  let previous: OfficialStockPage | undefined;
  let excludedNonAShareRowCount = 0;

  for (let pageNo = 1; !previous || pageNo <= previous.pageCount; pageNo += 1) {
    if (signal.aborted) throw new StockUniverseError('ABORTED', 'SSE 股票列表获取已取消');
    const requestParams = buildSseRequestParams(pageNo);
    const url = new URL(SSE_STOCK_API_URL);
    url.search = new URLSearchParams(requestParams).toString();
    const response = await requestPage(url, SSE_STOCK_REFERER, signal, request, 'SSE 股票列表');
    const page = parseSseStockPage(await readJson(response, 'SSE 股票列表'));
    assertPageSequence(page, pageNo, previous, 'SSE');

    for (const raw of page.rows) {
      if (classifySseStockType(raw) === 'b_share') {
        excludedNonAShareRowCount += 1;
        continue;
      }
      rows.push(normalizeSseStockRow(raw, {
        requestedAt,
        requestParams,
        responseSnapshotDate: page.snapshotDate,
      }));
    }
    previous = page;
  }

  if (!previous || rows.length + excludedNonAShareRowCount !== previous.total) {
    throw new StockUniverseError('INCOMPLETE_UNIVERSE', `SSE 股票列表不完整：${rows.length + excludedNonAShareRowCount}/${previous?.total ?? 0}`, {
      exchange: 'SSE',
      normalizedRowCount: rows.length,
      excludedNonAShareRowCount,
      total: previous?.total ?? 0,
    });
  }
  assertUniqueCodes(rows, 'SSE');
  return Object.freeze({
    exchange: 'SSE',
    endpoint: SSE_STOCK_API_URL,
    queryId: SSE_STOCK_QUERY.sqlId,
    requestedAt,
    snapshotDate: previous.snapshotDate,
    pageSize: previous.pageSize,
    pageCount: previous.pageCount,
    total: previous.total,
    fetchedRowCount: rows.length + excludedNonAShareRowCount,
    excludedNonAShareRowCount,
    rows: Object.freeze(rows),
  });
}

/**
 * Fetch pages 2..pageCount after page 1 establishes the immutable page contract.
 * Bounded worker pool keeps queue admission under the shared limiter's 4-in-flight cap.
 */
async function fetchRemainingPages(
  firstPage: OfficialStockPage,
  signal: AbortSignal,
  fetchPage: (pageNo: number, pageSignal: AbortSignal) => Promise<OfficialStockPage>,
  sourceLabel: string,
): Promise<ReadonlyArray<OfficialStockPage>> {
  const pages = new Array<OfficialStockPage>(firstPage.pageCount);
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
        failure = new StockUniverseError('ABORTED', `${sourceLabel}分页获取已取消`);
        return;
      }
      const pageNo = nextPageNo;
      if (pageNo > firstPage.pageCount) return;
      nextPageNo += 1;
      try {
        pages[pageNo - 1] = await fetchPage(pageNo, controller.signal);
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

async function fetchSzseStockSnapshot(
  signal: AbortSignal,
  request: OfficialStockUniverseRequest,
  now: () => string,
): Promise<OfficialStockSourceSnapshot> {
  const requestedAt = now();
  const fetchPage = async (
    pageNo: number,
    pageSignal: AbortSignal,
  ): Promise<OfficialStockPage> => {
    if (pageSignal.aborted) throw new StockUniverseError('ABORTED', 'SZSE 股票列表获取已取消');
    const requestParams: Record<string, string> = {
      ...SZSE_STOCK_QUERY,
      PAGENO: String(pageNo),
    };
    const url = new URL(SZSE_STOCK_API_URL);
    url.search = new URLSearchParams(requestParams).toString();
    const response = await requestPage(url, SZSE_STOCK_REFERER, pageSignal, request, 'SZSE 股票列表');
    return parseSzseStockPage(await readJson(response, 'SZSE 股票列表'));
  };

  const first = await fetchPage(1, signal);
  assertPageSequence(first, 1, undefined, 'SZSE');
  const pages = first.pageCount === 1
    ? [first]
    : await fetchRemainingPages(first, signal, async (pageNo, pageSignal) => {
      const page = await fetchPage(pageNo, pageSignal);
      assertPageSequence(page, pageNo, first, 'SZSE');
      return page;
    }, 'SZSE 股票列表');

  const rows: OfficialStockListing[] = [];
  for (const page of pages) {
    const requestParams: Record<string, string> = {
      ...SZSE_STOCK_QUERY,
      PAGENO: String(page.pageNo),
    };
    for (const raw of page.rows) {
      rows.push(normalizeSzseStockRow(raw, {
        requestedAt,
        requestParams,
        responseSnapshotDate: page.snapshotDate,
      }));
    }
  }
  if (rows.length !== first.total) {
    throw new StockUniverseError('INCOMPLETE_UNIVERSE', `SZSE 股票列表不完整：${rows.length}/${first.total}`, {
      exchange: 'SZSE',
      normalizedRowCount: rows.length,
      total: first.total,
    });
  }
  if (!isIsoDate(first.snapshotDate)) {
    throw new StockUniverseError('INVALID_OFFICIAL_PAYLOAD', 'SZSE 股票列表缺少可核验的源端快照日期', {
      snapshotDate: first.snapshotDate,
    });
  }
  assertUniqueCodes(rows, 'SZSE');
  return Object.freeze({
    exchange: 'SZSE',
    endpoint: SZSE_STOCK_API_URL,
    queryId: 'CATALOGID=1110&TABKEY=tab1',
    requestedAt,
    snapshotDate: first.snapshotDate,
    pageSize: first.pageSize,
    pageCount: first.pageCount,
    total: first.total,
    fetchedRowCount: rows.length,
    excludedNonAShareRowCount: 0,
    rows: Object.freeze(rows),
  });
}

/**
 * Fetch the complete official SSE + SZSE A-share stock universe (identity/status only).
 * Both markets are required: a failure or incomplete pagination rejects the whole snapshot
 * instead of returning partial success. Output carries no technical screening or strategy MATCH
 * because the stock adjustment basis is still UNFROZEN.
 */
export async function fetchOfficialStockUniverse(
  signal: AbortSignal,
  request: OfficialStockUniverseRequest = fetchWithTransientRetry,
  now: () => string = () => new Date().toISOString(),
): Promise<OfficialStockUniverseSnapshot> {
  if (signal.aborted) throw new StockUniverseError('ABORTED', '官方股票列表获取已取消');
  const acquisition = new AbortController();
  const onParentAbort = () => acquisition.abort();
  signal.addEventListener('abort', onParentAbort, { once: true });
  if (signal.aborted) acquisition.abort();

  try {
    // Keep SSE then SZSE source acquisition sequential; SZSE pages after page 1
    // use a bounded pool and are each validated against page 1's immutable metadata.
    const sse = await fetchSseStockSnapshot(acquisition.signal, request, now);
    const szse = await fetchSzseStockSnapshot(acquisition.signal, request, now);
    if (signal.aborted) throw new StockUniverseError('ABORTED', '官方股票列表获取已取消');
    // 沪深代码段在 normalize 阶段按交易所校验（SSE 60/68、SZSE 00/30），
    // 代码段互不重叠，跨交易所重复码会以 EXCHANGE_MISMATCH 显式拒绝。
    return Object.freeze({
      schemaVersion: 1,
      fetchedAt: now(),
      sse,
      szse,
      rows: Object.freeze([...sse.rows, ...szse.rows]),
      exchangeCoverage: STOCK_EXCHANGE_COVERAGE,
      technicalScreening: STOCK_TECHNICAL_SCREENING_GATE,
    });
  } catch (error) {
    acquisition.abort();
    if (signal.aborted) throw new StockUniverseError('ABORTED', '官方股票列表获取已取消');
    throw error;
  } finally {
    signal.removeEventListener('abort', onParentAbort);
  }
}
