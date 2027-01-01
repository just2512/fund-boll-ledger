/** P9 同指数 ETF 产品比较 —— 同口径指数水平序列数据源。
 *
 * 输出 `LevelPoint[]`（指数收盘水平，日期严格升序）与可追溯元数据（来源 URL / 代码 /
 * 收益口径 / 抓取时间）。只使用已验证的「发布机构 + 指数代码 + 收益口径 → 序列代码/行情标识」
 * 映射；未验证的代码、收益口径或映射一律返回显式失败（MISSING），不猜 secid、不把价格指数
 * 冒充总收益指数、不前填、不伪造序列。
 *
 * 已验证来源（2026-12-30 实测）：
 * 1. 东方财富 push2his `api/qt/stock/kline/get`（f51 date, f53 close）：生产 Tauri 走
 *    eastmoney-request 的 native IPv4 路径；本次沙盒无法直连该路径，仍按既有 adapter 格式实现。
 * 2. 腾讯 `web.ifzq.gtimg.cn/appstock/app/fqkline/get`（day[][0]=date, [][2]=close）：
 *    实测 sh000300 / sz399006 HTTP 200 日线（价格指数）。
 * 3. 中证指数官网 `csindex-home/perf/index-perf`：实测 000300（价格）、H00300（全收益）、
 *    N00300（净收益）HTTP 200 日线；全收益/净收益代码映射来自
 *    docs/evidence/p5-index-provider（000300 的 H/N 变体经官方 basic-info 与衍生指数清单核验）；
 *    CSI/950580 价格序列仅走 CSIndex `indexCode=950580`（CSIndex-only，2027-01-01 真实验证）。
 * 4. 国证指数官网 `market/market/getIndexDailyData`：实测 399606（创业板全收益，创业板R /
 *    ChiNext TRI）HTTP 200 日线（2026-12-30 实测 2026-11-26..2026-12-29 共 24 行、全历史 4029 行）；
 *    399006 为创业板价格指数，全收益映射 399606 来自国证官方编制方案。该接口对 399606 返回
 *    `data.item` 列名 + `data.data` 行数组；timestamp 为 UTC+8 交易日午夜毫秒 epoch，需 +8h 再取日期。
 *    2027-01-01 实测全历史查询偶发把同一份 4030 行日线原样拼接两次（8060 行，前半与后半逐行相等），
 *    解析器仅折叠这种完全重复，其余重复/乱序仍整条拒绝。
 *
 * 请求经现有 fetchWithTransientRetry → fetchWithTauriTransport（eastmoney-request.ts），
 * 不新增依赖；支持外部 AbortSignal 立即取消与超时；每个 source 尝试使用独立、有界的超时
 * signal，超时/网络失败可在剩余总预算内重试已核实 source 或切换下一已核实来源，全部失败
 * 返回明确错误。成功 metadata 记录实际 HTTP 状态、原始响应字节数与 SHA-256（来自真实读取
 * 的响应字节，失败不产出 metadata，不伪造来源证据）。
 */

import { isIsoDate } from '../iso-date';
import { fetchWithTransientRetry } from './eastmoney-request';
import type { IndexReturnType, LevelPoint } from './product-compare';

export type { IndexReturnType } from './product-compare';

/** 单次 source 尝试的超时上限（ms）：每次尝试独立计时，不共享一个被永久中止的 signal。 */
export const INDEX_LEVEL_TIMEOUT_MS = 45_000;
/** 整次 fetchIndexLevels 的总时间预算（ms）；跨所有 source 与重试，耗尽后不再发起新尝试。 */
export const INDEX_LEVEL_TOTAL_TIMEOUT_MS = 120_000;
/** 每个已核实 source 的最大尝试轮数（默认 2）：单次慢响应超时后可在总预算内用新 signal 重试。 */
export const INDEX_LEVEL_MAX_ATTEMPTS = 3;
export const INDEX_CODE_RE = /^(?:[A-Z][0-9]{5}|[0-9]{6})$/;
export const INDEX_RETURN_TYPES: readonly IndexReturnType[] = Object.freeze([
  'price_return',
  'total_return',
  'net_total_return',
]);

export type IndexLevelSourceId = 'eastmoney' | 'tencent' | 'csindex' | 'cnindex';

export interface IndexLevelRequest {
  readonly indexProvider: string;
  readonly indexCode: string;
  readonly returnType: IndexReturnType;
}

export interface IndexLevelMetadata {
  readonly indexProvider: string;
  readonly indexCode: string;
  /** 实际取数的指数序列代码（例如 000300 的 total_return 为 H00300）。 */
  readonly seriesCode: string;
  readonly returnType: IndexReturnType;
  readonly sourceId: IndexLevelSourceId;
  readonly url: string;
  /** 实际响应的 HTTP 状态码（仅在 2xx 成功响应上产生）。 */
  readonly httpStatus: number;
  /** 实际读取的原始响应字节数（解码前的 UTF-8 字节长度）。 */
  readonly responseBytes: number;
  /** 实际读取的原始响应字节 SHA-256（小写十六进制，64 位）。 */
  readonly responseSha256: string;
  readonly fetchedAt: string;
}

