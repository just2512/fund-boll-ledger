import { resolveOfficialEtfClassification } from './official-classification';

export type OfficialEtfExchange = 'SSE' | 'SZSE';
export type OfficialEtfStyle = 'active' | 'passive' | 'unknown';

export const SSE_ETF_API_URL = 'https://query.sse.com.cn/commonSoaQuery.do';
export const SSE_ETF_LIST_PAGE = 'https://www.sse.com.cn/assortment/fund/etf/list/';
export const SSE_ETF_SCRIPT_URL = 'https://www.sse.com.cn/xhtml/home/2021public/querySearch/search_fund_2021.js';
export const SSE_ETF_SUBCLASS_CODES = [
  '01', '02', '03', '04', '06', '08', '09', '31', '32', '33', '34', '35', '36', '37', '38',
] as const;
/** subClass=05 and 07 are the exchange-defined currency-ETF categories; both are opt-in, not in the default universe. */
export const SSE_ETF_CURRENCY_SUBCLASS_CODES = ['05', '07'] as const;
export const SSE_ETF_QUERY = {
  sqlId: 'FUND_LIST',
  fundType: '00',
  subClass: SSE_ETF_SUBCLASS_CODES.join(','),
} as const;
export const SSE_ETF_CURRENCY_QUERY = {
  sqlId: 'FUND_LIST',
  fundType: '00',
  subClass: SSE_ETF_CURRENCY_SUBCLASS_CODES.join(','),
} as const;
export const SSE_ETF_QUERY_WITH_CURRENCY = {
  ...SSE_ETF_QUERY,
  subClass: [...SSE_ETF_SUBCLASS_CODES, ...SSE_ETF_CURRENCY_SUBCLASS_CODES].join(','),
} as const;

export const SZSE_ETF_API_URL = 'https://fund.szse.cn/api/report/ShowReport/data';
export const SZSE_ETF_LIST_PAGE = 'https://fund.szse.cn/marketdata/etf/';
export const SZSE_ETF_QUERY = {
  SHOWTYPE: 'JSON',
  CATALOGID: '1000_lf',
  TABKEY: 'tab1',
  selectJjlb: 'ETF',
} as const;

/**
 * SZSE 官方指数代码补充报表。与主名单 1000_lf 是两个独立分页报表：
 * fund_etf 提供 nhzs（拟合指数），但不含 1000_lf 的 jjlb / tzlb / ssrq / jjjcurl，
 * 因此只作为 indexCode / indexName 的补充源，绝不替代主名单。
 * 页大小由报表固定为 10，不可调整。
 */
export const SZSE_ETF_INDEX_SUPPLEMENT_QUERY = {
  SHOWTYPE: 'JSON',
  CATALOGID: 'fund_etf',
  TABKEY: 'tab1',
} as const;

export interface OfficialEtfSourceEvidence {
  endpoint: string;
  queryId: string;
  requestParams: Readonly<Record<string, string>>;
  requestedAt: string | null;
  responseSnapshotDate: string | null;
}

export interface OfficialEtfListing {
  assetType: 'etf';
  exchange: OfficialEtfExchange;
  code: string;
  shortName: string;
  fullName: string | null;
  listingDate: string | null;
  managerCompany: string | null;
  fundManager: string | null;
  trusteeName: string | null;
  categoryCode: string | null;
  categoryLabel: string | null;
  etfStyle: OfficialEtfStyle;
  benchmark: {
    indexCode: string | null;
    indexName: string | null;
    provider: null;
    methodologyVersion: null;
    returnType: null;
    currency: null;
    fxHedged: null;
  };
  currencyCategory: 'money_market' | 'unknown';
  assetClass: 'stock' | 'bond' | 'commodity' | 'money' | 'other' | 'unknown';
  marketScope: 'domestic' | 'cross_border' | 'unknown';
  classificationSource: { exchange: OfficialEtfExchange; field: 'subClass' | 'tzlb'; value: string; referenceUrl: string };
  listingStatus: 'unknown';
  strategyType: null;
  replicationMethod: null;
  currentScaleText: string | null;
  navDetailParameter: string | null;
  sourceEvidence: OfficialEtfSourceEvidence;
  raw: Readonly<Record<string, unknown>>;
}

