/**
 * 沪深 A 股官方证券池：来源常量、响应解析、身份/状态规范化与状态过滤。
 *
 * 官方来源（2026-12-31 实测，见 docs/evidence/stock-screener/）：
 * - 上交所：query.sse.com.cn commonQuery.do，sqlId=COMMON_SSE_CP_GPJCTPZ_GPLB_GP_L。
 *   返回全量历史股票（含已退市、A/B 股、科创板），STOCK_TYPE: '1'=主板 A 股,
 *   '2'=主板 B 股, '8'=科创板 A 股（官方页面脚本注释）。B 股行不属于 A 股池，
 *   按行显式计数后排除，不与 A 股行混用。
 *   STATE_CODE/STATE_CODE_STOCK: 2/4=正常上市，7/8=风险警示（ST/*ST，简称带前缀），
 *   3/6=终止上市（DELIST_DATE 有值）。其他组合一律保持 UNKNOWN。
 *   LIST_BOARD: 1=主板，2=科创板。
 * - 深交所：www.szse.cn/api/report/ShowReport/data，CATALOGID=1110，TABKEY=tab1，
 *   固定每页 20 条。该报表名为「A股列表」，只列出当前上市 A 股（无已退市样本、无
 *   退市整理期/停牌字段）；因此成员资格映射为 listingStatus='listed'。
 *   风险警示板官方报表 CATALOGID=fxjsb（官网 /disclosure/listed/warn/index.html）：
 *   TABKEY=tab1「风险警示股票」、TABKEY=tab2「退市整理股票」。ST/退市整理期状态只取
 *   这两个官方列表的代码成员资格（成员→st / delistingPeriod=yes；A股列表内非成员→
 *   not_st / no），禁止按证券简称前缀推断 ST。停牌状态在该所无结构化官方字段，
 *   保持 UNKNOWN。
 * - 上交所停复牌：query.sse.com.cn commonSoaQuery.do，sqlId=GW_PL_JYTS_TFPXX
 *   （官网 /disclosure/dealinstruc/suspension/stock/ 交易提示页使用的官方接口）。
 *   仅对上市状态行按当日停牌列表成员资格给出 suspended/trading；未核实到官方
 *   停牌字段时保持 UNKNOWN。退市整理期在上交所无已核实的官方逐股字段，保持 UNKNOWN。
 *
 * 股票复权口径（none/qfq/hfq）尚未冻结：本模块只输出官方证券池与身份/状态数据，
 * 不提供任何技术指标、筛选命中或策略 MATCH；STOCK_TECHNICAL_SCREENING_GATE 与
 * assertStockTechnicalScreeningAllowed() 是显式闸门，后续 K 线/复权/筛选另行验证。
 */

export type StockExchange = 'SSE' | 'SZSE';
export type StockBoard = 'main' | 'star' | 'chinext' | 'unknown';
export type StockListingStatus = 'listed' | 'delisted' | 'unknown';
export type StockStStatus = 'st' | 'not_st' | 'unknown';
export type StockDelistingPeriodStatus = 'yes' | 'no' | 'unknown';
export type StockSuspensionStatus = 'suspended' | 'trading' | 'unknown';

export const SSE_STOCK_API_URL = 'https://query.sse.com.cn/sseQuery/commonQuery.do';
export const SSE_STOCK_REFERER = 'https://www.sse.com.cn/';
export const SSE_STOCK_QUERY = {
  sqlId: 'COMMON_SSE_CP_GPJCTPZ_GPLB_GP_L',
  isPagination: 'true',
} as const;
/** SSE 实测分页上限 2000（请求 3000 时 pageSize 仍回落到 2000）。 */
export const SSE_STOCK_PAGE_SIZE = 2000;

export const SZSE_STOCK_API_URL = 'https://www.szse.cn/api/report/ShowReport/data';
export const SZSE_STOCK_REFERER = 'https://www.szse.cn/';
export const SZSE_STOCK_QUERY = {
  SHOWTYPE: 'JSON',
  CATALOGID: '1110',
  TABKEY: 'tab1',
} as const;

/** 深交所风险警示板官方报表（/disclosure/listed/warn/index.html 使用）。 */
export const SZSE_RISK_WARNING_REPORT_QUERY = {
  SHOWTYPE: 'JSON',
  CATALOGID: 'fxjsb',
} as const;
export const SZSE_RISK_WARNING_TAB = 'tab1';
export const SZSE_DELISTING_PERIOD_TAB = 'tab2';
export const SZSE_RISK_WARNING_QUERY_ID = `CATALOGID=fxjsb&TABKEY=${SZSE_RISK_WARNING_TAB}`;
export const SZSE_DELISTING_PERIOD_QUERY_ID = `CATALOGID=fxjsb&TABKEY=${SZSE_DELISTING_PERIOD_TAB}`;

/** 上交所停复牌信息官方接口（/disclosure/dealinstruc/suspension/stock/ 交易提示页使用）。 */
export const SSE_SUSPENSION_API_URL = 'https://query.sse.com.cn/commonSoaQuery.do';
export const SSE_SUSPENSION_QUERY = {
  sqlId: 'GW_PL_JYTS_TFPXX',
  isPagination: 'true',
} as const;
export const SSE_SUSPENSION_PAGE_SIZE = 200;