export interface IndexLevelSuccess {
  readonly ok: true;
  readonly series: readonly LevelPoint[];
  readonly metadata: IndexLevelMetadata;
}

export interface IndexLevelFailure {
  readonly ok: false;
  readonly code: string;
  readonly error: string;
}

export type IndexLevelResult = IndexLevelSuccess | IndexLevelFailure;

export interface IndexSourceTarget {
  readonly sourceId: IndexLevelSourceId;
  readonly url: string;
  readonly parse: (payload: unknown) => readonly LevelPoint[];
}

export interface ResolvedIndexTarget {
  readonly indexProvider: string;
  readonly indexCode: string;
  readonly returnType: IndexReturnType;
  readonly seriesCode: string;
  readonly sources: readonly IndexSourceTarget[];
}

export type IndexTargetResolution =
  | { readonly ok: true; readonly target: ResolvedIndexTarget }
  | IndexLevelFailure;

/** 价格指数来源字段：至少提供一个真实已核实来源（东方财富 / 腾讯 / 中证），空映射在类型层不允许。 */
type PriceReturnSourceFields =
  | { readonly eastmoneySecid: string; readonly tencentSymbol?: string; readonly csindexCode?: string }
  | { readonly tencentSymbol: string; readonly eastmoneySecid?: string; readonly csindexCode?: string }
  | { readonly csindexCode: string; readonly eastmoneySecid?: string; readonly tencentSymbol?: string };

export type VerifiedPriceMapping = {
  readonly seriesCode: string;
} & PriceReturnSourceFields;

interface VerifiedIndexMapping {
  readonly indexProvider: string;
  readonly indexCode: string;
  /** 价格指数映射可选：仅核实了总收益/净收益序列的指数不提供，绝不猜测价格源。 */
  readonly priceReturn?: VerifiedPriceMapping;
  readonly totalReturn?: VerifiedReturnMapping;
  readonly netTotalReturn?: VerifiedReturnMapping;
}

/** 已核实的总收益/净收益序列映射；sourceId 指定唯一允许的数据源与解析器。 */
type VerifiedReturnMapping =
  | { readonly seriesCode: string; readonly sourceId: 'csindex'; readonly csindexCode: string }
  | { readonly seriesCode: string; readonly sourceId: 'cnindex'; readonly cnindexCode: string };

