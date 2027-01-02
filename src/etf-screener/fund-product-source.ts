/** P9 同指数 ETF 产品质量比较 —— 东方财富基金公开资料适配器。
 *
 * 已验证数据源（2026-12-29 实测 510300 / 159915 / 510500 / 511990 均 HTTP 200）：
 * 1. https://fund.eastmoney.com/pingzhongdata/{code}.js （UTF-8，`var X = ...;` 形式）
 *    - fS_name / fS_code：基金名称与代码；响应代码必须与请求代码一致。
 *    - Data_netWorthTrend：注释“单位净值走势 equityReturn-净值回报 unitMoney-每份派送金”。
 *      y 是未复权单位净值；equityReturn 是当日净值回报（%）。实测证据：
 *        * 510300 拆分日 2012-05-07：y 1.007 → 2.637（份额折算导致单位净值跳变），
 *          equityReturn 仅为 -2.8606，与累计净值 1.007 → 0.978（-2.88%）一致；
 *        * 510300 分红日 2012-12-18：y 2.402 → 2.371（除息下跌），equityReturn 为 +0.0833。
 *      因此按 1 + equityReturn/100 逐日复利构造的序列是“复权净值总收益水平”（基期 1），
 *      可送入 P9 的 TD / TE / 年化收益计算；不会把累计净值误当总收益。
 *    - Data_ACWorthTrend：注释“累计净值走势”，是累计净值而非复权总收益
 *      （510300 首尾比值 1.7937 ≠ 复利净值回报 1.8601），仅作为累计净值序列输出，
 *      不送入总收益指标。
 *    - Data_grandTotal：注释“累计收益率走势”，只覆盖页面默认约 6 个月窗口，且第三序列
 *      固定为“沪深300”（不是各 ETF 的跟踪指数），因此不作为指数基准或全历史总收益来源。
 *    - Data_fluctuationScale：注释“规模变动 mom-较上期环比”，categories 为季末日期
 *      YYYY-MM-DD，series[].y 为基金规模（亿元）；最新一期作为规模/AUM 展示字段。
 * 2. https://fundf10.eastmoney.com/jjfl_{code}.html （Content-Type: text/html; charset=utf-8）
 *    - “运作费用”表格：管理费率 / 托管费率 / 销售服务费率，形如 `0.15%（每年）`。
 *      逐项证据状态：明确披露 `disclosed`（含数值与单位，0.00% 为有效披露值 0）、
 *      页面已读取但未披露 `absent`（如 510300 无销售服务费率行，不填 0）、
 *      已读取但格式无法解析 `parse_error`、费率页抓取失败 `fetch_error`；
 *      保留原始费率页 URL、fetchedAt、单位 `%（每年）` 与原始单元格/缺失依据（sourceEvidence）。
 *
 * 未在已验证来源中取得：IOPV、折溢价参考值、成交量/成交额/流动性。此模块不编造，运行时
 * 显式标记 MISSING。所有请求经现有 fetchWithTauriTransport（浏览器 / Tauri 均可用），
 * 不新增依赖；不打印 console。
 */

import { fetchWithTauriTransport } from './eastmoney-request';
import type { LevelPoint } from './product-compare';

export const FUND_CODE_RE = /^\d{6}$/;
export const PINGZHONG_BASE_URL = 'https://fund.eastmoney.com/pingzhongdata/';
export const FEE_PAGE_BASE_URL = 'https://fundf10.eastmoney.com/jjfl_';
export const DEFAULT_FUND_PRODUCT_TIMEOUT_MS = 15_000;
export const DEFAULT_FUND_PRODUCT_CONCURRENCY = 4;

/** 复权净值总收益序列口径（见文件头实测证据）。 */
export type TotalReturnBasis = 'equityReturn-compounded';

export interface FundFeeRates {
  /** 管理费率，单位：%/年。未披露为 undefined（不填 0）。 */
  readonly managementPercentPerYear?: number;
  /** 托管费率，单位：%/年。未披露为 undefined。 */
  readonly custodianPercentPerYear?: number;
  /** 销售服务费率，单位：%/年。未披露为 undefined；明确披露 0.00% 时为 0。 */
  readonly salesServicePercentPerYear?: number;
}

