/**
 * Batch33 股票复权日线 Provider 适配（东方财富 kline + 腾讯 newfqkline）。
 *
 * 只复用既有网络工具与既有 ETF 解析器：
 * - 请求经 runWithEastmoneyRequestLimit（4 in-flight / 150ms 起点间隔）和
 *   fetchWithTransientRetry → fetchWithTauriTransport（Tauri 原生通道 / 浏览器 fetch）。
 * - 东方财富 push2his kline（fqt=0 不复权 / 1 前复权 / 2 后复权）沿用
 *   `parseEastmoneyScanDailyPage`（f51..f57 字段序），不修改 ETF 代码。
 * - 腾讯使用 `newfqkline/get`（`bfq`/`qfq`/`hfq`，返回 qfqday/hfqday/day），
 *   提供真实成交额（第 8 列，万元 → 元）且最新行连续；旧 `fqkline/get` 缺少成交额，
 *   且 2026-12-31 实测 hfq 最新行异常（600000 由 151.596 跳至 109.77，-27.59%），
 *   因此不作为本 Provider 路径（见 docs/evidence/stock-screener/history-adjustment-20261231）。
 *
 * 不新增 Provider；单一序列始终来自单一 Provider 的单一响应，不跨源拼接。
 */

import { parseEastmoneyScanDailyPage } from '../etf-screener/eastmoney-scan-source';
import { fetchWithTransientRetry } from '../etf-screener/eastmoney-request';
import { runWithEastmoneyRequestLimit } from '../etf-screener/eastmoney-request-limit';
import type { DailyBar } from '../etf-screener/history';
import type { StockAdjustment, StockExchange } from './stock-history-contract';
import {
  normalizeStockBar,
  StockHistoryError,
  type StockHistoryErrorCode,
} from './stock-history-validation';

export const EASTMONEY_STOCK_KLINE_URL = 'https://push2his.eastmoney.com/api/qt/stock/kline/get';
export const TENCENT_STOCK_KLINE_URL = 'https://ifzq.gtimg.cn/appstock/app/newfqkline/get';
export const STOCK_HISTORY_TIMEOUT_MS = 12_000;
export const TENCENT_STOCK_HISTORY_COUNT = 2000;
const EASTMONEY_STOCK_KLINE_UT = 'fa5fd1943c7b386f172d6893dbbd1d0c';

const EASTMONEY_FQT: Readonly<Record<StockAdjustment, string>> = Object.freeze({
  none: '0',
  qfq: '1',
  hfq: '2',
});

const TENCENT_ADJUST_PARAM: Readonly<Record<StockAdjustment, string>> = Object.freeze({
  none: 'bfq',
  qfq: 'qfq',
  hfq: 'hfq',
});

const TENCENT_DAY_KEY: Readonly<Record<StockAdjustment, string>> = Object.freeze({
  none: 'day',
  qfq: 'qfqday',
  hfq: 'hfqday',
});

const TENCENT_ADJUSTMENT_KEYS = ['day', 'qfqday', 'hfqday'] as const;

export type StockHistoryProviderId = 'eastmoney' | 'tencent';

export interface StockHistoryProviderExpectation {
  readonly code: string;
  readonly exchange: StockExchange;
  readonly adjustment: StockAdjustment;
}