/** 仅列实测核验过的映射；未在此表的 provider/code 返回 MISSING，不做前缀猜测。 */
export const VERIFIED_INDEX_MAPPINGS: readonly VerifiedIndexMapping[] = Object.freeze([
  Object.freeze({
    indexProvider: 'CSI',
    indexCode: '000300',
    priceReturn: Object.freeze({
      seriesCode: '000300',
      eastmoneySecid: '1.000300',
      tencentSymbol: 'sh000300',
      csindexCode: '000300',
    }),
    totalReturn: Object.freeze({ seriesCode: 'H00300', sourceId: 'csindex' as const, csindexCode: 'H00300' }),
    netTotalReturn: Object.freeze({ seriesCode: 'N00300', sourceId: 'csindex' as const, csindexCode: 'N00300' }),
  }),
  Object.freeze({
    indexProvider: 'CSI',
    indexCode: '000016',
    priceReturn: Object.freeze({
      seriesCode: '000016',
      eastmoneySecid: '1.000016',
      tencentSymbol: 'sh000016',
      csindexCode: '000016',
    }),
    totalReturn: Object.freeze({ seriesCode: 'H00016', sourceId: 'csindex' as const, csindexCode: 'H00016' }),
    netTotalReturn: Object.freeze({ seriesCode: 'N00016', sourceId: 'csindex' as const, csindexCode: 'N00016' }),
  }),
  Object.freeze({
    indexProvider: 'CSI',
    indexCode: '000010',
    priceReturn: Object.freeze({
      seriesCode: '000010',
      eastmoneySecid: '1.000010',
      tencentSymbol: 'sh000010',
      csindexCode: '000010',
    }),
    totalReturn: Object.freeze({ seriesCode: 'H00010', sourceId: 'csindex' as const, csindexCode: 'H00010' }),
    netTotalReturn: Object.freeze({ seriesCode: 'N00010', sourceId: 'csindex' as const, csindexCode: 'N00010' }),
  }),
  Object.freeze({
    indexProvider: 'CSI',
    indexCode: '000688',
    priceReturn: Object.freeze({
      seriesCode: '000688',
      eastmoneySecid: '1.000688',
      tencentSymbol: 'sh000688',
      csindexCode: '000688',
    }),
    totalReturn: Object.freeze({ seriesCode: '000688CNY01', sourceId: 'csindex' as const, csindexCode: '000688CNY01' }),
    netTotalReturn: Object.freeze({ seriesCode: 'N00688', sourceId: 'csindex' as const, csindexCode: 'N00688' }),
  }),
  Object.freeze({
    indexProvider: 'CSI',
    indexCode: '000009',
    priceReturn: Object.freeze({
      seriesCode: '000009',
      eastmoneySecid: '1.000009',
      tencentSymbol: 'sh000009',
      csindexCode: '000009',
    }),
    totalReturn: Object.freeze({ seriesCode: 'H00009', sourceId: 'csindex' as const, csindexCode: 'H00009' }),
    netTotalReturn: Object.freeze({ seriesCode: 'N00009', sourceId: 'csindex' as const, csindexCode: 'N00009' }),
  }),
  Object.freeze({
    indexProvider: 'CSI',
    indexCode: '000021',
    priceReturn: Object.freeze({
      seriesCode: '000021',
      eastmoneySecid: '1.000021',
      tencentSymbol: 'sh000021',
      csindexCode: '000021',
    }),
    totalReturn: Object.freeze({ seriesCode: 'H00021', sourceId: 'csindex' as const, csindexCode: 'H00021' }),
  }),
  Object.freeze({
    indexProvider: 'CSI',
    indexCode: '950580',
    // 东方财富 1.950580 / 腾讯 sh950580 未核实；价格序列仅走中证官网已核实的 indexCode=950580。
    priceReturn: Object.freeze({
      seriesCode: '950580',
      csindexCode: '950580',
    }),
    totalReturn: Object.freeze({ seriesCode: '950580CNY010', sourceId: 'csindex' as const, csindexCode: '950580CNY010' }),
    netTotalReturn: Object.freeze({ seriesCode: '950580CNY020', sourceId: 'csindex' as const, csindexCode: '950580CNY020' }),
  }),
  Object.freeze({
    indexProvider: 'CNI',
    indexCode: '399006',
    priceReturn: Object.freeze({
      seriesCode: '399006',
      eastmoneySecid: '0.399006',
      tencentSymbol: 'sz399006',
    }),
    totalReturn: Object.freeze({ seriesCode: '399606', sourceId: 'cnindex' as const, cnindexCode: '399606' }),
  }),
]);

const EASTMONEY_KLINE_URL = 'https://push2his.eastmoney.com/api/qt/stock/kline/get';
const TENCENT_KLINE_URL = 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get';
const CSINDEX_PERF_URL = 'https://www.csindex.com.cn/csindex-home/perf/index-perf';
const CNINDEX_DAILY_URL = 'https://www.cnindex.com.cn/market/market/getIndexDailyData';
const CNINDEX_CHINA_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;
const EASTMONEY_UT = 'fa5fd1943c7b386f172d6893dbbd1d0c';
const TENCENT_HISTORY_LIMIT = 2000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function frozenSeries(rows: ReadonlyArray<{ date: string; value: number }>, label: string): readonly LevelPoint[] {
  if (rows.length < 2) throw new Error(`${label} 样本不足 2，无法构成水平序列`);
  const seen = new Set<string>();
  let previousDate = '';
  const out: LevelPoint[] = [];
  for (const row of rows) {
    if (typeof row.date !== 'string' || !isIsoDate(row.date)) {
      throw new Error(`${label} 日期非法：${String(row.date)}`);
    }
    if (seen.has(row.date)) throw new Error(`${label} 日期重复：${row.date}`);
    if (previousDate !== '' && row.date <= previousDate) {
      throw new Error(`${label} 日期非严格升序：${previousDate} → ${row.date}`);
    }
    if (typeof row.value !== 'number' || !Number.isFinite(row.value) || row.value <= 0) {
      throw new Error(`${label} ${row.date} 数值非法（需有限正数）`);
    }
    seen.add(row.date);
    previousDate = row.date;
    out.push(Object.freeze({ date: row.date, value: row.value }));
  }
  return Object.freeze(out);
}