export type FundFeeKey = 'managementPercentPerYear' | 'custodianPercentPerYear' | 'salesServicePercentPerYear';

/** 费率证据状态：明确披露 / 页面已读取但未披露 / 页面已读取但格式无法解析 / 页面抓取失败。 */
export type FundFeeStatus = 'disclosed' | 'absent' | 'parse_error' | 'fetch_error';

/** 费率页原始单位（东方财富 jjfl 运作费用表格）。 */
export const FUND_FEE_UNIT = '%（每年）' as const;

/**
 * 单项费率的可核验证据：状态、披露值（仅 disclosed）、原始页面单元格/缺失依据、
 * 原始费率页 URL、抓取时间与单位。不估算、不填 0、不编造未披露费率。
 */
export interface FundFeeEvidence {
  readonly field: FundFeeKey;
  readonly label: string;
  readonly status: FundFeeStatus;
  /** 明确披露的费率数值（%/年）；仅 status === 'disclosed' 时存在，0 为有效披露值。 */
  readonly percentPerYear?: number;
  readonly unit: typeof FUND_FEE_UNIT;
  readonly sourceUrl: string;
  readonly fetchedAt: string;
  /** 页面原始单元格文本（去标签）、缺失依据或抓取失败说明。 */
  readonly sourceEvidence: string;
}

export interface FundScalePoint {
  /** 季末日期 YYYY-MM-DD。 */
  readonly date: string;
  /** 基金规模（亿元）。 */
  readonly scaleYi: number;
}

export interface FundProductIssue {
  readonly field: string;
  readonly status: 'MISSING';
  readonly reason: string;
}