export interface OfficialEtfPage<T> {
  pageNo: number;
  pageSize: number;
  pageCount: number;
  total: number;
  snapshotDate: string | null;
  rows: T[];
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function asString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
}

function requiredString(record: Record<string, unknown>, key: string): string {
  const value = asString(record, key);
  if (!value) throw new Error(`Missing required field: ${key}`);
  return value;
}

function positiveInteger(value: unknown, label: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) throw new Error(`Invalid ${label}`);
  return parsed;
}

function isValidCalendarDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function normalizeSseDate(value: string): string | null {
  if (!value) return null;
  if (!/^\d{8}$/.test(value)) throw new Error('Invalid SSE listingDate');
  const normalized = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
  if (!isValidCalendarDate(normalized)) throw new Error('Invalid SSE listingDate');
  return normalized;
}
function normalizeSzseDate(value: string): string | null {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !isValidCalendarDate(value)) throw new Error('Invalid SZSE listing date');
  return value;
}
function validatePageBounds(pageNo: number, pageSize: number, pageCount: number, total: number, rowCount: number, label: string): void {
  if (pageNo > pageCount) throw new Error(`${label} pageNo exceeds pageCount`);
  if (pageCount !== Math.ceil(total / pageSize)) throw new Error(`${label} pageCount does not match total/pageSize`);
  const expectedRows = Math.min(pageSize, total - (pageNo - 1) * pageSize);
  if (rowCount !== expectedRows) throw new Error(`${label} row count does not match page metadata`);
}

export function parseSseJsonpResponse(text: string, expectedCallback?: string): Record<string, unknown> {
  const match = text.trim().match(/^([A-Za-z_$][\w$]*)\s*\(([\s\S]*)\)\s*;?$/);
  if (!match) throw new Error('Invalid SSE JSONP envelope');
  if (expectedCallback && match[1] !== expectedCallback) {
    throw new Error(`Unexpected SSE JSONP callback: ${match[1]}`);
  }
  return asRecord(JSON.parse(match[2]), 'SSE JSONP payload');
}

export function parseSseEtfPage(text: string, expectedCallback?: string): OfficialEtfPage<Record<string, unknown>> {
  const payload = parseSseJsonpResponse(text, expectedCallback);
  const pageHelp = asRecord(payload.pageHelp, 'SSE pageHelp');
  const rows = pageHelp.data;
  if (!Array.isArray(rows)) throw new Error('SSE pageHelp.data must be an array');
  const pageNo = positiveInteger(pageHelp.pageNo, 'SSE pageNo');
  const pageSize = positiveInteger(pageHelp.pageSize, 'SSE pageSize');
  const pageCount = positiveInteger(pageHelp.pageCount, 'SSE pageCount');
  const total = positiveInteger(pageHelp.total, 'SSE total');
  const parsedRows = rows.map((row) => asRecord(row, 'SSE ETF row'));
  validatePageBounds(pageNo, pageSize, pageCount, total, parsedRows.length, 'SSE');
  return { pageNo, pageSize, pageCount, total, snapshotDate: null, rows: parsedRows };
}