/** 东方财富 push2his klines：f51 date、f53 close（字段序 date,open,close,high,low,...）。 */
export function parseEastmoneyIndexKlines(payload: unknown, expectedCode: string): readonly LevelPoint[] {
  if (!isRecord(payload)) throw new Error('东方财富指数响应不是对象');
  if (payload.rc !== undefined && payload.rc !== 0) {
    throw new Error(`东方财富指数响应 rc=${String(payload.rc)}`);
  }
  const data = payload.data;
  if (!isRecord(data)) throw new Error('东方财富指数响应缺少 data');
  if (typeof data.code !== 'string' || data.code.trim() !== expectedCode) {
    throw new Error(`东方财富指数代码不一致：期望 ${expectedCode}，响应 ${String(data.code)}`);
  }
  if (!Array.isArray(data.klines)) throw new Error('东方财富指数响应缺少 klines 数组');
  const rows = data.klines.map((entry, index) => {
    if (typeof entry !== 'string') throw new Error(`东方财富指数第 ${index + 1} 条不是文本`);
    const fields = entry.split(',');
    const date = fields[0]?.trim() ?? '';
    const closeText = fields[2]?.trim() ?? '';
    if (date === '' || closeText === '') {
      throw new Error(`东方财富指数第 ${index + 1} 条缺少日期或收盘价`);
    }
    const close = Number(closeText);
    if (!Number.isFinite(close) || close <= 0) {
      throw new Error(`东方财富指数 ${date} 收盘价非法`);
    }
    return { date, value: close };
  });
  return frozenSeries(rows, '东方财富指数');
}

/** 腾讯 ifzq 日线：data[symbol].day 每行为 [date, open, close, high, low, volume]。 */
export function parseTencentIndexKlines(payload: unknown, symbol: string): readonly LevelPoint[] {
  if (!isRecord(payload)) throw new Error('腾讯指数响应不是对象');
  if (payload.code !== 0) {
    throw new Error(`腾讯指数响应 code=${String(payload.code)}${typeof payload.msg === 'string' && payload.msg ? `（${payload.msg}）` : ''}`);
  }
  const data = payload.data;
  if (!isRecord(data)) throw new Error('腾讯指数响应缺少 data');
  const entry = data[symbol];
  if (!isRecord(entry)) throw new Error(`腾讯指数响应缺少代码 ${symbol}`);
  if (!Array.isArray(entry.day)) throw new Error(`腾讯指数 ${symbol} 缺少 day 日线数组`);
  const rows = entry.day.map((row, index) => {
    if (!Array.isArray(row) || row.length < 6) throw new Error(`腾讯指数 ${symbol} 第 ${index + 1} 条字段不足`);
    const date = typeof row[0] === 'string' ? row[0].trim() : '';
    const closeText = row[2];
    if (date === '' || closeText === null || closeText === undefined || closeText === '') {
      throw new Error(`腾讯指数 ${symbol} 第 ${index + 1} 条缺少日期或收盘价`);
    }
    const close = typeof closeText === 'number' ? closeText : Number(closeText);
    if (!Number.isFinite(close) || close <= 0) {
      throw new Error(`腾讯指数 ${symbol} ${date} 收盘价非法`);
    }
    return { date, value: close };
  });
  return frozenSeries(rows, '腾讯指数');
}

/** 中证指数官网 index-perf：tradeDate=YYYYMMDD、indexCode、close。 */
export function parseCsindexIndexPerf(payload: unknown, expectedCode: string): readonly LevelPoint[] {
  if (!isRecord(payload)) throw new Error('中证指数响应不是对象');
  if (String(payload.code) !== '200') {
    throw new Error(`中证指数响应 code=${String(payload.code)}${typeof payload.msg === 'string' && payload.msg ? `（${payload.msg}）` : ''}`);
  }
  if (!Array.isArray(payload.data)) throw new Error('中证指数响应缺少 data 数组');
  const rows = payload.data.map((item, index) => {
    if (!isRecord(item)) throw new Error(`中证指数第 ${index + 1} 条不是对象`);
    const tradeDate = item.tradeDate;
    if (typeof tradeDate !== 'string' || !/^\d{8}$/.test(tradeDate)) {
      throw new Error(`中证指数第 ${index + 1} 条 tradeDate 非法`);
    }
    const date = `${tradeDate.slice(0, 4)}-${tradeDate.slice(4, 6)}-${tradeDate.slice(6, 8)}`;
    const rowCode = item.indexCode;
    if (typeof rowCode !== 'string' || rowCode.trim().toUpperCase() !== expectedCode.toUpperCase()) {
      throw new Error(`中证指数代码不一致：期望 ${expectedCode}，响应 ${String(rowCode)}`);
    }
    const close = item.close;
    if (typeof close !== 'number' || !Number.isFinite(close) || close <= 0) {
      throw new Error(`中证指数 ${date} 收盘价非法`);
    }
    return { date, value: close };
  });
  return frozenSeries(rows, '中证指数');
}

function cnindexDate(timestamp: unknown, label: string): string {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) {
    throw new Error(`${label} timestamp 非法`);
  }
  const value = new Date(timestamp + CNINDEX_CHINA_UTC_OFFSET_MS);
  if (Number.isNaN(value.getTime())) throw new Error(`${label} timestamp 非法`);
  const date = value.toISOString().slice(0, 10);
  if (!isIsoDate(date)) throw new Error(`${label} 日期非法：${date}`);
  return date;
}