/**
 * 交易所覆盖声明：本批仅核实沪深官方 A 股列表来源。北交所官方来源未核实，
 * 明确 BLOCKED，不猜测、不混入证券池。
 */
export const STOCK_EXCHANGE_COVERAGE = Object.freeze({
  SSE: 'SUPPORTED',
  SZSE: 'SUPPORTED',
  BSE: 'BLOCKED',
} as const);

export const STOCK_TECHNICAL_SCREENING_GATE = Object.freeze({
  adjustmentBasis: 'UNFROZEN',
  technicalScreeningAllowed: false,
  strategyMatchAllowed: false,
  reason: '股票复权口径尚未冻结（none/qfq/hfq 未验证）；本模块只输出官方证券池与身份/状态数据，不输出技术筛选结果或策略 MATCH',
} as const);

export type StockUniverseErrorCode =
  | 'ABORTED'
  | 'TIMEOUT'
  | 'HTTP_ERROR'
  | 'REQUEST_FAILED'
  | 'INVALID_OFFICIAL_PAYLOAD'
  | 'INVALID_PAGE_METADATA'
  | 'PAGE_SEQUENCE_MISMATCH'
  | 'INCOMPLETE_UNIVERSE'
  | 'DUPLICATE_CODE'
  | 'INVALID_ROW'
  | 'EXCHANGE_MISMATCH'
  | 'OFFICIAL_STATUS_MISMATCH'
  | 'INVALID_DATE'
  | 'INVALID_FILTER'
  | 'SCREENING_BLOCKED';

export class StockUniverseError extends Error {
  readonly code: StockUniverseErrorCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(
    code: StockUniverseErrorCode,
    message: string,
    details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'StockUniverseError';
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}

/** 复权口径未冻结前的显式闸门：任何试图输出股票技术筛选/策略 MATCH 的调用都必须失败。 */
export function assertStockTechnicalScreeningAllowed(): never {
  throw new StockUniverseError('SCREENING_BLOCKED', STOCK_TECHNICAL_SCREENING_GATE.reason);
}

export interface OfficialStockSourceEvidence {
  exchange: StockExchange;
  endpoint: string;
  queryId: string;
  requestParams: Readonly<Record<string, string>>;
  requestedAt: string | null;
  responseSnapshotDate: string | null;
}

export interface OfficialStockStatusEvidence {
  listingStatus: { field: string; value: string } | null;
  stStatus: { field: string; value: string } | null;
  delistingPeriod: { field: string; value: string } | null;
  suspensionStatus: { field: string; value: string } | null;
}

export interface OfficialStockListing {
  assetType: 'stock';
  exchange: StockExchange;
  code: string;
  name: string;
  board: StockBoard;
  listingDate: string | null;
  listingStatus: StockListingStatus;
  stStatus: StockStStatus;
  delistingPeriod: StockDelistingPeriodStatus;
  suspensionStatus: StockSuspensionStatus;
  statusEvidence: OfficialStockStatusEvidence;
  sourceEvidence: OfficialStockSourceEvidence;
  raw: Readonly<Record<string, unknown>>;
}

export interface OfficialStockPage {
  pageNo: number;
  pageSize: number;
  pageCount: number;
  total: number;
  snapshotDate: string | null;
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>;
}

/** 上交所当日停牌列表（sqlId=GW_PL_JYTS_TFPXX）的官方代码成员资格。 */
export interface SseSuspensionContext {
  /** 查询日 YYYYMMDD（北京时间），与停牌起止日期同格式。 */
  queryDate: string;
  suspendedCodes: ReadonlySet<string>;
}

/** 深交所风险警示板官方报表（CATALOGID=fxjsb）的 A 股代码成员资格。 */
export interface SzseStatusContext {
  riskWarningCodes: ReadonlySet<string>;
  delistingPeriodCodes: ReadonlySet<string>;
}

export interface StockRowNormalizationContext {
  requestedAt: string | null;
  requestParams: Readonly<Record<string, string>>;
  responseSnapshotDate: string | null;
  /** 深交所风险警示板官方列表；缺失时 SZSE 的 ST/退市整理期状态只能为 UNKNOWN。 */
  szseStatus?: SzseStatusContext;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new StockUniverseError('INVALID_OFFICIAL_PAYLOAD', `${label} must be an object`, { label });
  }
  return value as Record<string, unknown>;
}

function asString(record: Readonly<Record<string, unknown>>, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
}

function positiveInteger(value: unknown, label: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new StockUniverseError('INVALID_PAGE_METADATA', `Invalid ${label}`, { label, value: value ?? null });
  }
  return parsed;
}

function nonNegativeInteger(value: unknown, label: string): number {
  const parsed = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isInteger(parsed) || parsed < 0) {
    throw new StockUniverseError('INVALID_PAGE_METADATA', `Invalid ${label}`, { label, value: value ?? null });
  }
  return parsed;
}

function isValidCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function normalizeSseDate(value: string): string | null {
  if (!value || value === '-') return null;
  if (!/^\d{8}$/.test(value)) {
    throw new StockUniverseError('INVALID_DATE', 'Invalid SSE stock LIST_DATE', { value });
  }
  const normalized = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
  if (!isValidCalendarDate(normalized)) {
    throw new StockUniverseError('INVALID_DATE', 'Invalid SSE stock LIST_DATE', { value });
  }
  return normalized;
}

function normalizeSzseDate(value: string): string | null {
  if (!value || value === '-') return null;
  if (!isValidCalendarDate(value)) {
    throw new StockUniverseError('INVALID_DATE', 'Invalid SZSE stock agssrq', { value });
  }
  return value;
}

function validatePageBounds(
  pageNo: number,
  pageSize: number,
  pageCount: number,
  total: number,
  rowCount: number,
  label: string,
): void {
  if (pageCount !== Math.ceil(total / pageSize)) {
    throw new StockUniverseError('INVALID_PAGE_METADATA', `${label} pageCount does not match total/pageSize`, {
      label, pageCount, total, pageSize,
    });
  }
  if (pageNo > pageCount) {
    throw new StockUniverseError('INVALID_PAGE_METADATA', `${label} pageNo exceeds pageCount`, {
      label, pageNo, pageCount,
    });
  }
  const expectedRows = Math.min(pageSize, total - (pageNo - 1) * pageSize);
  if (rowCount !== expectedRows) {
    throw new StockUniverseError('INVALID_PAGE_METADATA', `${label} row count does not match page metadata`, {
      label, pageNo, rowCount, expectedRows, total,
    });
  }
}

/** 解析上交所 commonQuery.do 股票列表页（该接口返回纯 JSON，无需 JSONP 回调）。 */
export function parseSseStockPage(payload: unknown): OfficialStockPage {
  const root = asRecord(payload, 'SSE stock payload');
  const pageHelp = asRecord(root.pageHelp, 'SSE pageHelp');
  if (!Array.isArray(pageHelp.data)) {
    throw new StockUniverseError('INVALID_OFFICIAL_PAYLOAD', 'SSE pageHelp.data must be an array');
  }
  const pageNo = positiveInteger(pageHelp.pageNo, 'SSE pageNo');
  const pageSize = positiveInteger(pageHelp.pageSize, 'SSE pageSize');
  const pageCount = positiveInteger(pageHelp.pageCount, 'SSE pageCount');
  const total = positiveInteger(pageHelp.total, 'SSE total');
  const rows = pageHelp.data.map((row) => {
    const record = asRecord(row, 'SSE stock row');
    Object.freeze(record);
    return record as Readonly<Record<string, unknown>>;
  });
  validatePageBounds(pageNo, pageSize, pageCount, total, rows.length, 'SSE stock');
  return Object.freeze({
    pageNo,
    pageSize,
    pageCount,
    total,
    snapshotDate: null,
    rows: Object.freeze(rows),
  });
}

/** 解析深交所 1110 报表 tab1（A股列表）页。 */
export function parseSzseStockPage(payload: unknown): OfficialStockPage {
  if (!Array.isArray(payload) || payload.length < 1) {
    throw new StockUniverseError('INVALID_OFFICIAL_PAYLOAD', 'Invalid SZSE stock report envelope');
  }
  const table = asRecord(payload[0], 'SZSE stock report table');
  const metadata = asRecord(table.metadata, 'SZSE stock metadata');
  if (asString(metadata, 'catalogid') !== '1110' || asString(metadata, 'tabkey') !== 'tab1') {
    throw new StockUniverseError('INVALID_OFFICIAL_PAYLOAD', 'SZSE stock report must be CATALOGID=1110 TABKEY=tab1', {
      catalogid: asString(metadata, 'catalogid') || null,
      tabkey: asString(metadata, 'tabkey') || null,
    });
  }
  if (!Array.isArray(table.data)) {
    throw new StockUniverseError('INVALID_OFFICIAL_PAYLOAD', 'SZSE stock data must be an array');
  }
  const pageNo = positiveInteger(metadata.pageno, 'SZSE pageNo');
  const pageSize = positiveInteger(metadata.pagesize, 'SZSE pageSize');
  const pageCount = positiveInteger(metadata.pagecount, 'SZSE pageCount');
  const total = positiveInteger(metadata.recordcount, 'SZSE recordCount');
  const rows = table.data.map((row) => {
    const record = asRecord(row, 'SZSE stock row');
    Object.freeze(record);
    return record as Readonly<Record<string, unknown>>;
  });
  validatePageBounds(pageNo, pageSize, pageCount, total, rows.length, 'SZSE stock');
  return Object.freeze({
    pageNo,
    pageSize,
    pageCount,
    total,
    snapshotDate: asString(metadata, 'subname') || null,
    rows: Object.freeze(rows),
  });
}

/**
 * 解析深交所风险警示板官方报表（CATALOGID=fxjsb）的指定 tab：
 * tab1=风险警示股票，tab2=退市整理股票。报表返回多表数组，仅接受 catalogid=fxjsb 的完整信封，
 * 并校验目标 tab 的分页元数据、代码格式与页内重复。
 */