export function parseSzseEtfPage(payload: unknown): OfficialEtfPage<Record<string, unknown>> {
  if (!Array.isArray(payload) || payload.length < 1) throw new Error('Invalid SZSE report envelope');
  const table = asRecord(payload[0], 'SZSE report table');
  const metadata = asRecord(table.metadata, 'SZSE metadata');
  if (!Array.isArray(table.data)) throw new Error('SZSE data must be an array');
  const pageNo = positiveInteger(metadata.pageno, 'SZSE pageNo');
  const pageSize = positiveInteger(metadata.pagesize, 'SZSE pageSize');
  const pageCount = positiveInteger(metadata.pagecount, 'SZSE pageCount');
  const total = positiveInteger(metadata.recordcount, 'SZSE recordCount');
  const rows = table.data.map((row) => asRecord(row, 'SZSE ETF row'));
  validatePageBounds(pageNo, pageSize, pageCount, total, rows.length, 'SZSE');
  return { pageNo, pageSize, pageCount, total, snapshotDate: asString(metadata, 'subname') || null, rows };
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

function htmlText(value: string): string {
  return decodeHtmlEntities(value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
}

function underlinedText(value: string, label: string): string {
  const match = value.match(/<u\b[^>]*>([\s\S]*?)<\/u>/i);
  if (!match) throw new Error(`Missing underlined ${label}`);
  const result = htmlText(match[1]);
  if (!result) throw new Error(`Empty underlined ${label}`);
  return result;
}

function anchorParameter(value: string): string | null {
  const match = value.match(/\ba-param=(['"])(.*?)\1/i);
  return match ? decodeHtmlEntities(match[2]) : null;
}

export function normalizeSseEtfRow(
  input: Record<string, unknown>,
  requestedAt: string | null = null,
  requestParams: Readonly<Record<string, string>> = SSE_ETF_QUERY,
): OfficialEtfListing {
  const code = requiredString(input, 'fundCode');
  if (!/^\d{6}$/.test(code)) throw new Error(`Invalid SSE ETF code: ${code}`);
  if (asString(input, 'fundType') !== '00') throw new Error(`Unexpected SSE fundType for ${code}`);
  const shortName = asString(input, 'fundAbbr') || requiredString(input, 'secNameFull');
  const fullName = asString(input, 'secNameFull') || null;
  const styleValue = asString(input, 'etfApType');
  const etfStyle: OfficialEtfStyle = styleValue === '0' ? 'passive' : styleValue === '1' ? 'active' : 'unknown';
  const categoryCode = asString(input, 'subClass') || null;
  return {
    assetType: 'etf',
    exchange: 'SSE',
    code,
    shortName,
    fullName,
    listingDate: normalizeSseDate(asString(input, 'listingDate')),
    managerCompany: asString(input, 'companyName') || null,
    fundManager: asString(input, 'fundManager') || null,
    trusteeName: asString(input, 'TRUSTEE_NAME') || null,
    categoryCode,
    categoryLabel: null,
    etfStyle,
    benchmark: {
      indexCode: asString(input, 'INDEX_CODE') || null,
      indexName: asString(input, 'INDEX_NAME') || null,
      provider: null,
      methodologyVersion: null,
      returnType: null,
      currency: null,
      fxHedged: null,
    },
    ...resolveOfficialEtfClassification('SSE', categoryCode, null),
    currencyCategory: categoryCode === '05' || categoryCode === '07' ? 'money_market' : 'unknown',
    listingStatus: 'unknown',
    strategyType: null,
    replicationMethod: null,
    currentScaleText: null,
    navDetailParameter: null,
    sourceEvidence: {
      endpoint: SSE_ETF_API_URL,
      queryId: 'FUND_LIST',
      requestParams: { ...requestParams },
      requestedAt,
      responseSnapshotDate: null,
    },
    raw: input,
  };
}

/** 从 SZSE 报表行的 sys_key 锚文本中提取六位 ETF 代码；主名单与补充报表共用同一形态。 */
export function extractSzseEtfCode(input: Record<string, unknown>): string {
  const code = underlinedText(requiredString(input, 'sys_key'), 'SZSE code');
  if (!/^\d{6}$/.test(code)) throw new Error(`Invalid SZSE ETF code: ${code}`);
  return code;
}

export function normalizeSzseEtfRow(
  input: Record<string, unknown>,
  requestedAt: string | null = null,
  responseSnapshotDate: string | null = null,
  requestParams: Readonly<Record<string, string>> = SZSE_ETF_QUERY,
): OfficialEtfListing {
  if (asString(input, 'jjlb') !== 'ETF') throw new Error('Unexpected SZSE fund category');
  const code = extractSzseEtfCode(input);
  const shortName = underlinedText(requiredString(input, 'jjjcurl'), 'SZSE name');
  const scaleHtml = asString(input, 'dqgm');
  const navHtml = asString(input, 'zxjjjz');
  const categoryLabel = asString(input, 'tzlb') || null;
  return {
    assetType: 'etf',
    exchange: 'SZSE',
    code,
    shortName,
    fullName: null,
    listingDate: normalizeSzseDate(asString(input, 'ssrq')),
    managerCompany: asString(input, 'glrmc') || null,
    fundManager: null,
    trusteeName: null,
    categoryCode: null,
    categoryLabel,
    etfStyle: 'unknown',
    benchmark: {
      indexCode: null,
      indexName: null,
      provider: null,
      methodologyVersion: null,
      returnType: null,
      currency: null,
      fxHedged: null,
    },
    ...resolveOfficialEtfClassification('SZSE', null, categoryLabel),
    currencyCategory: categoryLabel === '货币市场基金' ? 'money_market' : 'unknown',
    listingStatus: 'unknown',
    strategyType: null,
    replicationMethod: null,
    currentScaleText: scaleHtml ? htmlText(scaleHtml) : null,
    // This is a link parameter, not a NAV value. Keep it separate and do not parse it as NAV.
    navDetailParameter: navHtml ? anchorParameter(navHtml) : null,
    sourceEvidence: {
      endpoint: SZSE_ETF_API_URL,
      queryId: 'CATALOGID=1000_lf',
      requestParams: { ...requestParams },
      requestedAt,
      responseSnapshotDate,
    },
    raw: input,
  };
}

export interface CodeNameRow {
  code: string;
  name?: string;
}

export interface OfficialUniverseDiff<TOfficial extends CodeNameRow, TEastmoney extends CodeNameRow> {
  officialOnly: TOfficial[];
  eastmoneyOnly: TEastmoney[];
  common: Array<{ code: string; official: TOfficial; eastmoney: TEastmoney }>;
  duplicateOfficialCodes: string[];
  duplicateEastmoneyCodes: string[];
}

function indexByCode<T extends CodeNameRow>(rows: readonly T[]): { map: Map<string, T>; duplicates: string[] } {
  const map = new Map<string, T>();
  const duplicates = new Set<string>();
  for (const row of rows) {
    if (!/^\d{6}$/.test(row.code)) throw new Error(`Invalid ETF code in comparison: ${row.code}`);
    if (map.has(row.code)) duplicates.add(row.code);
    else map.set(row.code, row);
  }
  return { map, duplicates: [...duplicates].sort() };
}

export function compareOfficialAndEastmoney<TOfficial extends CodeNameRow, TEastmoney extends CodeNameRow>(
  officialRows: readonly TOfficial[],
  eastmoneyRows: readonly TEastmoney[],
): OfficialUniverseDiff<TOfficial, TEastmoney> {
  const official = indexByCode(officialRows);
  const eastmoney = indexByCode(eastmoneyRows);
  const common: OfficialUniverseDiff<TOfficial, TEastmoney>['common'] = [];
  const officialOnly: TOfficial[] = [];
  for (const [code, row] of official.map) {
    const counterpart = eastmoney.map.get(code);
    if (counterpart) common.push({ code, official: row, eastmoney: counterpart });
    else officialOnly.push(row);
  }
  const eastmoneyOnly = [...eastmoney.map].filter(([code]) => !official.map.has(code)).map(([, row]) => row);
  return {
    officialOnly: officialOnly.sort((a, b) => a.code.localeCompare(b.code)),
    eastmoneyOnly: eastmoneyOnly.sort((a, b) => a.code.localeCompare(b.code)),
    common: common.sort((a, b) => a.code.localeCompare(b.code)),
    duplicateOfficialCodes: official.duplicates,
    duplicateEastmoneyCodes: eastmoney.duplicates,
  };
}

export function findCrossExchangeDuplicates(rows: readonly OfficialEtfListing[]): string[] {
  const exchanges = new Map<string, Set<OfficialEtfExchange>>();
  for (const row of rows) {
    const seen = exchanges.get(row.code) ?? new Set<OfficialEtfExchange>();
    seen.add(row.exchange);
    exchanges.set(row.code, seen);
  }
  return [...exchanges].filter(([, seen]) => seen.size > 1).map(([code]) => code).sort();
}