export interface StockHistoryProvider {
  readonly id: StockHistoryProviderId;
  readonly provider: '东方财富' | '腾讯行情';
  readonly parserVersion: string;
  readonly sourceLabel: string;
  buildUrl(code: string, exchange: StockExchange, adjustment: StockAdjustment): string;
  parse(payload: unknown, expected: StockHistoryProviderExpectation): readonly DailyBar[];
  /** 校验请求来源 URL 的复权参数与请求口径一致（防止 URL 构造/缓存串口径）。 */
  assertSourceAdjustment(sourceUrl: string, adjustment: StockAdjustment): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function stockSymbol(code: string, exchange: StockExchange): string {
  return `${exchange === 'SSE' ? 'sh' : 'sz'}${code}`;
}

export function eastmoneyStockSecid(code: string, exchange: StockExchange): string {
  return `${exchange === 'SSE' ? '1.' : '0.'}${code}`;
}

export function eastmoneyStockKlineUrl(code: string, exchange: StockExchange, adjustment: StockAdjustment): string {
  const params = new URLSearchParams({
    secid: eastmoneyStockSecid(code, exchange),
    fields1: 'f1,f2,f3,f4,f5,f6',
    fields2: 'f51,f52,f53,f54,f55,f56,f57',
    ut: EASTMONEY_STOCK_KLINE_UT,
    klt: '101',
    fqt: EASTMONEY_FQT[adjustment],
    beg: '0',
    end: '20500101',
    lmt: '1000000',
  });
  return `${EASTMONEY_STOCK_KLINE_URL}?${params.toString()}`;
}

export function tencentStockKlineUrl(code: string, exchange: StockExchange, adjustment: StockAdjustment): string {
  const param = [
    stockSymbol(code, exchange),
    'day',
    '',
    '',
    String(TENCENT_STOCK_HISTORY_COUNT),
    TENCENT_ADJUST_PARAM[adjustment],
  ].join(',');
  return `${TENCENT_STOCK_KLINE_URL}?param=${encodeURIComponent(param)}`;
}

/**
 * 解析东方财富 push2his kline 股票响应：复用既有 ETF 解析器，再施加股票级严格校验。
 * 东方财富响应不回显 fqt（复权标记由请求 URL 参数与调用方口径绑定），
 * 代码不匹配、rc 异常、解析失败或 OHLCV 缺失/非法一律拒绝。
 */
export function parseEastmoneyStockKlinePayload(
  payload: unknown,
  expected: StockHistoryProviderExpectation,
): readonly DailyBar[] {
  if (!isRecord(payload)) {
    throw new StockHistoryError('INVALID_PROVIDER_PAYLOAD', '东方财富股票历史响应无效');
  }
  if (payload.rc !== undefined && payload.rc !== 0) {
    throw new StockHistoryError('INVALID_PROVIDER_PAYLOAD', `东方财富股票历史响应 rc=${String(payload.rc)}`);
  }
  const data = payload.data;
  if (!isRecord(data) || typeof data.code !== 'string' || data.code.trim() !== expected.code) {
    throw new StockHistoryError(
      'CODE_MISMATCH',
      `东方财富股票历史代码不匹配：期望 ${expected.code}，响应 ${isRecord(data) ? String(data.code) : '(missing)'}`,
    );
  }
  let parsed: DailyBar[];
  try {
    parsed = parseEastmoneyScanDailyPage(payload, expected.code);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new StockHistoryError('INVALID_PROVIDER_PAYLOAD', message);
  }
  return Object.freeze(parsed.map((bar, index) => normalizeStockBar({
    date: bar.date,
    close: bar.close,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    volume: bar.volume,
    amount: bar.amount,
  }, index)));
}

function parseTencentNumber(value: unknown, field: string, label: string): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const text = value.trim();
    if (text !== '' && /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) {
      const parsed = Number(text);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  throw new StockHistoryError('INVALID_OHLCV', `腾讯股票历史 ${label} ${field} 数值无效`);
}

/**
 * 解析腾讯 newfqkline 股票响应。
 * 列序：[date, open, close, high, low, volume(手), {}, turnoverRate?, amount(万元), ...]。
 * 复权标记强校验：响应必须返回与请求口径一致的键（day/qfqday/hfqday），
 * 其他复权键出现即拒绝；qt 回显中的代码若存在必须与请求一致。
 */
export function parseTencentStockKlinePayload(
  payload: unknown,
  expected: StockHistoryProviderExpectation,
): readonly DailyBar[] {
  if (!isRecord(payload)) {
    throw new StockHistoryError('INVALID_PROVIDER_PAYLOAD', '腾讯股票历史响应无效');
  }
  if (payload.code !== 0) {
    const msg = typeof payload.msg === 'string' && payload.msg.trim() !== '' ? `（${payload.msg.trim()}）` : '';
    throw new StockHistoryError('INVALID_PROVIDER_PAYLOAD', `腾讯股票历史响应 code=${String(payload.code)}${msg}`);
  }
  if (payload.msg !== undefined && payload.msg !== null && payload.msg !== '') {
    throw new StockHistoryError('INVALID_PROVIDER_PAYLOAD', `腾讯股票历史响应 msg=${String(payload.msg)}`);
  }
  if (!isRecord(payload.data)) {
    throw new StockHistoryError('INVALID_PROVIDER_PAYLOAD', '腾讯股票历史响应缺少 data');
  }
  const symbol = stockSymbol(expected.code, expected.exchange);
  const entry = payload.data[symbol];
  if (!isRecord(entry)) {
    throw new StockHistoryError('INVALID_PROVIDER_PAYLOAD', `腾讯股票历史响应缺少代码 ${symbol}`);
  }

  const expectedKey = TENCENT_DAY_KEY[expected.adjustment];
  for (const key of TENCENT_ADJUSTMENT_KEYS) {
    if (key === expectedKey) continue;
    const rows = entry[key];
    if (Array.isArray(rows) && rows.length > 0) {
      throw new StockHistoryError(
        'ADJUSTMENT_MISMATCH',
        `腾讯股票历史复权标记不符：请求 ${expected.adjustment}（${expectedKey}），响应包含 ${key}`,
      );
    }
  }
  const rows = entry[expectedKey];
  if (!Array.isArray(rows)) {
    throw new StockHistoryError(
      'ADJUSTMENT_MISMATCH',
      `腾讯股票历史缺少 ${expectedKey}（请求复权口径 ${expected.adjustment}）`,
    );
  }
  if (rows.length === 0) {
    throw new StockHistoryError('INSUFFICIENT_HISTORY', `腾讯股票历史 ${symbol} 返回空列表`);
  }

  const qt = entry.qt;
  if (isRecord(qt)) {
    const qtRow = qt[symbol];
    if (Array.isArray(qtRow) && typeof qtRow[2] === 'string' && qtRow[2].trim() !== ''
      && qtRow[2].trim() !== expected.code) {
      throw new StockHistoryError(
        'CODE_MISMATCH',
        `腾讯股票历史代码不匹配：期望 ${expected.code}，qt 回显 ${qtRow[2].trim()}`,
      );
    }
  }

  const bars: DailyBar[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (!Array.isArray(row) || row.length < 9) {
      throw new StockHistoryError('INVALID_PROVIDER_PAYLOAD', `腾讯股票历史第 ${index + 1} 行字段不足`);
    }
    const rawDate = row[0];
    const label = typeof rawDate === 'string' && rawDate.trim() !== '' ? rawDate.trim() : `第 ${index + 1} 行`;
    const open = parseTencentNumber(row[1], '开盘价', label);
    const close = parseTencentNumber(row[2], '收盘价', label);
    const high = parseTencentNumber(row[3], '最高价', label);
    const low = parseTencentNumber(row[4], '最低价', label);
    const volume = parseTencentNumber(row[5], '成交量', label);
    const amountWan = parseTencentNumber(row[8], '成交额', label);
    // 第 8 列为源端成交额，单位万元；换算为元（与东方财富 f57 元一致），不由 close×volume 推导。
    const amount = Math.round(amountWan * 10_000);
    let bar: DailyBar;
    try {
      bar = normalizeStockBar({ date: rawDate, close, open, high, low, volume, amount }, index);
    } catch (error) {
      if (error instanceof StockHistoryError) throw error;
      throw new StockHistoryError('INVALID_BAR', `腾讯股票历史第 ${index + 1} 行无效`);
    }
    bars.push(bar);
  }
  return Object.freeze(bars);
}

const eastmoneyProvider: StockHistoryProvider = Object.freeze({
  id: 'eastmoney' as const,
  provider: '东方财富' as const,
  parserVersion: 'eastmoney-stock-kline-v1',
  sourceLabel: '东方财富股票历史',
  buildUrl: eastmoneyStockKlineUrl,
  parse: parseEastmoneyStockKlinePayload,
  assertSourceAdjustment(sourceUrl: string, adjustment: StockAdjustment): void {
    let url: URL;
    try {
      url = new URL(sourceUrl);
    } catch {
      throw new StockHistoryError('ADJUSTMENT_MISMATCH', `东方财富股票历史来源 URL 无效：${sourceUrl}`);
    }
    if (url.searchParams.get('fqt') !== EASTMONEY_FQT[adjustment]) {
      throw new StockHistoryError(
        'ADJUSTMENT_MISMATCH',
        `东方财富股票历史 fqt 与请求口径不一致：请求 ${adjustment}（fqt=${EASTMONEY_FQT[adjustment]}），URL fqt=${String(url.searchParams.get('fqt'))}`,
      );
    }
  },
});

const tencentProvider: StockHistoryProvider = Object.freeze({
  id: 'tencent' as const,
  provider: '腾讯行情' as const,
  parserVersion: 'tencent-newfqkline-stock-v1',
  sourceLabel: '腾讯股票历史',
  buildUrl: tencentStockKlineUrl,
  parse: parseTencentStockKlinePayload,
  assertSourceAdjustment(sourceUrl: string, adjustment: StockAdjustment): void {
    let url: URL;
    try {
      url = new URL(sourceUrl);
    } catch {
      throw new StockHistoryError('ADJUSTMENT_MISMATCH', `腾讯股票历史来源 URL 无效：${sourceUrl}`);
    }
    const param = url.searchParams.get('param') ?? '';
    const parts = param.split(',');
    if (parts.length < 6 || parts[5] !== TENCENT_ADJUST_PARAM[adjustment]) {
      throw new StockHistoryError(
        'ADJUSTMENT_MISMATCH',
        `腾讯股票历史复权参数与请求口径不一致：请求 ${adjustment}（${TENCENT_ADJUST_PARAM[adjustment]}），URL param=${param}`,
      );
    }
  },
});

/** Provider 优先级与 index-level-source 一致：东方财富优先，腾讯回退。 */
export const STOCK_HISTORY_PROVIDERS: readonly StockHistoryProvider[] = Object.freeze([
  eastmoneyProvider,
  tencentProvider,
]);

export type StockHistoryFetchImpl = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** 连续 Provider 级传输/账户故障达到该阈值后，才在 cooldown 内短路该 Provider。 */
export const STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD = 2;
/** Provider 级退避时长（短 cooldown）：到期后自动恢复一次探测。 */
export const STOCK_HISTORY_PROVIDER_COOLDOWN_MS = 60_000;

export interface StockProviderCooldownOptions {
  readonly nowMs?: () => number;
  readonly threshold?: number;
  readonly cooldownMs?: number;
}

export interface StockProviderCooldownSkip {
  readonly code: StockHistoryErrorCode;
  readonly message: string;
}

interface StockProviderHealthEntry {
  readonly consecutiveTransportFailures: number;
  readonly retryAt?: number;
  readonly lastFailureCode?: StockHistoryErrorCode;
  readonly lastFailureMessage?: string;
}

/**
 * 股票历史 Provider 的进程内有界退避（仅作用于 stock-history 路径）。
 * 只统计 Provider 级传输/账户故障（未拿到 HTTP 响应的请求失败、超时、明确的
 * 连接/TLS 标记），连续达到阈值才在短 cooldown 内跳过该 Provider 的重复尝试；
 * 单只股票的 HTTP 状态错误、解析/代码/复权/数据无效错误与取消都不计入，
 * 成功响应（HTTP 到达或载荷解析成功）会重置连续失败计数。
 */
export class StockProviderCooldown {
  private readonly entries = new Map<StockHistoryProviderId, StockProviderHealthEntry>();
  private readonly nowMs: () => number;
  private readonly threshold: number;
  private readonly cooldownMs: number;