export function parseSzseStatusListPage(
  payload: unknown,
  tabKey: typeof SZSE_RISK_WARNING_TAB | typeof SZSE_DELISTING_PERIOD_TAB,
): OfficialStockPage {
  if (!Array.isArray(payload) || payload.length < 1) {
    throw new StockUniverseError('INVALID_OFFICIAL_PAYLOAD', 'Invalid SZSE status report envelope');
  }
  let target: Record<string, unknown> | undefined;
  for (const table of payload) {
    const record = asRecord(table, 'SZSE status report table');
    const metadata = asRecord(record.metadata, 'SZSE status metadata');
    if (asString(metadata, 'catalogid') !== SZSE_RISK_WARNING_REPORT_QUERY.CATALOGID) {
      throw new StockUniverseError('INVALID_OFFICIAL_PAYLOAD', 'SZSE status report must be CATALOGID=fxjsb', {
        catalogid: asString(metadata, 'catalogid') || null,
      });
    }
    if (asString(metadata, 'tabkey') === tabKey) target = record;
  }
  if (!target) {
    throw new StockUniverseError('INVALID_OFFICIAL_PAYLOAD', `SZSE status report missing TABKEY=${tabKey}`, { tabKey });
  }
  const metadata = asRecord(target.metadata, 'SZSE status metadata');
  if (!Array.isArray(target.data)) {
    throw new StockUniverseError('INVALID_OFFICIAL_PAYLOAD', 'SZSE status data must be an array');
  }
  const pageNo = positiveInteger(metadata.pageno, 'SZSE status pageNo');
  const pageSize = positiveInteger(metadata.pagesize, 'SZSE status pageSize');
  const pageCount = nonNegativeInteger(metadata.pagecount, 'SZSE status pageCount');
  const total = nonNegativeInteger(metadata.recordcount, 'SZSE status recordCount');
  const seen = new Set<string>();
  const rows = target.data.map((row) => {
    const record = asRecord(row, 'SZSE status row');
    const code = asString(record, 'zqdm');
    assertExchangeCode('SZSE', code, SZSE_STATUS_CODE_PATTERN);
    if (seen.has(code)) {
      throw new StockUniverseError('DUPLICATE_CODE', `SZSE ${tabKey} 重复证券代码: ${code}`, { tabKey, code });
    }
    seen.add(code);
    const frozen = Object.freeze(record);
    return frozen as Readonly<Record<string, unknown>>;
  });
  if (total === 0) {
    if (pageCount !== 0 || pageNo !== 1 || rows.length !== 0) {
      throw new StockUniverseError('INVALID_PAGE_METADATA', `SZSE ${tabKey} empty report metadata is inconsistent`, {
        tabKey, pageNo, pageCount, total, rowCount: rows.length,
      });
    }
  } else {
    validatePageBounds(pageNo, pageSize, pageCount, total, rows.length, `SZSE ${tabKey}`);
  }
  return Object.freeze({
    pageNo,
    pageSize,
    pageCount,
    total,
    snapshotDate: asString(metadata, 'subname') || null,
    rows: Object.freeze(rows),
  });
}

/** 提取已校验的 SZSE 风险警示板页的证券代码（保持官方行顺序）。 */
export function szseStatusCodes(page: OfficialStockPage): ReadonlyArray<string> {
  return Object.freeze(page.rows.map((row) => asString(row, 'zqdm')));
}

/** 解析上交所停复牌信息（commonSoaQuery.do，sqlId=GW_PL_JYTS_TFPXX）页。 */
export function parseSseSuspensionPage(payload: unknown): OfficialStockPage {
  const root = asRecord(payload, 'SSE suspension payload');
  const pageHelp = asRecord(root.pageHelp, 'SSE suspension pageHelp');
  if (!Array.isArray(pageHelp.data)) {
    throw new StockUniverseError('INVALID_OFFICIAL_PAYLOAD', 'SSE suspension pageHelp.data must be an array');
  }
  const pageNo = positiveInteger(pageHelp.pageNo, 'SSE suspension pageNo');
  const pageSize = positiveInteger(pageHelp.pageSize, 'SSE suspension pageSize');
  const pageCount = nonNegativeInteger(pageHelp.pageCount, 'SSE suspension pageCount');
  const total = nonNegativeInteger(pageHelp.total, 'SSE suspension total');
  const rows = pageHelp.data.map((row) => {
    const record = asRecord(row, 'SSE suspension row');
    const frozen = Object.freeze(record);
    return frozen as Readonly<Record<string, unknown>>;
  });
  if (total === 0) {
    if (pageCount !== 0 || pageNo !== 1 || rows.length !== 0) {
      throw new StockUniverseError('INVALID_PAGE_METADATA', 'SSE suspension empty page metadata is inconsistent', {
        pageNo, pageCount, total, rowCount: rows.length,
      });
    }
  } else {
    validatePageBounds(pageNo, pageSize, pageCount, total, rows.length, 'SSE suspension');
  }
  return Object.freeze({
    pageNo,
    pageSize,
    pageCount,
    total,
    snapshotDate: null,
    rows: Object.freeze(rows),
  });
}