function isSameRow(a: unknown, b: unknown): boolean {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

/**
 * 国证 getIndexDailyData 对全历史查询（1990-01-01..2099-12-31）实测偶发把同一份完整日线
 * 原样拼接两次：HTTP 200、data.data 为 2N 行，前半 N 行与后半 N 行逐元素相等（2027-01-01 实测
 * 399606 在全量区间 8 次请求中 3 次返回 8060 行 = 4030 行原样重复）。仅当后半逐行与前半完全
 * 相同才折叠为一份；任何非完全重复（值不同、顺序不同、非对半）都保持原样交给重复日期校验拒绝。
 */
function collapseExactDoubledRows(rows: unknown[]): unknown[] {
  if (rows.length < 4 || rows.length % 2 !== 0) return rows;
  const half = rows.length / 2;
  for (let index = 0; index < half; index += 1) {
    if (!isSameRow(rows[index], rows[index + half])) return rows;
  }
  return rows.slice(0, half);
}

/** 国证指数官网 getIndexDailyData：data.item 定位 timestamp / close 列，timestamp 为 UTC+8 午夜毫秒。 */
export function parseCnindexIndexDaily(payload: unknown, expectedCode: string): readonly LevelPoint[] {
  if (!isRecord(payload)) throw new Error('国证指数响应不是对象');
  if (String(payload.code) !== '200') {
    throw new Error(`国证指数响应 code=${String(payload.code)}${typeof payload.message === 'string' && payload.message ? `（${payload.message}）` : ''}`);
  }
  const data = payload.data;
  if (!isRecord(data)) throw new Error('国证指数响应缺少 data');
  if (typeof data.indexCode !== 'string' || data.indexCode.trim() !== expectedCode) {
    throw new Error(`国证指数代码不一致：期望 ${expectedCode}，响应 ${String(data.indexCode)}`);
  }
  if (!Array.isArray(data.item)) throw new Error('国证指数响应缺少 item 列名数组');
  const items = data.item.map((name, index) => {
    if (typeof name !== 'string') throw new Error(`国证指数 item 第 ${index + 1} 列名非法`);
    return name.trim();
  });
  const timestampIndex = items.indexOf('timestamp');
  const closeIndex = items.indexOf('close');
  if (timestampIndex < 0 || closeIndex < 0) {
    throw new Error('国证指数响应 item 缺少 timestamp 或 close 列');
  }
  if (!Array.isArray(data.data)) throw new Error('国证指数响应缺少 data 行数组');
  if (data.data.length === 0) throw new Error('国证指数响应 data 为空');
  const sourceRows = collapseExactDoubledRows(data.data);
  const requiredLength = Math.max(timestampIndex, closeIndex) + 1;
  const rows = sourceRows.map((row, index) => {
    if (!Array.isArray(row)) throw new Error(`国证指数第 ${index + 1} 条不是数组`);
    if (row.length < requiredLength) throw new Error(`国证指数第 ${index + 1} 条字段不足`);
    const date = cnindexDate(row[timestampIndex], `国证指数第 ${index + 1} 条`);
    const close = row[closeIndex];
    if (typeof close !== 'number' || !Number.isFinite(close) || close <= 0) {
      throw new Error(`国证指数 ${date} 收盘价非法`);
    }
    return { date, value: close };
  });
  return frozenSeries(rows, '国证指数');
}

function eastmoneyUrl(secid: string): string {
  const params = new URLSearchParams({
    secid,
    fields1: 'f1,f2,f3,f4,f5,f6',
    fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61',
    ut: EASTMONEY_UT,
    klt: '101',
    fqt: '0',
    beg: '0',
    end: '20500101',
    lmt: '1000000',
  });
  return `${EASTMONEY_KLINE_URL}?${params.toString()}`;
}

function tencentUrl(symbol: string): string {
  return `${TENCENT_KLINE_URL}?param=${symbol},day,,,${TENCENT_HISTORY_LIMIT},qfq`;
}

function csindexUrl(seriesCode: string): string {
  return `${CSINDEX_PERF_URL}?indexCode=${encodeURIComponent(seriesCode)}&startDate=19900101&endDate=20991231`;
}

function cnindexUrl(seriesCode: string): string {
  return `${CNINDEX_DAILY_URL}?indexCode=${encodeURIComponent(seriesCode)}&startDate=1990-01-01&endDate=2099-12-31`;
}

function failure(code: string, error: string): IndexLevelFailure {
  return Object.freeze({ ok: false as const, code, error });
}

/** 仅按实际存在的已核实来源字段构造 price sources，顺序固定 eastmoney → tencent → csindex；空映射返回空数组。 */
export function resolvePriceSources(
  price: VerifiedPriceMapping,
): readonly { sourceId: IndexLevelSourceId; url: string }[] {
  const sources: Array<{ sourceId: IndexLevelSourceId; url: string }> = [];
  if (typeof price.eastmoneySecid === 'string' && price.eastmoneySecid.trim() !== '') {
    sources.push({ sourceId: 'eastmoney', url: eastmoneyUrl(price.eastmoneySecid) });
  }
  if (typeof price.tencentSymbol === 'string' && price.tencentSymbol.trim() !== '') {
    sources.push({ sourceId: 'tencent', url: tencentUrl(price.tencentSymbol) });
  }
  if (typeof price.csindexCode === 'string' && price.csindexCode.trim() !== '') {
    sources.push({ sourceId: 'csindex', url: csindexUrl(price.csindexCode) });
  }
  return Object.freeze(sources);
}

function targetFor(
  request: IndexLevelRequest,
  seriesCode: string,
  sources: readonly { sourceId: IndexLevelSourceId; url: string }[],
  parsers: Readonly<Record<IndexLevelSourceId, (payload: unknown) => readonly LevelPoint[]>>,
): ResolvedIndexTarget {
  return Object.freeze({
    indexProvider: request.indexProvider,
    indexCode: request.indexCode,
    returnType: request.returnType,
    seriesCode,
    sources: Object.freeze(sources.map((source) => Object.freeze({
      sourceId: source.sourceId,
      url: source.url,
      parse: parsers[source.sourceId],
    }))),
  });
}

/** 校验 provider/code/returnType 并解析出已核实数据源目标；任何未核实项返回显式失败。 */
export function resolveIndexTarget(request: IndexLevelRequest): IndexTargetResolution {
  const code = typeof request?.indexCode === 'string' ? request.indexCode : '';
  if (typeof request?.indexCode !== 'string' || !INDEX_CODE_RE.test(request.indexCode)) {
    return failure(code, `非法指数代码：${String(request?.indexCode)}（需 6 位数字或字母+5 位数字）`);
  }
  if (typeof request.indexProvider !== 'string' || request.indexProvider.trim() === '') {
    return failure(code, `非法指数发布机构：${String(request?.indexProvider)}`);
  }
  if (!INDEX_RETURN_TYPES.includes(request.returnType)) {
    return failure(code, `非法指数收益口径：${String(request?.returnType)}`);
  }
  const mapping = VERIFIED_INDEX_MAPPINGS.find(
    (entry) => entry.indexProvider === request.indexProvider && entry.indexCode === request.indexCode,
  );
  if (!mapping) {
    return failure(code, `未核实的指数代码映射：${request.indexProvider}/${request.indexCode}（不猜测 market/secid 或指数代码）`);
  }

  if (request.returnType === 'price_return') {
    const price = mapping.priceReturn;
    if (!price) {
      return failure(
        code,
        `未核实 ${request.indexProvider}/${request.indexCode} 的 price_return 价格指数代码映射（不猜测 market/secid 或腾讯代码，不把总收益指数冒充价格指数）`,
      );
    }
    const sources = resolvePriceSources(price);
    if (sources.length === 0) {
      return failure(
        code,
        `未核实 ${request.indexProvider}/${request.indexCode} 的 price_return 价格来源映射（至少需要一个已核实来源，不猜测 market/secid 或腾讯代码）`,
      );
    }
    return {
      ok: true,
      target: targetFor(request, price.seriesCode, sources, {
        eastmoney: (payload) => {
          if (!price.eastmoneySecid) throw new Error('价格指数未核实东方财富映射');
          return parseEastmoneyIndexKlines(payload, price.seriesCode);
        },
        tencent: (payload) => {
          if (!price.tencentSymbol) throw new Error('价格指数未核实腾讯映射');
          return parseTencentIndexKlines(payload, price.tencentSymbol);
        },
        csindex: (payload) => {
          if (!price.csindexCode) throw new Error('价格指数未核实中证映射');
          return parseCsindexIndexPerf(payload, price.csindexCode);
        },
        cnindex: () => { throw new Error('价格指数未核实国证映射'); },
      }),
    };
  }

  const totalMapping = request.returnType === 'total_return' ? mapping.totalReturn : mapping.netTotalReturn;
  if (!totalMapping) {
    return failure(
      code,
      `未核实 ${request.indexProvider}/${request.indexCode} 的 ${request.returnType} 同口径指数代码映射，不把价格指数冒充总收益指数`,
    );
  }
  if (totalMapping.sourceId === 'cnindex') {
    return {
      ok: true,
      target: targetFor(request, totalMapping.seriesCode, [
        { sourceId: 'cnindex', url: cnindexUrl(totalMapping.cnindexCode) },
      ], {
        eastmoney: () => { throw new Error('全收益指数未核实东方财富映射'); },
        tencent: () => { throw new Error('全收益指数未核实腾讯映射'); },
        csindex: () => { throw new Error('全收益指数未核实中证映射'); },
        cnindex: (payload) => parseCnindexIndexDaily(payload, totalMapping.cnindexCode),
      }),
    };
  }
  return {
    ok: true,
    target: targetFor(request, totalMapping.seriesCode, [
      { sourceId: 'csindex', url: csindexUrl(totalMapping.csindexCode) },
    ], {
      eastmoney: () => { throw new Error('全收益指数未核实东方财富映射'); },
      tencent: () => { throw new Error('全收益指数未核实腾讯映射'); },
      csindex: (payload) => parseCsindexIndexPerf(payload, totalMapping.csindexCode),
      cnindex: () => { throw new Error('全收益指数未核实国证映射'); },
    }),
  };
}

export type IndexLevelFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function defaultFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  return fetchWithTransientRetry(input, init, '指数水平');
}

