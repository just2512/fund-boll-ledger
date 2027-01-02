import { fetchWithTransientRetry } from '../etf-screener/eastmoney-request';
import { runWithEastmoneyRequestLimit } from '../etf-screener/eastmoney-request-limit';
import {
  applySseSuspensionStatus,
  classifySseStockType,
  collectSseSuspendedCodes,
  normalizeSseStockRow,
  normalizeSzseStockRow,
  parseSseStockPage,
  parseSseSuspensionPage,
  parseSzseStockPage,
  parseSzseStatusListPage,
  SSE_STOCK_API_URL,
  SSE_STOCK_PAGE_SIZE,
  SSE_STOCK_QUERY,
  SSE_STOCK_REFERER,
  SSE_SUSPENSION_API_URL,
  SSE_SUSPENSION_PAGE_SIZE,
  SSE_SUSPENSION_QUERY,
  STOCK_EXCHANGE_COVERAGE,
  StockUniverseError,
  SZSE_DELISTING_PERIOD_TAB,
  SZSE_RISK_WARNING_REPORT_QUERY,
  SZSE_RISK_WARNING_TAB,
  SZSE_STOCK_API_URL,
  SZSE_STOCK_QUERY,
  SZSE_STOCK_REFERER,
  szseStatusCodes,
  type OfficialStockListing,
  type OfficialStockPage,
  type OfficialStockSourceSnapshot,
  type OfficialStockUniverseSnapshot,
  type SseSuspensionContext,
  type StockExchange,
  type SzseStatusContext,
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

const CHINA_OFFSET_MS = 8 * 60 * 60 * 1000;

/** 将 ISO 时间转换为北京时间日期键 YYYYMMDD（上交所停复牌接口日期参数格式）。 */
function chinaDateKey(isoNow: string): string {
  const parsed = Date.parse(isoNow);
  if (!Number.isFinite(parsed)) {
    throw new StockUniverseError('INVALID_DATE', '无法从 requestedAt 推导北京时间停牌查询日期', { requestedAt: isoNow });
  }
  return new Date(parsed + CHINA_OFFSET_MS).toISOString().slice(0, 10).replace(/-/g, '');
}

function buildSseSuspensionRequestParams(pageNo: number, queryDate: string): Record<string, string> {
  return {
    ...SSE_SUSPENSION_QUERY,
    'pageHelp.cacheSize': '1',
    'pageHelp.beginPage': String(pageNo),
    'pageHelp.endPage': String(pageNo),
    'pageHelp.pageSize': String(SSE_SUSPENSION_PAGE_SIZE),
    'pageHelp.pageNo': String(pageNo),
    productCode: '',
    keyWords: '',
    startStopDate: queryDate,
    endStopDate: '',
  };
}

/**
 * Run independent request groups concurrently under one shared child AbortSignal.
 * The first failure aborts every sibling; all siblings settle before the error propagates,
 * so no request, timer or abort listener outlives a rejected snapshot.
 */
async function runParallelWithSiblingAbort<T extends readonly unknown[]>(
  signal: AbortSignal,
  tasks: readonly [...{ [K in keyof T]: (taskSignal: AbortSignal) => Promise<T[K]> }],
): Promise<T> {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  signal.addEventListener('abort', onParentAbort, { once: true });
  if (signal.aborted) controller.abort();
  const pending = tasks.map((task) => task(controller.signal));
  try {
    return await Promise.all(pending) as unknown as T;
  } catch (error) {
    controller.abort();
    await Promise.allSettled(pending);
    throw error;
  } finally {
    signal.removeEventListener('abort', onParentAbort);
  }
}

/**
 * 获取上交所当日停牌 A 股代码集合（官方停复牌接口 GW_PL_JYTS_TFPXX）。
 * 查询参数与官网交易提示页一致（startStopDate=当天，endStopDate 为空，按区间返回），
 * 再由 collectSseSuspendedCodes 过滤出当天实际处于停牌区间的上交所 A 股。
 */
async function fetchSseSuspendedCodes(
  signal: AbortSignal,
  request: OfficialStockUniverseRequest,
  queryDate: string,
): Promise<ReadonlySet<string>> {
  const sourceLabel = 'SSE 停复牌信息';
  const fetchPage = async (pageNo: number, pageSignal: AbortSignal): Promise<OfficialStockPage> => {
    if (pageSignal.aborted) throw new StockUniverseError('ABORTED', 'SSE 停复牌信息获取已取消');
    const requestParams = buildSseSuspensionRequestParams(pageNo, queryDate);
    const url = new URL(SSE_SUSPENSION_API_URL);
    url.search = new URLSearchParams(requestParams).toString();
    const response = await requestPage(url, SSE_STOCK_REFERER, pageSignal, request, sourceLabel);
    return parseSseSuspensionPage(await readJson(response, sourceLabel));
  };

  const first = await fetchPage(1, signal);
  assertPageSequence(first, 1, undefined, 'SSE');
  const pages = first.pageCount <= 1
    ? [first]
    : await fetchRemainingPages(first, signal, async (pageNo, pageSignal) => {
      const page = await fetchPage(pageNo, pageSignal);
      assertPageSequence(page, pageNo, first, 'SSE');
      return page;
    }, sourceLabel);

  const rows: Array<Readonly<Record<string, unknown>>> = [];
  for (const page of pages) rows.push(...page.rows);
  if (rows.length !== first.total) {
    throw new StockUniverseError('INCOMPLETE_UNIVERSE', `${sourceLabel}不完整：${rows.length}/${first.total}`, {
      exchange: 'SSE', source: 'suspension', normalizedRowCount: rows.length, total: first.total,
    });
  }
  return collectSseSuspendedCodes(rows, queryDate);
}

async function fetchSseStockSnapshot(
  signal: AbortSignal,
  request: OfficialStockUniverseRequest,
  now: () => string,
): Promise<OfficialStockSourceSnapshot> {
  const requestedAt = now();
  const sourceLabel = 'SSE 股票列表';
  const fetchPage = async (pageNo: number, pageSignal: AbortSignal): Promise<OfficialStockPage> => {
    if (pageSignal.aborted) throw new StockUniverseError('ABORTED', 'SSE 股票列表获取已取消');
    const requestParams = buildSseRequestParams(pageNo);
    const url = new URL(SSE_STOCK_API_URL);
    url.search = new URLSearchParams(requestParams).toString();
    const response = await requestPage(url, SSE_STOCK_REFERER, pageSignal, request, sourceLabel);
    return parseSseStockPage(await readJson(response, sourceLabel));
  };

  const fetchStockPages = async (taskSignal: AbortSignal): Promise<{
    first: OfficialStockPage;
    rows: OfficialStockListing[];
    excludedNonAShareRowCount: number;
  }> => {
    const firstPage = await fetchPage(1, taskSignal);
    assertPageSequence(firstPage, 1, undefined, 'SSE');
    const stockPages = firstPage.pageCount <= 1
      ? [firstPage]
      : await fetchRemainingPages(firstPage, taskSignal, async (pageNo, pageSignal) => {
        const page = await fetchPage(pageNo, pageSignal);
        assertPageSequence(page, pageNo, firstPage, 'SSE');
        return page;
      }, sourceLabel);

    const stockRows: OfficialStockListing[] = [];
    let excluded = 0;
    for (const page of stockPages) {
      const requestParams = buildSseRequestParams(page.pageNo);
      for (const raw of page.rows) {
        if (classifySseStockType(raw) === 'b_share') {
          excluded += 1;
          continue;
        }
        stockRows.push(normalizeSseStockRow(raw, {
          requestedAt,
          requestParams,
          responseSnapshotDate: page.snapshotDate,
        }));
      }
    }
    if (stockRows.length + excluded !== firstPage.total) {
      throw new StockUniverseError('INCOMPLETE_UNIVERSE', `SSE 股票列表不完整：${stockRows.length + excluded}/${firstPage.total}`, {
        exchange: 'SSE',
        normalizedRowCount: stockRows.length,
        excludedNonAShareRowCount: excluded,
        total: firstPage.total,
      });
    }
    assertUniqueCodes(stockRows, 'SSE');
    return { first: firstPage, rows: stockRows, excludedNonAShareRowCount: excluded };
  };

  const queryDate = chinaDateKey(requestedAt);
  // 股票列表与当日停复牌接口是独立官方端点/独立分页契约，同时发起并共享同一取消域：
  // 任一路失败或取消会 abort 另一路在途请求，仅在两路全部成功后才合并状态。
  const [{ first, rows, excludedNonAShareRowCount }, suspendedCodes] = await runParallelWithSiblingAbort(signal, [
    (taskSignal: AbortSignal) => fetchStockPages(taskSignal),
    (taskSignal: AbortSignal) => fetchSseSuspendedCodes(taskSignal, request, queryDate),
  ]);

  const suspension: SseSuspensionContext = Object.freeze({
    queryDate,
    suspendedCodes,
  });
  const rowsWithSuspension = rows.map((row) => applySseSuspensionStatus(row, suspension));
  return Object.freeze({
    exchange: 'SSE',
    endpoint: SSE_STOCK_API_URL,
    queryId: SSE_STOCK_QUERY.sqlId,
    requestedAt,
    snapshotDate: first.snapshotDate,
    pageSize: first.pageSize,
    pageCount: first.pageCount,
    total: first.total,
    fetchedRowCount: rows.length + excludedNonAShareRowCount,
    excludedNonAShareRowCount,
    rows: Object.freeze(rowsWithSuspension),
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

interface SzseStatusListSnapshot {
  codes: ReadonlyArray<string>;
  snapshotDate: string | null;
}

/**
 * 获取深交所风险警示板官方报表（CATALOGID=fxjsb）指定 tab 的全部分页代码。
 * tab1=风险警示股票，tab2=退市整理股票；空报表（recordcount=0/pagecount=0）合法。
 */
async function fetchSzseStatusList(
  tabKey: typeof SZSE_RISK_WARNING_TAB | typeof SZSE_DELISTING_PERIOD_TAB,
  signal: AbortSignal,
  request: OfficialStockUniverseRequest,
): Promise<SzseStatusListSnapshot> {
  const sourceLabel = `SZSE 风险警示板 ${tabKey}`;
  const fetchPage = async (pageNo: number, pageSignal: AbortSignal): Promise<OfficialStockPage> => {
    if (pageSignal.aborted) throw new StockUniverseError('ABORTED', `${sourceLabel}获取已取消`);
    const requestParams: Record<string, string> = {
      ...SZSE_RISK_WARNING_REPORT_QUERY,
      TABKEY: tabKey,
      PAGENO: String(pageNo),
    };
    const url = new URL(SZSE_STOCK_API_URL);
    url.search = new URLSearchParams(requestParams).toString();
    const response = await requestPage(url, SZSE_STOCK_REFERER, pageSignal, request, sourceLabel);
    return parseSzseStatusListPage(await readJson(response, sourceLabel), tabKey);
  };

  const first = await fetchPage(1, signal);
  assertPageSequence(first, 1, undefined, 'SZSE');
  const pages = first.pageCount <= 1
    ? [first]
    : await fetchRemainingPages(first, signal, async (pageNo, pageSignal) => {
      const page = await fetchPage(pageNo, pageSignal);
      assertPageSequence(page, pageNo, first, 'SZSE');
      return page;
    }, sourceLabel);

  const codes: string[] = [];
  let rowCount = 0;
  for (const page of pages) {
    const pageCodes = szseStatusCodes(page);
    rowCount += pageCodes.length;
    codes.push(...pageCodes);
  }
  if (rowCount !== first.total) {
    throw new StockUniverseError('INCOMPLETE_UNIVERSE', `${sourceLabel} 不完整：${rowCount}/${first.total}`, {
      exchange: 'SZSE', source: `fxjsb:${tabKey}`, normalizedRowCount: rowCount, total: first.total,
    });
  }
  return Object.freeze({ codes: Object.freeze(codes), snapshotDate: first.snapshotDate });
}

const SZSE_A_SHARE_CODE_PATTERN = /^(?:00|30)\d{4}$/;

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

  const fetchStockPages = async (taskSignal: AbortSignal): Promise<{
    first: OfficialStockPage;
    entries: Array<{
      raw: Readonly<Record<string, unknown>>;
      requestParams: Record<string, string>;
      snapshotDate: string | null;
    }>;
    listedCodes: Set<string>;
  }> => {
    const firstPage = await fetchPage(1, taskSignal);
    assertPageSequence(firstPage, 1, undefined, 'SZSE');
    const stockPages = firstPage.pageCount === 1
      ? [firstPage]
      : await fetchRemainingPages(firstPage, taskSignal, async (pageNo, pageSignal) => {
        const page = await fetchPage(pageNo, pageSignal);
        assertPageSequence(page, pageNo, firstPage, 'SZSE');
        return page;
      }, 'SZSE 股票列表');

    const entries: Array<{
      raw: Readonly<Record<string, unknown>>;
      requestParams: Record<string, string>;
      snapshotDate: string | null;
    }> = [];
    const listedCodes = new Set<string>();
    for (const page of stockPages) {
      const requestParams: Record<string, string> = {
        ...SZSE_STOCK_QUERY,
        PAGENO: String(page.pageNo),
      };
      for (const raw of page.rows) {
        const code = String(raw.agdm ?? '').trim();
        if (listedCodes.has(code)) {
          throw new StockUniverseError('DUPLICATE_CODE', `SZSE 重复股票代码: ${code}`, { exchange: 'SZSE', code });
        }
        listedCodes.add(code);
        entries.push({ raw, requestParams, snapshotDate: page.snapshotDate });
      }
    }
    if (entries.length !== firstPage.total) {
      throw new StockUniverseError('INCOMPLETE_UNIVERSE', `SZSE 股票列表不完整：${entries.length}/${firstPage.total}`, {
        exchange: 'SZSE',
        normalizedRowCount: entries.length,
        total: firstPage.total,
      });
    }
    if (!isIsoDate(firstPage.snapshotDate)) {
      throw new StockUniverseError('INVALID_OFFICIAL_PAYLOAD', 'SZSE 股票列表缺少可核验的源端快照日期', {
        snapshotDate: firstPage.snapshotDate,
      });
    }
    return { first: firstPage, entries, listedCodes };
  };

  // 股票列表、风险警示列表与退市整理列表使用互相独立的官方报表与分页契约，
  // 三路同时发起并共享同一取消域：任一路失败/取消即 abort 其余在途并拒绝整个快照。
  const [{ first, entries, listedCodes }, riskWarning, delistingPeriod] = await runParallelWithSiblingAbort(signal, [
    (taskSignal: AbortSignal) => fetchStockPages(taskSignal),
    (taskSignal: AbortSignal) => fetchSzseStatusList(SZSE_RISK_WARNING_TAB, taskSignal, request),
    (taskSignal: AbortSignal) => fetchSzseStatusList(SZSE_DELISTING_PERIOD_TAB, taskSignal, request),
  ]);

  if (riskWarning.codes.length === 0) {
    // 风险警示股票列表为空是异常上游响应：拒绝把全部 A 股据此判为 not_st。
    throw new StockUniverseError('INVALID_OFFICIAL_PAYLOAD', 'SZSE 风险警示股票官方列表为空，拒绝推断全部 A 股为非 ST', {
      exchange: 'SZSE', tabKey: SZSE_RISK_WARNING_TAB, recordCount: riskWarning.codes.length,
    });
  }
  for (const [tabKey, statusList] of [
    [SZSE_RISK_WARNING_TAB, riskWarning],
    [SZSE_DELISTING_PERIOD_TAB, delistingPeriod],
  ] as const) {
    // 空报表（无成员记录）官方不返回 subname，快照日期为 null；仅在有记录时要求与 A股列表同日。
    if (statusList.codes.length > 0 && statusList.snapshotDate !== first.snapshotDate) {
      throw new StockUniverseError('OFFICIAL_STATUS_MISMATCH', `SZSE ${tabKey} 快照日期与 A股列表不一致`, {
        exchange: 'SZSE', tabKey, aListSnapshotDate: first.snapshotDate, statusSnapshotDate: statusList.snapshotDate,
      });
    }
    for (const code of statusList.codes) {
      if (SZSE_A_SHARE_CODE_PATTERN.test(code) && !listedCodes.has(code)) {
        throw new StockUniverseError('OFFICIAL_STATUS_MISMATCH', `SZSE ${tabKey} 代码不在 A股列表中: ${code}`, {
          exchange: 'SZSE', tabKey, code,
        });
      }
    }
  }

  const szseStatus: SzseStatusContext = Object.freeze({
    riskWarningCodes: new Set(riskWarning.codes.filter((code) => SZSE_A_SHARE_CODE_PATTERN.test(code))),
    delistingPeriodCodes: new Set(delistingPeriod.codes.filter((code) => SZSE_A_SHARE_CODE_PATTERN.test(code))),
  });
  const rows: OfficialStockListing[] = entries.map((entry) => normalizeSzseStockRow(entry.raw, {
    requestedAt,
    requestParams: entry.requestParams,
    responseSnapshotDate: entry.snapshotDate,
    szseStatus,
  }));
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
 * instead of returning partial success. Output carries no technical screening or strategy MATCH;
 * stock adjustment verification and screening are handled per stock by stock-history / stock-screening.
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

  // Acquire SSE and SZSE in parallel with independent pagination contracts. Each page
  // after page 1 uses the bounded 4-worker pool and the shared request limiter; any
  // failure or cancellation aborts the sibling market and rejects the whole snapshot.
  const ssePromise = fetchSseStockSnapshot(acquisition.signal, request, now);
  const szsePromise = fetchSzseStockSnapshot(acquisition.signal, request, now);
  try {
    const [sse, szse] = await Promise.all([ssePromise, szsePromise]);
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
    });
  } catch (error) {
    acquisition.abort();
    await Promise.allSettled([ssePromise, szsePromise]);
    if (signal.aborted) throw new StockUniverseError('ABORTED', '官方股票列表获取已取消');
    throw error;
  } finally {
    signal.removeEventListener('abort', onParentAbort);
  }
}
