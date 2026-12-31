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
 *    docs/evidence/p5-index-provider（000300 的 H/N 变体经官方 basic-info 与衍生指数清单核验）。
 * 4. 国证指数官网 `market/market/getIndexDailyData`：实测 399606（创业板全收益，创业板R /
 *    ChiNext TRI）HTTP 200 日线（2026-12-30 实测 2026-11-26..2026-12-29 共 24 行、全历史 4029 行）；
 *    399006 为创业板价格指数，全收益映射 399606 来自国证官方编制方案。该接口对 399606 返回
 *    `data.item` 列名 + `data.data` 行数组；timestamp 为 UTC+8 交易日午夜毫秒 epoch，需 +8h 再取日期。
 *
 * 请求经现有 fetchWithTransientRetry → fetchWithTauriTransport（eastmoney-request.ts），
 * 不新增依赖；支持 AbortSignal 与超时；单源 HTTP/网络/解析失败只记录该源错误并尝试下一个
 * 已核实来源，全部失败返回明确错误。
 */

import { isIsoDate } from '../iso-date';
import { fetchWithTransientRetry } from './eastmoney-request';
import type { IndexReturnType, LevelPoint } from './product-compare';

export type { IndexReturnType } from './product-compare';

export const INDEX_LEVEL_TIMEOUT_MS = 15_000;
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

interface VerifiedIndexMapping {
  readonly indexProvider: string;
  readonly indexCode: string;
  /** 价格指数映射可选：仅核实了总收益/净收益序列的指数（如 950580）不提供，绝不猜测价格源。 */
  readonly priceReturn?: {
    readonly seriesCode: string;
    readonly eastmoneySecid: string;
    readonly tencentSymbol: string;
    readonly csindexCode?: string;
  };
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
    // 价格源（东方财富 1.950580 / 腾讯 sh950580）未核实，未提供 priceReturn；仅核实官方全收益/净收益序列。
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
  const requiredLength = Math.max(timestampIndex, closeIndex) + 1;
  const rows = data.data.map((row, index) => {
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
    const sources: Array<{ sourceId: IndexLevelSourceId; url: string }> = [
      { sourceId: 'eastmoney', url: eastmoneyUrl(price.eastmoneySecid) },
      { sourceId: 'tencent', url: tencentUrl(price.tencentSymbol) },
    ];
    if (price.csindexCode) {
      sources.push({ sourceId: 'csindex', url: csindexUrl(price.csindexCode) });
    }
    return {
      ok: true,
      target: targetFor(request, price.seriesCode, sources, {
        eastmoney: (payload) => parseEastmoneyIndexKlines(payload, price.seriesCode),
        tencent: (payload) => parseTencentIndexKlines(payload, price.tencentSymbol),
        csindex: (payload) => parseCsindexIndexPerf(payload, price.csindexCode as string),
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
  readonly timeoutMs?: number;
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

function abortFailure(code: string, signal: AbortSignal, external: AbortSignal | undefined, timeoutMs: number): IndexLevelFailure {
  if (external?.aborted) return failure(code, '请求已取消');
  const reason = signal.reason;
  if (reason instanceof Error && reason.message) return failure(code, reason.message);
  return failure(code, `请求已取消（超时 ${timeoutMs}ms）`);
}

function fetchedAtIso(now: (() => Date) | undefined): string {
  const value = now ? now() : new Date();
  return Number.isNaN(value.getTime()) ? new Date().toISOString() : value.toISOString();
}

/**
 * 获取同口径指数水平序列。返回显式成功或失败；不抛网络/解析异常（取消也返回明确失败）。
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
  const timeoutMs = options.timeoutMs ?? INDEX_LEVEL_TIMEOUT_MS;
  const fetchedAt = fetchedAtIso(options.now);
  const { signal, cleanup } = linkSignal(options.signal, timeoutMs);
  const failures: string[] = [];

  try {
    for (const source of target.sources) {
      if (signal.aborted) return abortFailure(code, signal, options.signal, timeoutMs);
      let response: Response;
      try {
        response = await fetchImpl(source.url, { signal, cache: 'no-store' });
      } catch (error) {
        if (options.signal?.aborted) return failure(code, '请求已取消');
        if (signal.aborted) return abortFailure(code, signal, options.signal, timeoutMs);
        failures.push(`${source.sourceId}: ${errorMessage(error)}`);
        continue;
      }
      if (!response.ok) {
        try { await response.body?.cancel(); } catch { /* 保留 HTTP 状态为主错误 */ }
        failures.push(`${source.sourceId}: HTTP ${response.status}`);
        continue;
      }
      try {
        const text = await response.text();
        let payload: unknown;
        try {
          payload = JSON.parse(text) as unknown;
        } catch {
          throw new Error('响应不是有效 JSON');
        }
        const series = source.parse(payload);
        return Object.freeze({
          ok: true as const,
          series,
          metadata: Object.freeze({
            indexProvider: target.indexProvider,
            indexCode: target.indexCode,
            seriesCode: target.seriesCode,
            returnType: target.returnType,
            sourceId: source.sourceId,
            url: source.url,
            fetchedAt,
          }),
        });
      } catch (error) {
        if (options.signal?.aborted) return failure(code, '请求已取消');
        if (signal.aborted) return abortFailure(code, signal, options.signal, timeoutMs);
        failures.push(`${source.sourceId}: ${errorMessage(error)}`);
        continue;
      }
    }
    return failure(
      code,
      failures.length > 0
        ? `指数水平获取失败（${failures.join('；')}）`
        : '指数水平无可用已核实数据源',
    );
  } finally {
    cleanup();
  }
}