export interface IndexLevelFetchOptions {
  readonly signal?: AbortSignal;
  /** 单次 source 尝试的超时（ms，默认 INDEX_LEVEL_TIMEOUT_MS）；每次尝试使用独立 signal。 */
  readonly timeoutMs?: number;
  /** 整次获取的总时间预算（ms，默认 INDEX_LEVEL_TOTAL_TIMEOUT_MS）；耗尽后不再发起新尝试。 */
  readonly totalTimeoutMs?: number;
  /** 每个已核实 source 的最大尝试轮数（默认 INDEX_LEVEL_MAX_ATTEMPTS）。 */
  readonly maxAttempts?: number;
  /** 测试注入；默认 fetchWithTransientRetry（内部走 fetchWithTauriTransport）。 */
  readonly fetchImpl?: IndexLevelFetch;
  readonly now?: () => Date;
}

function linkSignal(external: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abortWith = (reason: unknown) => {
    if (!controller.signal.aborted) controller.abort(reason);
  };
  const onExternalAbort = () => {
    abortWith(external?.reason instanceof Error ? external.reason : new DOMException('请求已取消', 'AbortError'));
  };
  if (external) {
    if (external.aborted) onExternalAbort();
    else external.addEventListener('abort', onExternalAbort, { once: true });
  }
  if (!controller.signal.aborted && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      abortWith(new DOMException(`请求超时（${timeoutMs}ms）`, 'TimeoutError'));
    }, timeoutMs);
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      if (timer !== undefined) clearTimeout(timer);
      external?.removeEventListener('abort', onExternalAbort);
    },
  };
}