  constructor(options: StockProviderCooldownOptions = {}) {
    this.nowMs = options.nowMs ?? Date.now;
    this.threshold = options.threshold ?? STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD;
    this.cooldownMs = options.cooldownMs ?? STOCK_HISTORY_PROVIDER_COOLDOWN_MS;
  }

  /** 处于 cooldown 时返回跳过原因；到期自动失效以便恢复探测。 */
  activeSkip(providerId: StockHistoryProviderId): StockProviderCooldownSkip | undefined {
    const entry = this.entries.get(providerId);
    if (!entry || entry.retryAt === undefined) return undefined;
    if (entry.retryAt <= this.nowMs()) {
      // 到期只解除短路，保留连续失败计数：探测再失败会立即重新打开冷却。
      const { retryAt: _expired, ...rest } = entry;
      this.entries.set(providerId, rest);
      return undefined;
    }
    return {
      code: entry.lastFailureCode ?? 'PROVIDER_HTTP_ERROR',
      message: entry.lastFailureMessage ?? '传输故障冷却中',
    };
  }

  isOpen(providerId: StockHistoryProviderId): boolean {
    return this.activeSkip(providerId) !== undefined;
  }

  /** 记录一次 Provider 级传输/账户故障；连续达到阈值时打开 cooldown。 */
  recordTransportFailure(
    providerId: StockHistoryProviderId,
    code: StockHistoryErrorCode,
    message: string,
  ): boolean {
    const previous = this.entries.get(providerId);
    const consecutive = (previous?.consecutiveTransportFailures ?? 0) + 1;
    const next: StockProviderHealthEntry = {
      consecutiveTransportFailures: consecutive,
      ...(previous?.retryAt !== undefined ? { retryAt: previous.retryAt } : {}),
      lastFailureCode: code,
      lastFailureMessage: message,
      ...(consecutive >= this.threshold ? { retryAt: this.nowMs() + this.cooldownMs } : {}),
    };
    this.entries.set(providerId, next);
    return consecutive >= this.threshold;
  }