function isSseDateKey(value: string): boolean {
  if (!/^\d{8}$/.test(value)) return false;
  return isValidCalendarDate(`${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`);
}

/**
 * 从 SSE 停复牌信息行中提取“queryDate 当日处于停牌”的上交所 A 股代码。
 * 接口按停牌区间返回记录（含未来起始日与已结束区间）：仅当 startStopDate <= queryDate 且
 * endStopDate 为空或 >= queryDate 时视为当日停牌。非 A 股代码（可转债/B 股等）忽略。
 */
export function collectSseSuspendedCodes(
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
  queryDate: string,
): ReadonlySet<string> {
  if (!isSseDateKey(queryDate)) {
    throw new StockUniverseError('INVALID_DATE', 'Invalid SSE suspension query date', { queryDate });
  }
  const suspended = new Set<string>();
  for (const row of rows) {
    const productCode = asString(row, 'productCode');
    if (!SSE_CODE_PATTERN.test(productCode)) continue;
    const startStopDate = asString(row, 'startStopDate');
    const endStopDate = asString(row, 'endStopDate');
    if (!isSseDateKey(startStopDate)) {
      throw new StockUniverseError('INVALID_DATE', 'Invalid SSE suspension startStopDate', {
        productCode, startStopDate: startStopDate || null,
      });
    }
    if (endStopDate !== '' && !isSseDateKey(endStopDate)) {
      throw new StockUniverseError('INVALID_DATE', 'Invalid SSE suspension endStopDate', {
        productCode, endStopDate,
      });
    }
    if (startStopDate <= queryDate && (endStopDate === '' || endStopDate >= queryDate)) {
      suspended.add(productCode);
    }
  }
  return suspended;
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_match, code) => String.fromCodePoint(Number.parseInt(code, 16)));
}