export interface FundProductProfile {
  readonly code: string;
  readonly name: string;
  readonly fees: FundFeeRates;
  /** 最新一期规模（亿元，带日期）；缺失 undefined。 */
  readonly latestScale?: FundScalePoint;
  /** 规模历史（日期升序）；缺失 undefined。 */
  readonly scaleHistory?: readonly FundScalePoint[];
  /** 复权净值总收益水平（基期 1，日期升序，由 Data_netWorthTrend.equityReturn 复利构造）；缺失 undefined。 */
  readonly totalReturnSeries?: readonly LevelPoint[];
  readonly totalReturnBasis?: TotalReturnBasis;
  /** 累计净值（Data_ACWorthTrend，日期升序）；仅累计净值口径，不用于 TD/TE/年化总收益。缺失 undefined。 */
  readonly cumulativeNavSeries?: readonly LevelPoint[];
  readonly sources: {
    readonly profileUrl: string;
    readonly feeUrl: string;
  };
  readonly fetchedAt: string;
  /** 三项费率的逐项证据（状态/来源 URL/抓取时间/单位/原始依据）；旧调用方未提供时为 undefined。 */
  readonly feeEvidence?: readonly FundFeeEvidence[];
  /** 缺失/异常字段说明；status 固定 MISSING。 */
  readonly missing: readonly FundProductIssue[];
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CHINA_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

export function assertFundCode(code: string): void {
  if (typeof code !== 'string' || !FUND_CODE_RE.test(code)) {
    throw new Error(`非法基金代码：${String(code)}（需 6 位数字）`);
  }
}

/** 东方财富时间戳为北京时间 00:00（UTC 前一日 16:00），必须按 UTC+8 转为交易日期。 */
export function eastmoneyTimestampToDate(ms: number): string | undefined {
  if (!Number.isSafeInteger(ms) || ms <= 0) return undefined;
  const date = new Date(ms + CHINA_UTC_OFFSET_MS);
  if (Number.isNaN(date.getTime())) return undefined;
  const iso = date.toISOString();
  return ISO_DATE_RE.test(iso.slice(0, 10)) ? iso.slice(0, 10) : undefined;
}

/**
 * 从 `var NAME = ...;` / `var NAME = [...];/*注释*\/` 中切出值文本。
 * 处理字符串转义与括号嵌套；遇到深度 0 的 `;`、注释或换行即停止。
 */
export function extractJsVariable(source: string, name: string): string | undefined {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|[^A-Za-z0-9_$])var\\s+${escapedName}\\s*=\\s*`).exec(source);
  if (!match) return undefined;
  let index = match.index + match[0].length;
  const length = source.length;
  while (index < length && /\s/.test(source[index])) index += 1;
  const start = index;
  let depth = 0;
  let quote: string | undefined;
  let escaped = false;
  for (; index < length; index += 1) {
    const ch = source[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '[' || ch === '{' || ch === '(') { depth += 1; continue; }
    if (ch === ']' || ch === '}' || ch === ')') {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1).trim();
      if (depth < 0) return undefined;
      continue;
    }
    if (depth === 0 && (ch === ';' || ch === '\n' || ch === '\r')) {
      return source.slice(start, index).trim();
    }
    if (depth === 0 && ch === '/' && (source[index + 1] === '*' || source[index + 1] === '/')) {
      return source.slice(start, index).trim();
    }
  }
  return undefined;
}

function parseJsValue(source: string, name: string): unknown {
  const raw = extractJsVariable(source, name);
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function parseJsString(source: string, name: string): string | undefined {
  const value = parseJsValue(source, name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** 由 Data_netWorthTrend.equityReturn 复利构造复权净值总收益水平；任何坏数据/重复日期整条序列返回 undefined。 */
export function parseTotalReturnSeries(source: string): readonly LevelPoint[] | undefined {
  const raw = parseJsValue(source, 'Data_netWorthTrend');
  if (!Array.isArray(raw) || raw.length < 2) return undefined;
  const rows: Array<{ date: string; equityReturn: number }> = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item)) return undefined;
    const x = item.x;
    const equityReturn = item.equityReturn;
    if (typeof x !== 'number' || !Number.isFinite(x)) return undefined;
    if (typeof equityReturn !== 'number' || !Number.isFinite(equityReturn)) return undefined;
    const date = eastmoneyTimestampToDate(x);
    if (!date || seen.has(date)) return undefined;
    seen.add(date);
    rows.push({ date, equityReturn });
  }
  rows.sort((a, b) => a.date.localeCompare(b.date));
  const series: LevelPoint[] = [];
  let level = 1;
  for (let index = 0; index < rows.length; index += 1) {
    const dailyPercent = rows[index].equityReturn;
    if (dailyPercent <= -100) return undefined;
    if (index > 0) level *= 1 + dailyPercent / 100;
    if (!Number.isFinite(level) || level <= 0) return undefined;
    series.push({ date: rows[index].date, value: level });
  }
  return series;
}

/** 解析 Data_ACWorthTrend（累计净值）；坏数据/重复日期整条序列返回 undefined。 */
export function parseCumulativeNavSeries(source: string): readonly LevelPoint[] | undefined {
  const raw = parseJsValue(source, 'Data_ACWorthTrend');
  if (!Array.isArray(raw) || raw.length < 2) return undefined;
  const rows: LevelPoint[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!Array.isArray(item) || item.length < 2) return undefined;
    const x = item[0];
    const value = item[1];
    if (typeof x !== 'number' || !Number.isFinite(x)) return undefined;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
    const date = eastmoneyTimestampToDate(x);
    if (!date || seen.has(date)) return undefined;
    seen.add(date);
    rows.push({ date, value });
  }
  rows.sort((a, b) => a.date.localeCompare(b.date));
  return rows;
}

/** 解析 Data_fluctuationScale（基金规模，亿元）。categories/series 长度不一致、日期或数值非法、同日冲突 → undefined。 */
export function parseScaleHistory(source: string): readonly FundScalePoint[] | undefined {
  const raw = parseJsValue(source, 'Data_fluctuationScale');
  if (!isRecord(raw)) return undefined;
  const categories = raw.categories;
  const series = raw.series;
  if (!Array.isArray(categories) || !Array.isArray(series)) return undefined;
  if (categories.length === 0 || categories.length !== series.length) return undefined;
  const byDate = new Map<string, number>();
  for (let index = 0; index < categories.length; index += 1) {
    const date = categories[index];
    const point = series[index];
    if (typeof date !== 'string' || !ISO_DATE_RE.test(date)) return undefined;
    if (!isRecord(point)) return undefined;
    const scale = point.y;
    if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) return undefined;
    const existing = byDate.get(date);
    if (existing !== undefined && existing !== scale) return undefined;
    byDate.set(date, scale);
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, scaleYi]) => ({ date, scaleYi }));
}

const FEE_FIELDS: ReadonlyArray<{
  readonly key: FundFeeKey;
  readonly label: string;
}> = [
  { key: 'managementPercentPerYear', label: '管理费率' },
  { key: 'custodianPercentPerYear', label: '托管费率' },
  { key: 'salesServicePercentPerYear', label: '销售服务费率' },
];

type FeeCellInspection =
  | { readonly status: 'disclosed'; readonly percentPerYear: number; readonly sourceEvidence: string }
  | { readonly status: 'absent'; readonly sourceEvidence: string }
  | { readonly status: 'parse_error'; readonly sourceEvidence: string };

/** 切出“运作费用”标题后的第一个表格；找不到标题或表格（页面结构不同/错误页）返回 undefined。 */
function findOperatingFeeTable(html: string): string | undefined {
  const heading = html.search(/运作费用/);
  if (heading < 0) return undefined;
  const tableStart = html.indexOf('<table', heading);
  if (tableStart < 0) return undefined;
  const tableEnd = html.indexOf('</table>', tableStart);
  if (tableEnd < 0) return undefined;
  return html.slice(tableStart, tableEnd + '</table>'.length);
}

/** 判断运作费用表格中某费率项：明确披露 / 该行未披露 / 已读取但格式无法解析。 */
function inspectFeeCell(html: string, label: string): FeeCellInspection {
  const table = findOperatingFeeTable(html);
  if (!table) return { status: 'parse_error', sourceEvidence: '页面未找到“运作费用”表格' };
  const pattern = new RegExp(`<td[^>]*>\\s*${label}\\s*</td>\\s*<td[^>]*>([\\s\\S]*?)</td>`, 'i');
  const match = pattern.exec(table);
  if (!match) return { status: 'absent', sourceEvidence: `运作费用表格无“${label}”行` };
  const text = match[1]
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .trim();
  const parsed = /^(\d+(?:\.\d+)?)\s*%\s*[（(]?\s*每年\s*[)）]?$/.exec(text);
  if (!parsed) return { status: 'parse_error', sourceEvidence: text.length > 0 ? text : '（空单元格）' };
  const value = Number(parsed[1]);
  if (!Number.isFinite(value) || value < 0) return { status: 'parse_error', sourceEvidence: text };
  return { status: 'disclosed', percentPerYear: value, sourceEvidence: text };
}

/** 由证据生成缺失原因：明确区分未披露 / 格式无法解析 / 抓取失败。 */
export function feeEvidenceMissingReason(evidence: FundFeeEvidence): string {
  switch (evidence.status) {
    case 'absent':
      return `费率页已读取但未披露${evidence.label}（${evidence.sourceEvidence}）`;
    case 'parse_error':
      return `费率页已读取但${evidence.label}格式无法解析（原始内容：${evidence.sourceEvidence}）`;
    case 'fetch_error':
      return `费率页抓取失败：${evidence.sourceEvidence}`;
    case 'disclosed':
      return `${evidence.label}已披露 ${evidence.percentPerYear}${evidence.unit}`;
  }
}

/** 从 jjfl 页面运作费用表格解析三项费率；未披露/格式无法解析/页面结构不识别的字段不出现在对象中（undefined）。 */
export function parseFeeRatesHtml(html: string): FundFeeRates {
  const fees: {
    managementPercentPerYear?: number;
    custodianPercentPerYear?: number;
    salesServicePercentPerYear?: number;
  } = {};
  for (const { key, label } of FEE_FIELDS) {
    const inspected = inspectFeeCell(html, label);
    if (inspected.status === 'disclosed') fees[key] = inspected.percentPerYear;
  }
  return fees;
}

export interface FundProductParseInput {
  readonly code: string;
  readonly pingzhongJs: string;
  readonly feeHtml?: string;
  /** 费率页抓取失败原因；与 feeHtml 互斥使用。 */
  readonly feeError?: string;
  readonly fetchedAt: string;
  readonly profileUrl: string;
  readonly feeUrl: string;
}

/** 纯解析：把 pingzhongdata JS 与费率页 HTML 组装成不可变 profile；代码不一致/缺名称抛错。 */
export function parseFundProductProfile(input: FundProductParseInput): FundProductProfile {
  assertFundCode(input.code);
  const returnedCode = parseJsString(input.pingzhongJs, 'fS_code');
  if (!returnedCode) {
    throw new Error(`基金资料缺少 fS_code：${input.profileUrl}`);
  }
  if (returnedCode !== input.code) {
    throw new Error(`基金资料代码不一致：请求 ${input.code}，响应 ${returnedCode}`);
  }
  const name = parseJsString(input.pingzhongJs, 'fS_name');
  if (!name) {
    throw new Error(`基金资料缺少 fS_name：${input.profileUrl}`);
  }

  const missing: FundProductIssue[] = [];

  const totalReturnSeries = parseTotalReturnSeries(input.pingzhongJs);
  if (!totalReturnSeries) {
    missing.push({
      field: 'totalReturnSeries',
      status: 'MISSING',
      reason: 'Data_netWorthTrend 缺失、结构异常、样本不足 2、存在重复日期或非法值',
    });
  }

  const cumulativeNavSeries = parseCumulativeNavSeries(input.pingzhongJs);
  if (!cumulativeNavSeries) {
    missing.push({
      field: 'cumulativeNavSeries',
      status: 'MISSING',
      reason: 'Data_ACWorthTrend 缺失、结构异常、样本不足 2、存在重复日期或非法值',
    });
  }

  const scaleHistory = parseScaleHistory(input.pingzhongJs);
  let latestScale: FundScalePoint | undefined;
  if (!scaleHistory) {
    missing.push({
      field: 'scale',
      status: 'MISSING',
      reason: 'Data_fluctuationScale 缺失、categories/series 结构异常、日期或规模值非法',
    });
  } else {
    latestScale = scaleHistory[scaleHistory.length - 1];
  }

  const fees: {
    managementPercentPerYear?: number;
    custodianPercentPerYear?: number;
    salesServicePercentPerYear?: number;
  } = {};
  const feeEvidence: FundFeeEvidence[] = [];
  if (input.feeHtml === undefined) {
    const detail = input.feeError ?? '费率页响应缺失';
    for (const { key, label } of FEE_FIELDS) {
      const evidence: FundFeeEvidence = Object.freeze({
        field: key,
        label,
        status: 'fetch_error' as const,
        unit: FUND_FEE_UNIT,
        sourceUrl: input.feeUrl,
        fetchedAt: input.fetchedAt,
        sourceEvidence: detail,
      });
      feeEvidence.push(evidence);
      missing.push({ field: `fees.${key}`, status: 'MISSING', reason: feeEvidenceMissingReason(evidence) });
    }
  } else {
    for (const { key, label } of FEE_FIELDS) {
      const inspected = inspectFeeCell(input.feeHtml, label);
      const evidence: FundFeeEvidence = Object.freeze({
        field: key,
        label,
        status: inspected.status,
        ...(inspected.status === 'disclosed' ? { percentPerYear: inspected.percentPerYear } : {}),
        unit: FUND_FEE_UNIT,
        sourceUrl: input.feeUrl,
        fetchedAt: input.fetchedAt,
        sourceEvidence: inspected.sourceEvidence,
      });
      feeEvidence.push(evidence);
      if (inspected.status === 'disclosed') {
        fees[key] = inspected.percentPerYear;
      } else {
        missing.push({ field: `fees.${key}`, status: 'MISSING', reason: feeEvidenceMissingReason(evidence) });
      }
    }
  }

  const frozenMissing = missing.map((issue) => Object.freeze({ ...issue }));
  const frozenFees: FundFeeRates = Object.freeze({ ...fees });
  const frozenFeeEvidence = Object.freeze(feeEvidence.map((entry) => Object.freeze({ ...entry })));
  const frozenHistory = scaleHistory
    ? Object.freeze(scaleHistory.map((point) => Object.freeze({ ...point })))
    : undefined;
  const frozenLatest = latestScale ? Object.freeze({ ...latestScale }) : undefined;
  const frozenTotal = totalReturnSeries
    ? Object.freeze(totalReturnSeries.map((point) => Object.freeze({ ...point })))
    : undefined;
  const frozenCumulative = cumulativeNavSeries
    ? Object.freeze(cumulativeNavSeries.map((point) => Object.freeze({ ...point })))
    : undefined;

  return Object.freeze({
    code: input.code,
    name,
    fees: frozenFees,
    latestScale: frozenLatest,
    scaleHistory: frozenHistory,
    totalReturnSeries: frozenTotal,
    totalReturnBasis: frozenTotal ? 'equityReturn-compounded' : undefined,
    cumulativeNavSeries: frozenCumulative,
    sources: Object.freeze({ profileUrl: input.profileUrl, feeUrl: input.feeUrl }),
    fetchedAt: input.fetchedAt,
    feeEvidence: frozenFeeEvidence,
    missing: Object.freeze(frozenMissing),
  });
}

async function readResponseText(response: Response): Promise<string> {
  const contentType = response.headers.get('content-type') ?? '';
  const charsetMatch = /charset\s*=\s*["']?([A-Za-z0-9_-]+)/i.exec(contentType);
  const charset = charsetMatch?.[1]?.toLowerCase();
  if (!charset || charset === 'utf-8' || charset === 'utf8') return response.text();
  const buffer = await response.arrayBuffer();
  try {
    return new TextDecoder(charset).decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

async function fetchText(
  url: string,
  label: string,
  fetchImpl: typeof fetchWithTauriTransport,
  signal: AbortSignal,
): Promise<string> {
  if (signal.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new DOMException('请求已取消', 'AbortError');
  }
  let response: Response;
  try {
    response = await fetchImpl(url, { signal });
  } catch (error) {
    if (signal.aborted) {
      throw signal.reason instanceof Error ? signal.reason : error;
    }
    if (isAbortError(error)) throw error;
    throw new Error(`${label} 请求失败：${errorMessage(error)}`);
  }
  if (!response.ok) {
    try { await response.body?.cancel(); } catch { /* 保留 HTTP 状态为主错误 */ }
    throw new Error(`${label} HTTP ${response.status}`);
  }
  return readResponseText(response);
}

export interface FundProductFetchOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** 测试注入；默认使用现有 fetchWithTauriTransport（浏览器/Tauri 通用）。 */
  readonly fetchImpl?: typeof fetchWithTauriTransport;
  readonly now?: () => Date;
}

type FetchOutcome =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly error: unknown };

async function settleText(
  url: string,
  label: string,
  fetchImpl: typeof fetchWithTauriTransport,
  signal: AbortSignal,
): Promise<FetchOutcome> {
  try {
    return { ok: true, text: await fetchText(url, label, fetchImpl, signal) };
  } catch (error) {
    return { ok: false, error };
  }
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

/** 抓取并解析单只基金产品资料；单只失败抛错，便于批量层隔离。 */
export async function fetchFundProductProfile(
  code: string,
  options: FundProductFetchOptions = {},
): Promise<FundProductProfile> {
  assertFundCode(code);
  if (options.signal?.aborted) {
    throw options.signal.reason instanceof Error
      ? options.signal.reason
      : new DOMException('请求已取消', 'AbortError');
  }
  const fetchImpl = options.fetchImpl ?? fetchWithTauriTransport;
  const profileUrl = `${PINGZHONG_BASE_URL}${code}.js`;
  const feeUrl = `${FEE_PAGE_BASE_URL}${code}.html`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_FUND_PRODUCT_TIMEOUT_MS;
  const { signal, cleanup } = linkSignal(options.signal, timeoutMs);
  try {
    const [profileOutcome, feeOutcome] = await Promise.all([
      settleText(profileUrl, '基金资料(pingzhongdata)', fetchImpl, signal),
      settleText(feeUrl, '基金费率(jjfl)', fetchImpl, signal),
    ]);

    if (!profileOutcome.ok) {
      if (options.signal?.aborted || signal.aborted || isAbortError(profileOutcome.error)) {
        throw signal.reason instanceof Error
          ? signal.reason
          : isAbortError(profileOutcome.error)
            ? profileOutcome.error
            : new DOMException('请求已取消', 'AbortError');
      }
      throw new Error(`基金 ${code} 资料抓取失败：${errorMessage(profileOutcome.error)}`);
    }
    if (options.signal?.aborted) {
      throw options.signal.reason instanceof Error
        ? options.signal.reason
        : new DOMException('请求已取消', 'AbortError');
    }

    const feeHtml = feeOutcome.ok ? feeOutcome.text : undefined;
    const feeError = feeOutcome.ok ? undefined : errorMessage(feeOutcome.error);

    const fetchedAtSource = options.now ? options.now() : new Date();
    const fetchedAt = Number.isNaN(fetchedAtSource.getTime())
      ? new Date().toISOString()
      : fetchedAtSource.toISOString();
    return parseFundProductProfile({
      code,
      pingzhongJs: profileOutcome.text,
      feeHtml,
      feeError,
      fetchedAt,
      profileUrl,
      feeUrl,
    });
  } finally {
    cleanup();
  }
}

export interface FundProductFetchSuccess {
  readonly code: string;
  readonly ok: true;
  readonly profile: FundProductProfile;
}

export interface FundProductFetchFailure {
  readonly code: string;
  readonly ok: false;
  readonly error: string;
}

export type FundProductFetchResult = FundProductFetchSuccess | FundProductFetchFailure;

export interface FundProductBatchOptions extends FundProductFetchOptions {
  readonly concurrency?: number;
}

/**
 * 批量抓取：去重、有界并发、按输入顺序返回 Map；单只失败不影响其他。
 * 非法代码不发起请求，直接返回 ok:false 条目。
 */
export async function fetchFundProductProfiles(
  codes: readonly string[],
  options: FundProductBatchOptions = {},
): Promise<Map<string, FundProductFetchResult>> {
  const unique = [...new Set(codes)];
  const byCode = new Map<string, FundProductFetchResult>();
  const concurrency = Math.max(1, Math.floor(
    Number.isFinite(options.concurrency) && (options.concurrency ?? 0) > 0
      ? options.concurrency as number
      : DEFAULT_FUND_PRODUCT_CONCURRENCY,
  ));
  const perProfile: FundProductFetchOptions = {
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    fetchImpl: options.fetchImpl,
    now: options.now,
  };

  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < unique.length) {
      const index = cursor;
      cursor += 1;
      const code = unique[index];
      if (typeof code !== 'string' || !FUND_CODE_RE.test(code)) {
        byCode.set(code, { code, ok: false, error: `非法基金代码：${String(code)}（需 6 位数字）` });
        continue;
      }
      if (options.signal?.aborted) {
        byCode.set(code, { code, ok: false, error: '请求已取消' });
        continue;
      }
      try {
        const profile = await fetchFundProductProfile(code, perProfile);
        byCode.set(code, { code, ok: true, profile });
      } catch (error) {
        byCode.set(code, { code, ok: false, error: errorMessage(error) });
      }
    }
  };

  const workerCount = Math.min(concurrency, unique.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const ordered = new Map<string, FundProductFetchResult>();
  for (const code of unique) {
    const result = byCode.get(code);
    if (result) ordered.set(code, result);
  }
  return ordered;
}