  /** Provider 有响应（HTTP 到达或载荷解析成功）：传输可达，清除连续故障与冷却。 */
  recordResponse(providerId: StockHistoryProviderId): void {
    this.entries.delete(providerId);
  }

  reset(): void {
    this.entries.clear();
  }
}

const defaultStockProviderCooldown = new StockProviderCooldown();

export function createStockProviderCooldown(options: StockProviderCooldownOptions = {}): StockProviderCooldown {
  return new StockProviderCooldown(options);
}

export function getDefaultStockProviderCooldown(): StockProviderCooldown {
  return defaultStockProviderCooldown;
}

/** 清除默认进程内退避状态（测试隔离用；不触碰任何持久化存储）。 */
export function resetStockProviderCooldown(): void {
  defaultStockProviderCooldown.reset();
}

/** 缺省使用进程内单例；`null` 显式关闭退避。 */
export function resolveStockProviderCooldown(
  option: StockProviderCooldown | null | undefined,
): StockProviderCooldown | undefined {
  if (option === null) return undefined;
  return option ?? defaultStockProviderCooldown;
}

/**
 * 默认 fetchWithTransientRetry 在 HTTP 状态失败（含重试耗尽）时抛出的错误文案：
 * 属于 Provider 有 HTTP 响应的单只错误，不得计入传输故障。
 */
function isExhaustedHttpResponseMessage(message: string): boolean {
  return /\bHTTP \d{3}\b/.test(message) || message.includes('请求重试次数已用尽');
}

export interface StockHistoryTransportOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** 测试注入；默认 fetchWithTransientRetry（内部走 fetchWithTauriTransport）。 */
  readonly fetchImpl?: StockHistoryFetchImpl;
  /** 测试注入独立退避实例；缺省进程内单例，`null` 显式关闭。 */
  readonly providerCooldown?: StockProviderCooldown | null;
}