function underlineText(value: string, label: string): string {
  const match = value.match(/<u\b[^>]*>([\s\S]*?)<\/u>/i);
  if (!match) throw new StockUniverseError('INVALID_ROW', `Missing underlined ${label}`, { label });
  const text = decodeHtmlEntities(match[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
  if (!text) throw new StockUniverseError('INVALID_ROW', `Empty underlined ${label}`, { label });
  return text;
}

const SSE_CODE_PATTERN = /^(?:60|68)\d{4}$/;
const SZSE_CODE_PATTERN = /^(?:00|30)\d{4}$/;
/** 风险警示板报表演示含深市 B 股（200xxx），A 股为 00/30。 */
const SZSE_STATUS_CODE_PATTERN = /^(?:00|30|20)\d{4}$/;
/**
 * 仅用于 SSE 官方状态码与证券简称的一致性冲突检测：名称前缀不能作为 ST 的正向推断，
 * 仅当名称前缀与官方状态码矛盾时将状态降级为 UNKNOWN。深交所禁用名称推断。
 */
const ST_NAME_PATTERN = /^\*?ST/;

/** SSE STOCK_TYPE: '1'=主板 A 股, '2'=主板 B 股, '8'=科创板 A 股（官方页面脚本注释）。 */
export function classifySseStockType(input: Readonly<Record<string, unknown>>): 'a_share' | 'b_share' {
  const stockType = asString(input, 'STOCK_TYPE');
  if (stockType === '1' || stockType === '8') return 'a_share';
  if (stockType === '2') return 'b_share';
  throw new StockUniverseError('INVALID_ROW', `SSE 股票行 STOCK_TYPE 非法或缺失: ${stockType || '(empty)'}`, {
    code: asString(input, 'A_STOCK_CODE') || null,
    stockType: stockType || null,
  });
}

function assertExchangeCode(exchange: StockExchange, code: string, pattern: RegExp): void {
  if (!/^\d{6}$/.test(code)) {
    throw new StockUniverseError('INVALID_ROW', `${exchange} 股票代码必须为 6 位数字: ${code || '(empty)'}`, {
      exchange, code: code || null,
    });
  }
  if (!pattern.test(code)) {
    throw new StockUniverseError('EXCHANGE_MISMATCH', `${exchange} 股票代码不属于该交易所代码段: ${code}`, {
      exchange, code,
    });
  }
}

/**
 * 规范化上交所主板/科创板 A 股行。调用方必须先用 classifySseStockType 排除 B 股行。
 * listingStatus/stStatus 只由官方 STATE_CODE/STATE_CODE_STOCK 得出：
 *   2/4=正常上市、7/8=风险警示（ST/*ST）、3/6=终止上市；其他组合保持 UNKNOWN。
 * 证券简称前缀仅作冲突检测：与官方状态码矛盾时降级为 UNKNOWN，不独立正向推断 ST。
 */
export function normalizeSseStockRow(
  input: Readonly<Record<string, unknown>>,
  context: StockRowNormalizationContext,
): OfficialStockListing {
  const stockType = classifySseStockType(input);
  if (stockType !== 'a_share') {
    throw new StockUniverseError('INVALID_ROW', 'SSE B 股行不能规范化为 A 股', { code: asString(input, 'A_STOCK_CODE') || null });
  }
  const code = asString(input, 'A_STOCK_CODE');
  assertExchangeCode('SSE', code, SSE_CODE_PATTERN);

  const secName = asString(input, 'SEC_NAME_CN');
  const abbr = asString(input, 'COMPANY_ABBR');
  const name = secName && secName !== '-' ? secName : abbr && abbr !== '-' ? abbr : '';
  if (!name) {
    throw new StockUniverseError('INVALID_ROW', `SSE 股票简称缺失: ${code}`, { exchange: 'SSE', code });
  }

  const boardValue = asString(input, 'LIST_BOARD');
  const board: StockBoard = boardValue === '1' ? 'main' : boardValue === '2' ? 'star' : 'unknown';
  const stByName = ST_NAME_PATTERN.test(name);
  const stateCode = asString(input, 'STATE_CODE');
  const stockStateCode = asString(input, 'STATE_CODE_STOCK');

  let listingStatus: StockListingStatus = 'unknown';
  let stStatus: StockStStatus = 'unknown';
  if (stateCode === '2' && stockStateCode === '4') {
    listingStatus = 'listed';
    stStatus = stByName ? 'unknown' : 'not_st';
  } else if (stateCode === '7' && stockStateCode === '8') {
    listingStatus = 'listed';
    stStatus = stByName ? 'st' : 'unknown';
  } else if (stateCode === '3' && stockStateCode === '6') {
    listingStatus = 'delisted';
    stStatus = 'unknown';
  }

  const listingDate = normalizeSseDate(asString(input, 'LIST_DATE'));
  const requestParams = Object.freeze({ ...context.requestParams });

  return Object.freeze({
    assetType: 'stock',
    exchange: 'SSE',
    code,
    name,
    board,
    listingDate,
    listingStatus,
    stStatus,
    delistingPeriod: 'unknown',
    suspensionStatus: 'unknown',
    statusEvidence: Object.freeze({
      listingStatus: { field: 'STATE_CODE/STATE_CODE_STOCK', value: `${stateCode || '-'}/${stockStateCode || '-'}` },
      stStatus: { field: 'STATE_CODE/STATE_CODE_STOCK+COMPANY_ABBR(conflict_only)', value: `${stateCode || '-'}|${stByName ? 'st_prefix' : 'no_prefix'}` },
      delistingPeriod: null,
      suspensionStatus: null,
    }),
    sourceEvidence: Object.freeze({
      exchange: 'SSE',
      endpoint: SSE_STOCK_API_URL,
      queryId: SSE_STOCK_QUERY.sqlId,
      requestParams,
      requestedAt: context.requestedAt,
      responseSnapshotDate: context.responseSnapshotDate,
    }),
    raw: Object.freeze({ ...input }),
  });
}

/**
 * 将上交所当日停牌官方列表成员资格合并进已规范化的上市 A 股行。
 * 未提供停牌上下文或非上市状态行保持 suspensionStatus='unknown'，不猜测。
 */
export function applySseSuspensionStatus<T extends OfficialStockListing>(
  listing: T,
  suspension: SseSuspensionContext,
): T {
  if (listing.listingStatus !== 'listed') return listing;
  const suspended = suspension.suspendedCodes.has(listing.code);
  return Object.freeze({
    ...listing,
    suspensionStatus: suspended ? 'suspended' : 'trading',
    statusEvidence: Object.freeze({
      ...listing.statusEvidence,
      suspensionStatus: {
        field: SSE_SUSPENSION_QUERY.sqlId,
        value: `${suspension.queryDate}:${suspended ? 'in_suspension_list' : 'not_in_suspension_list'}`,
      },
    }),
  }) as T;
}

/**
 * 规范化深交所 1110 A股列表行。
 * listingStatus 由「A股列表」成员资格得出；ST 与退市整理期状态只取深交所风险警示板官方报表
 * （CATALOGID=fxjsb，tab1 风险警示股票 / tab2 退市整理股票）的代码成员资格：
 *   在 tab1 → st；在 tab2 → delistingPeriod=yes 且 st 仅按 tab1 成员资格（不按简称推断）；
 *   两者皆非 → not_st / delistingPeriod=no。
 * 若未提供官方列表上下文（缺失字段）→ stStatus/delistingPeriod 保持 UNKNOWN，禁止按简称推断。
 * 停牌在该所无结构化官方字段，保持 UNKNOWN。
 */
export function normalizeSzseStockRow(
  input: Readonly<Record<string, unknown>>,
  context: StockRowNormalizationContext,
): OfficialStockListing {
  const code = asString(input, 'agdm');
  assertExchangeCode('SZSE', code, SZSE_CODE_PATTERN);

  const nameHtml = asString(input, 'agjc');
  if (!nameHtml) {
    throw new StockUniverseError('INVALID_ROW', `SZSE 股票简称缺失: ${code}`, { exchange: 'SZSE', code });
  }
  const name = underlineText(nameHtml, 'SZSE stock name');

  const boardValue = asString(input, 'bk');
  const board: StockBoard = boardValue === '主板' ? 'main' : boardValue === '创业板' ? 'chinext' : 'unknown';
  const listingDate = normalizeSzseDate(asString(input, 'agssrq'));
  const requestParams = Object.freeze({ ...context.requestParams });

  const status = context.szseStatus;
  let stStatus: StockStStatus = 'unknown';
  let delistingPeriod: StockDelistingPeriodStatus = 'unknown';
  let stEvidence: OfficialStockStatusEvidence['stStatus'] = null;
  let delistingEvidence: OfficialStockStatusEvidence['delistingPeriod'] = null;
  if (status) {
    const inRiskWarning = status.riskWarningCodes.has(code);
    const inDelistingPeriod = status.delistingPeriodCodes.has(code);
    delistingPeriod = inDelistingPeriod ? 'yes' : 'no';
    delistingEvidence = {
      field: SZSE_DELISTING_PERIOD_QUERY_ID,
      value: inDelistingPeriod ? 'in_list' : 'not_in_list',
    };
    if (inDelistingPeriod) {
      // 退市整理股票与风险警示股票是风险警示板上互斥的官方分类；未列于 tab1 时不推断 not_st。
      stStatus = inRiskWarning ? 'st' : 'unknown';
      stEvidence = {
        field: SZSE_RISK_WARNING_QUERY_ID,
        value: inRiskWarning ? 'in_list' : 'not_in_list_unverified_for_delisting_period',
      };
    } else {
      stStatus = inRiskWarning ? 'st' : 'not_st';
      stEvidence = {
        field: SZSE_RISK_WARNING_QUERY_ID,
        value: inRiskWarning ? 'in_list' : 'not_in_list',
      };
    }
  }

  return Object.freeze({
    assetType: 'stock',
    exchange: 'SZSE',
    code,
    name,
    board,
    listingDate,
    listingStatus: 'listed',
    stStatus,
    delistingPeriod,
    suspensionStatus: 'unknown',
    statusEvidence: Object.freeze({
      listingStatus: { field: 'CATALOGID=1110&TABKEY=tab1(A股列表) membership', value: context.responseSnapshotDate ?? 'listed' },
      stStatus: stEvidence,
      delistingPeriod: delistingEvidence,
      suspensionStatus: null,
    }),
    sourceEvidence: Object.freeze({
      exchange: 'SZSE',
      endpoint: SZSE_STOCK_API_URL,
      queryId: 'CATALOGID=1110&TABKEY=tab1',
      requestParams,
      requestedAt: context.requestedAt,
      responseSnapshotDate: context.responseSnapshotDate,
    }),
    raw: Object.freeze({ ...input }),
  });
}

export interface OfficialStockSourceSnapshot {
  exchange: StockExchange;
  endpoint: string;
  queryId: string;
  requestedAt: string;
  snapshotDate: string | null;
  pageSize: number;
  pageCount: number;
  /** 官方分页 total（SSE 含 B 股行与已退市行；SZSE 为 A 股列表总数）。 */
  total: number;
  /** 官方页实际读取总行数，必须等于 total。 */
  fetchedRowCount: number;
  /** 非 A 股行（SSE 主板 B 股）显式计数后排除，不参与 A 股池。 */
  excludedNonAShareRowCount: number;
  rows: readonly OfficialStockListing[];
}

export interface OfficialStockUniverseSnapshot {
  schemaVersion: 1;
  fetchedAt: string;
  sse: OfficialStockSourceSnapshot;
  szse: OfficialStockSourceSnapshot;
  rows: readonly OfficialStockListing[];
  exchangeCoverage: typeof STOCK_EXCHANGE_COVERAGE;
  technicalScreening: typeof STOCK_TECHNICAL_SCREENING_GATE;
}

export interface StockUniverseFilterPolicy {
  /** 排除官方确认的 ST/*ST 股票。 */
  excludeSt: boolean;
  /** 排除进入退市整理期的股票；仅深交所官方风险警示板 tab2 可核验，其他保持 UNKNOWN 默认保留。 */
  excludeDelistingPeriod: boolean;
  /** 排除停牌股票；仅上交所官方停复牌接口当日列表可核验，深交所保持 UNKNOWN 默认保留。 */
  excludeSuspended: boolean;
  /** 排除已终止上市（delisted）股票。 */
  excludeDelisted: boolean;
  /** 排除近 N 个自然日内上市的股票；0 表示不过滤。 */
  excludeNewListingsWithinDays: number;
  /** 新股过滤的 as-of 日期（YYYY-MM-DD）；窗口大于 0 时必填。 */
  asOf: string | null;
  /** 严格模式：任一启用字段为 UNKNOWN 也排除（默认 false，UNKNOWN 不猜测、不冒充正常）。 */
  excludeUnknownStatuses: boolean;
}

export const DEFAULT_STOCK_UNIVERSE_FILTER_POLICY: Readonly<StockUniverseFilterPolicy> = Object.freeze({
  excludeSt: true,
  excludeDelistingPeriod: true,
  excludeSuspended: true,
  excludeDelisted: true,
  excludeNewListingsWithinDays: 0,
  asOf: null,
  excludeUnknownStatuses: false,
});

export type StockExclusionReason =
  | 'st'
  | 'delisting_period'
  | 'suspended'
  | 'not_listed'
  | 'new_listing'
  | 'listing_date_unknown'
  | 'st_status_unknown'
  | 'delisting_period_status_unknown'
  | 'suspended_status_unknown'
  | 'listing_status_unknown';

export interface StockUniverseExclusion {
  exchange: StockExchange;
  code: string;
  name: string;
  reasons: readonly StockExclusionReason[];
}

export interface StockUniverseSelection<T extends OfficialStockListing> {
  included: readonly T[];
  excluded: readonly StockUniverseExclusion[];
  unknownStatusCounts: {
    stStatus: number;
    delistingPeriod: number;
    suspensionStatus: number;
    listingStatus: number;
  };
  policy: Readonly<StockUniverseFilterPolicy>;
}

const DAY_MS = 86_400_000;

function resolveFilterPolicy(policy: Partial<StockUniverseFilterPolicy>): Readonly<StockUniverseFilterPolicy> {
  const resolved: StockUniverseFilterPolicy = {
    ...DEFAULT_STOCK_UNIVERSE_FILTER_POLICY,
    ...policy,
  };
  if (!Number.isInteger(resolved.excludeNewListingsWithinDays) || resolved.excludeNewListingsWithinDays < 0) {
    throw new StockUniverseError('INVALID_FILTER', 'excludeNewListingsWithinDays 必须为非负整数', {
      excludeNewListingsWithinDays: resolved.excludeNewListingsWithinDays,
    });
  }
  if (resolved.asOf !== null && !isValidCalendarDate(resolved.asOf)) {
    throw new StockUniverseError('INVALID_FILTER', `asOf 必须为有效 YYYY-MM-DD 日期: ${resolved.asOf}`, {
      asOf: resolved.asOf,
    });
  }
  if (resolved.excludeNewListingsWithinDays > 0 && resolved.asOf === null) {
    throw new StockUniverseError('INVALID_FILTER', '启用新股过滤时必须提供 asOf', {
      excludeNewListingsWithinDays: resolved.excludeNewListingsWithinDays,
    });
  }
  return Object.freeze(resolved);
}

/**
 * 按显式策略过滤股票池。每条被排除记录都带原因，不静默丢弃；
 * UNKNOWN 状态默认保留但计入 unknownStatusCounts，可由 excludeUnknownStatuses 严格排除。
 */
export function filterStockUniverse<T extends OfficialStockListing>(
  rows: readonly T[],
  policy: Partial<StockUniverseFilterPolicy> = {},
): StockUniverseSelection<T> {
  const resolved = resolveFilterPolicy(policy);
  const included: T[] = [];
  const excluded: StockUniverseExclusion[] = [];
  const unknownStatusCounts = { stStatus: 0, delistingPeriod: 0, suspensionStatus: 0, listingStatus: 0 };
  const cutoffMs = resolved.excludeNewListingsWithinDays > 0 && resolved.asOf
    ? Date.parse(`${resolved.asOf}T00:00:00.000Z`) - resolved.excludeNewListingsWithinDays * DAY_MS
    : null;

  for (const row of rows) {
    if (row.stStatus === 'unknown') unknownStatusCounts.stStatus += 1;
    if (row.delistingPeriod === 'unknown') unknownStatusCounts.delistingPeriod += 1;
    if (row.suspensionStatus === 'unknown') unknownStatusCounts.suspensionStatus += 1;
    if (row.listingStatus === 'unknown') unknownStatusCounts.listingStatus += 1;

    const reasons: StockExclusionReason[] = [];
    if (resolved.excludeSt && row.stStatus === 'st') reasons.push('st');
    if (resolved.excludeDelistingPeriod && row.delistingPeriod === 'yes') reasons.push('delisting_period');
    if (resolved.excludeSuspended && row.suspensionStatus === 'suspended') reasons.push('suspended');
    if (resolved.excludeDelisted && row.listingStatus === 'delisted') reasons.push('not_listed');
    if (cutoffMs !== null) {
      if (row.listingDate === null) {
        reasons.push('listing_date_unknown');
      } else {
        const listedMs = Date.parse(`${row.listingDate}T00:00:00.000Z`);
        if (listedMs > cutoffMs) reasons.push('new_listing');
      }
    }
    if (resolved.excludeUnknownStatuses) {
      if (row.stStatus === 'unknown') reasons.push('st_status_unknown');
      if (row.delistingPeriod === 'unknown') reasons.push('delisting_period_status_unknown');
      if (row.suspensionStatus === 'unknown') reasons.push('suspended_status_unknown');
      if (row.listingStatus === 'unknown') reasons.push('listing_status_unknown');
    }

    if (reasons.length === 0) {
      included.push(row);
    } else {
      excluded.push(Object.freeze({
        exchange: row.exchange,
        code: row.code,
        name: row.name,
        reasons: Object.freeze(reasons),
      }));
    }
  }

  return Object.freeze({
    included: Object.freeze(included),
    excluded: Object.freeze(excluded),
    unknownStatusCounts: Object.freeze(unknownStatusCounts),
    policy: resolved,
  });
}