function timeoutMessage(signal: AbortSignal, timeoutMs: number): string {
  const reason = signal.reason;
  if (reason instanceof Error && reason.message) return reason.message;
  return `请求超时（${timeoutMs}ms）`;
}

function positiveNumber(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function positiveAttempts(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
}

function fetchedAtIso(now: (() => Date) | undefined): string {
  const value = now ? now() : new Date();
  return Number.isNaN(value.getTime()) ? new Date().toISOString() : value.toISOString();
}

/** 计算实际读取的原始响应字节 SHA-256；环境不支持 crypto.subtle 时显式失败，不伪造摘要。 */
async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('当前环境不支持 crypto.subtle，无法计算原始响应 SHA-256');
  const digest = await subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

type IndexAttemptOutcome =
  | { readonly kind: 'success'; readonly result: IndexLevelSuccess }
  | { readonly kind: 'aborted'; readonly failure: IndexLevelFailure }
  | { readonly kind: 'failed'; readonly error: string; readonly retryable: boolean };

interface AttemptContext {
  readonly code: string;
  readonly target: ResolvedIndexTarget;
  readonly fetchImpl: IndexLevelFetch;
  readonly externalSignal: AbortSignal | undefined;
  readonly fetchedAt: string;
}

/** 对单个已核实 source 发起一次尝试：独立超时 signal，外部取消立即中止。 */
async function attemptSource(
  context: AttemptContext,
  source: IndexSourceTarget,
  attemptTimeoutMs: number,
): Promise<IndexAttemptOutcome> {
  const { code, target, fetchImpl, externalSignal, fetchedAt } = context;
  const { signal, cleanup } = linkSignal(externalSignal, attemptTimeoutMs);
  try {
    let response: Response;
    try {
      response = await fetchImpl(source.url, { signal, cache: 'no-store' });
    } catch (error) {
      if (externalSignal?.aborted) return { kind: 'aborted', failure: failure(code, '请求已取消') };
      if (signal.aborted) {
        return { kind: 'failed', error: timeoutMessage(signal, attemptTimeoutMs), retryable: true };
      }
      return { kind: 'failed', error: errorMessage(error), retryable: true };
    }
    if (!response.ok) {
      try { await response.body?.cancel(); } catch { /* 保留 HTTP 状态为主错误 */ }
      // 非 2xx 不产出 metadata（不伪造 HTTP/SHA）；5xx/429 等瞬态状态交给外层在总预算内重试。
      const retryable = response.status === 408 || response.status === 425 || response.status === 429
        || response.status >= 500;
      return { kind: 'failed', error: `HTTP ${response.status}`, retryable };
    }

    let buffer: ArrayBuffer;
    let text: string;
    try {
      buffer = await response.arrayBuffer();
      text = new TextDecoder('utf-8').decode(buffer);
    } catch (error) {
      if (externalSignal?.aborted) return { kind: 'aborted', failure: failure(code, '请求已取消') };
      if (signal.aborted) {
        return { kind: 'failed', error: timeoutMessage(signal, attemptTimeoutMs), retryable: true };
      }
      return { kind: 'failed', error: errorMessage(error), retryable: true };
    }

    try {
      let payload: unknown;
      try {
        payload = JSON.parse(text) as unknown;
      } catch {
        throw new Error('响应不是有效 JSON');
      }
      const series = source.parse(payload);
      const responseSha256 = await sha256Hex(buffer);
      return {
        kind: 'success',
        result: Object.freeze({
          ok: true as const,
          series,
          metadata: Object.freeze({
            indexProvider: target.indexProvider,
            indexCode: target.indexCode,
            seriesCode: target.seriesCode,
            returnType: target.returnType,
            sourceId: source.sourceId,
            url: source.url,
            httpStatus: response.status,
            responseBytes: buffer.byteLength,
            responseSha256,
            fetchedAt,
          }),
        }),
      };
    } catch (error) {
      if (externalSignal?.aborted) return { kind: 'aborted', failure: failure(code, '请求已取消') };
      if (signal.aborted) {
        return { kind: 'failed', error: timeoutMessage(signal, attemptTimeoutMs), retryable: true };
      }
      // 解析/口径/代码不一致/哈希失败均为确定性失败，不在外层重试，直接尝试下一已核实 source。
      return { kind: 'failed', error: errorMessage(error), retryable: false };
    }
  } finally {
    cleanup();
  }
}

/**
 * 获取同口径指数水平序列。返回显式成功或失败；不抛网络/解析异常（取消也返回明确失败）。
 *
 * 超时/重试语义：每个 source 每次尝试使用独立的有界超时 signal（默认单次 45s，总预算 120s，最多 3 轮），
 * 超时或网络/瞬态 HTTP 失败后可在剩余总预算内重试同一 source 或切换到下一个已核实 source；
 * 外部 AbortSignal 立即取消整个获取；解析/口径/代码不一致不重试。
 */
export async function fetchIndexLevels(
  request: IndexLevelRequest,
  options: IndexLevelFetchOptions = {},
): Promise<IndexLevelResult> {
  const code = typeof request?.indexCode === 'string' ? request.indexCode : '';
  const resolution = resolveIndexTarget(request);
  if (!resolution.ok) return resolution;

  if (options.signal?.aborted) return failure(code, '请求已取消');

  const target = resolution.target;
  const fetchImpl = options.fetchImpl ?? defaultFetch;
  const perAttemptTimeoutMs = positiveNumber(options.timeoutMs, INDEX_LEVEL_TIMEOUT_MS);
  const totalTimeoutMs = positiveNumber(options.totalTimeoutMs, INDEX_LEVEL_TOTAL_TIMEOUT_MS);
  const maxAttempts = positiveAttempts(options.maxAttempts, INDEX_LEVEL_MAX_ATTEMPTS);
  const fetchedAt = fetchedAtIso(options.now);
  const deadline = Date.now() + totalTimeoutMs;
  const context: AttemptContext = {
    code,
    target,
    fetchImpl,
    externalSignal: options.signal,
    fetchedAt,
  };
  const failures: string[] = [];
  let budgetExhausted = false;
  let pendingSources: readonly IndexSourceTarget[] = target.sources;

  for (let round = 0; round < maxAttempts && pendingSources.length > 0; round += 1) {
    const retryable: IndexSourceTarget[] = [];
    for (const source of pendingSources) {
      if (options.signal?.aborted) return failure(code, '请求已取消');
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        budgetExhausted = true;
        break;
      }
      const attemptTimeoutMs = Math.min(perAttemptTimeoutMs, remainingMs);
      const outcome = await attemptSource(context, source, attemptTimeoutMs);
      if (outcome.kind === 'success') return outcome.result;
      if (outcome.kind === 'aborted') return outcome.failure;
      failures.push(`${source.sourceId}: ${outcome.error}`);
      if (outcome.retryable) retryable.push(source);
    }
    pendingSources = retryable;
    if (budgetExhausted) break;
  }

  if (failures.length === 0) {
    return failure(
      code,
      budgetExhausted
        ? `指数水平获取失败（总预算 ${totalTimeoutMs}ms 已耗尽）`
        : '指数水平无可用已核实数据源',
    );
  }
  return failure(
    code,
    `指数水平获取失败（${failures.join('；')}）${budgetExhausted ? `；总预算 ${totalTimeoutMs}ms 已耗尽` : ''}`,
  );
}