function linkAbortSignal(external: AbortSignal | undefined, timeoutMs: number): {
  controller: AbortController;
  cleanup: () => void;
  timedOut: () => boolean;
} {
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  if (external) {
    if (external.aborted) onExternalAbort();
    else external.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  return {
    controller,
    cleanup: () => {
      clearTimeout(timer);
      external?.removeEventListener('abort', onExternalAbort);
    },
    timedOut: () => timedOut,
  };
}

/**
 * 从单一 Provider 获取并解析股票历史载荷。复用共享请求限流、瞬时失败重试与超时/取消；
 * 任何网络/HTTP/JSON 错误转为 StockHistoryError，由上层回退下一 Provider。
 */
export async function fetchStockHistoryPayload(
  provider: StockHistoryProvider,
  url: string,
  options: StockHistoryTransportOptions = {},
): Promise<unknown> {
  if (options.signal?.aborted) throw new StockHistoryError('ABORTED', '请求已取消');
  const timeoutMs = options.timeoutMs ?? STOCK_HISTORY_TIMEOUT_MS;
  const cooldown = resolveStockProviderCooldown(options.providerCooldown);
  const { controller, cleanup, timedOut } = linkAbortSignal(options.signal, timeoutMs);
  const request: StockHistoryFetchImpl = options.fetchImpl
    ?? ((input, init) => fetchWithTransientRetry(input, init ?? {}, provider.sourceLabel));
  let transportFailure = false;
  try {
    return await runWithEastmoneyRequestLimit(controller.signal, async () => {
      if (options.signal?.aborted) throw new StockHistoryError('ABORTED', '请求已取消');
      let response: Response;
      try {
        response = await request(url, { cache: 'no-store', signal: controller.signal });
      } catch (error) {
        if (options.signal?.aborted) throw new StockHistoryError('ABORTED', '请求已取消');
        if (timedOut()) {
          transportFailure = true;
          throw new StockHistoryError('PROVIDER_TIMEOUT', `${provider.sourceLabel}请求超时（${timeoutMs}ms）`);
        }
        if (error instanceof StockHistoryError) throw error;
        const message = error instanceof Error ? error.message : String(error);
        if (!isExhaustedHttpResponseMessage(message)) transportFailure = true;
        throw new StockHistoryError('PROVIDER_HTTP_ERROR', `${provider.sourceLabel}请求失败：${message}`);
      }
      if (!response.ok) {
        try { await response.body?.cancel(); } catch { /* 保留 HTTP 状态为主错误 */ }
        // 收到 HTTP 响应说明传输可达：单只 HTTP 错误不计入传输故障，但会重置连续失败计数。
        cooldown?.recordResponse(provider.id);
        throw new StockHistoryError('PROVIDER_HTTP_ERROR', `${provider.sourceLabel} HTTP ${response.status}`);
      }
      let text: string;
      try {
        text = await response.text();
      } catch (error) {
        if (options.signal?.aborted) throw new StockHistoryError('ABORTED', '请求已取消');
        if (timedOut()) {
          transportFailure = true;
          throw new StockHistoryError('PROVIDER_TIMEOUT', `${provider.sourceLabel}响应读取超时（${timeoutMs}ms）`);
        }
        transportFailure = true;
        const message = error instanceof Error ? error.message : String(error);
        throw new StockHistoryError('PROVIDER_HTTP_ERROR', `${provider.sourceLabel}响应读取失败：${message}`);
      }
      let payload: unknown;
      try {
        payload = JSON.parse(text) as unknown;
      } catch {
        // 响应已到达但内容无法解析：属于单只解析错误，不触发退避。
        cooldown?.recordResponse(provider.id);
        throw new StockHistoryError('INVALID_PROVIDER_PAYLOAD', `${provider.sourceLabel}返回内容不是有效 JSON`);
      }
      cooldown?.recordResponse(provider.id);
      return payload;
    });
  } catch (error) {
    if (options.signal?.aborted) {
      // 取消既不触发退避也不重置已有 Provider 状态。
      throw new StockHistoryError('ABORTED', '请求已取消');
    }
    if (transportFailure) {
      const recorded = error instanceof StockHistoryError
        ? error
        : new StockHistoryError('PROVIDER_HTTP_ERROR', error instanceof Error ? error.message : String(error));
      cooldown?.recordTransportFailure(provider.id, recorded.code, recorded.message);
    }
    if (timedOut()) throw new StockHistoryError('PROVIDER_TIMEOUT', `${provider.sourceLabel}请求超时（${timeoutMs}ms）`);
    if (error instanceof StockHistoryError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new StockHistoryError('PROVIDER_HTTP_ERROR', `${provider.sourceLabel}请求失败：${message}`);
  } finally {
    cleanup();
  }
}
