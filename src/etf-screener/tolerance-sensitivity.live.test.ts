/** P0 真实 ETF 容差敏感性专项（生产多源不复权历史）。
 *
 * 显式运行（本机 Node/undici 需 ipv4first，见 docs/ETF_SCANNER_LIVE_EVIDENCE_20261208.md）：
 *   ETF_TOLERANCE_LIVE=1 NODE_OPTIONS=--dns-result-order=ipv4first npx vitest run src/etf-screener/tolerance-sensitivity.live.test.ts
 *
 * 数据获取复用生产公开入口，不再硬编码东方财富 push2his：
 *   - fetchLatestQuote：东方财富 → 腾讯行情 → 百度行情（百度无可信时间戳，下游 fail closed）；
 *   - fetchConfirmedTechnicalHistory('daily', quote, { allowBaoStock: true, requirements })：
 *     东方财富 → BaoStock/腾讯行情（顺序由生产 noAdjustHistoryProviderOrder 按默认 filter minBars 决定），
 *     每只 ETF 只接受一条完整、同源、不复权日线序列（百度历史为前复权，生产明确拒绝混用）；
 *   - 周线/月线由同一日线序列经生产 aggregateWeekly/aggregateMonthly + selectConfirmedMacdBars 确认；
 *   - MACD、生产快照、生产周期准入与规则求值使用 calculateMacdHistoryFromConfirmedSeries /
 *     buildPeriodSnapshot / evaluatePeriod / evaluateRule / computeEpsilon。
 * 生产入口不返回请求证据：测试在调用期间临时包装 globalThis.fetch 记录每次请求的
 * URL/参数/HTTP 状态/原始响应字节 SHA256/错误，并在 finally 恢复，不改生产代码。
 * 不写入仓库数据文件，不调整默认容差；外部源失败保留为 FAILED/MISSING/UNKNOWN。
 */
declare const process: { env: Record<string, string | undefined> };

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  calculateMacdHistoryFromConfirmedSeries,
  MIN_MACD_BARS,
  selectConfirmedMacdBars,
  type MacdHistoryPoint,
  type MacdQuoteContext,
} from '../macd';
import {
  fetchConfirmedTechnicalHistory,
  fetchLatestQuote,
  fetchNoAdjustTechnicalHistoryFromProvider,
  noAdjustHistoryProviderOrder,
  type HistoryDepthRequirements,
  type MarketQuote,
  type MarketQuoteRequest,
  type NoAdjustHistoryProvider,
} from '../market-data';
import type {
  ConfirmedTechnicalSeries,
  TechnicalInterval,
  TechnicalQuoteSource,
} from '../technical-state/types';
import { aggregateMonthly, aggregateWeekly } from './aggregate';
import { computeEpsilon, evaluatePeriod, evaluateRule, type PeriodVerdict } from './filter';
import type { DailyBar } from './history';
import { defaultFilterConfig, TOLERANCE_VALUE, TOLERANCE_VERSION } from './presets';
import { buildPeriodSnapshot, HISTORY_TAIL_LENGTH } from './snapshot';
import type { MacdHistorySnapshotPoint, PeriodMetricSnapshot, Rule } from './types';

const ADJUSTMENT = 'none';
const LIVE_SOURCE_LABEL = 'production multi-source (fetchLatestQuote + fetchConfirmedTechnicalHistory)';
const CANDIDATE_TOLERANCES = [5e-5, 1e-4, 2e-4, 5e-4] as const;
const MIN_LIVE_DAILY_BARS = 1800;
const SAMPLE: Array<[string, 'SH' | 'SZ', string]> = [
  ['510300', 'SH', '沪深300ETF'],
  ['159915', 'SZ', '创业板ETF'],
  ['512880', 'SH', '证券ETF'],
  ['510050', 'SH', 'ETF-510050'],
  ['513100', 'SH', '纳指ETF'],
];
const SENSITIVITY_METRICS = [
  'difNearZero', 'spreadNearZero', 'crossUp', 'crossDown', 'histogramUp', 'histogramDown',
] as const;
const QUOTE_PROVIDER_ORDER = ['东方财富', '腾讯行情', '百度行情'] as const;
const ALLOWED_HISTORY_SOURCES: readonly TechnicalQuoteSource[] = ['东方财富', '腾讯行情', 'BaoStock'];
const REQUEST_PROVIDERS = ['东方财富', '腾讯行情', '百度行情', 'unknown'] as const;
const HISTORY_REQUEST_HOSTS = new Set(['push2his.eastmoney.com', 'ifzq.gtimg.cn']);
const SHANGHAI_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

type RequestProvider = typeof REQUEST_PROVIDERS[number];
type RequestKind = 'quote' | 'history';

interface RequestEvidence {
  sequence: number;
  kind: RequestKind;
  provider: RequestProvider;
  requestedAt: string;
  url: string;
  params: Record<string, string>;
  httpStatus: number | null;
  responseSha256: string | null;
  error?: string;
}

interface CaptureOutcome<T> {
  value?: T;
  error?: unknown;
  requests: RequestEvidence[];
}

interface LiveFailureDetail {
  code: string;
  exchange: 'SH' | 'SZ';
  initialRequestedAt: string;
  quoteSource: string | null;
  lastError: string;
  requests: RequestEvidence[];
}

interface RequestEvidenceSummary {
  code: string;
  exchange: 'SH' | 'SZ';
  requestedAt: string;
  requests: RequestEvidence[];
}

interface LiveFailureReport {
  runAt: string;
  status: 'FAILED';
  source: string;
  adjustment: string;
  historyProviderOrder: readonly string[];
  error: string;
  requestEvidence: RequestEvidenceSummary[];
}

interface SourceFailure {
  provider: string;
  kind: RequestKind;
  endpoint: string;
  httpStatus: number | null;
  error: string;
}

interface EtfLiveFetchResult {
  requestedAt: string;
  quote: MarketQuote;
  series: ConfirmedTechnicalSeries;
  historySource: TechnicalQuoteSource;
  requests: RequestEvidence[];
  failedSources: SourceFailure[];
  historyProviderOrder: readonly string[];
}

interface EtfSourceReport {
  code: string;
  exchange: 'SH' | 'SZ';
  name: string;
  requestedAt: string;
  quoteSource: string;
  quoteTradingDate: string | null;
  quoteTime: string | null;
  historySource: string;
  adjustment: string;
  sourceFirstDate: string;
  sourceLastDate: string;
  sourceBarCount: number;
  confirmedFirstDate: string;
  confirmedLastDate: string;
  dailyExcludedInProgressBar: boolean;
  failedSources: SourceFailure[];
  requestCount: number;
}

interface PreparedInterval {
  bars: DailyBar[];
  history: MacdHistoryPoint[];
  excludedInProgressBar: boolean;
  productionSnapshot: PeriodMetricSnapshot;
}

interface SensitivityCounts {
  difNearZero: number;
  spreadNearZero: number;
  crossUp: number;
  crossDown: number;
  histogramUp: number;
  histogramDown: number;
}

interface ToleranceStats extends SensitivityCounts {
  tolerance: number;
}

interface ProductionAdmission {
  status: 'APPLICABLE' | 'NOT_APPLICABLE';
  minBars: number;
  confirmedBars: number;
  evaluatePeriodVerdict: PeriodVerdict;
}

interface SummarizeContext {
  confirmedBars: number;
  excludedInProgressBar: boolean;
  historySource: string;
  quoteSource: string;
  adjustment: string;
  productionSnapshot?: PeriodMetricSnapshot;
  sourceFirstDate?: string;
  sourceLastDate?: string;
  sourceBarCount?: number;
}

interface SummarizedObservation {
  code: string;
  name: string;
  interval: TechnicalInterval;
  historySource: string;
  quoteSource: string;
  adjustment: string;
  confirmedBars: number;
  macdReadyBars: number;
  excludedInProgressBar: boolean;
  sourceFirstDate: string;
  sourceLastDate: string;
  sourceBarCount: number;
  confirmedFirstDate: string;
  confirmedLastDate: string;
  firstDate: string;
  lastDate: string;
  latestClose: number;
  productionAdmission: ProductionAdmission;
  productionSnapshotParityVerified: boolean;
  productionRuleParityVerified: true;
  byTolerance: ToleranceStats[];
  changesVsCurrentDefault: Array<{
    tolerance: number;
    difNearZeroDelta: number;
    spreadNearZeroDelta: number;
    crossUpDelta: number;
    crossDownDelta: number;
    histogramUpDelta: number;
    histogramDownDelta: number;
  }>;
}

type ValidMacdPoint = MacdHistoryPoint & { dif: number; dea: number; histogram: number };

const DIF_NEAR_ZERO_RULE: Rule = {
  kind: 'compare',
  left: { kind: 'metric', metric: 'dif', lagBars: 0, transform: 'abs' },
  op: 'lte',
  right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' },
};
const SPREAD_NEAR_ZERO_RULE: Rule = {
  kind: 'compare',
  left: { kind: 'metric', metric: 'dif', lagBars: 0 },
  op: 'eq',
  right: { kind: 'metric', metric: 'dea', lagBars: 0 },
};
const CROSS_UP_RULE: Rule = { kind: 'cross', metric: 'histogram', direction: 'up', withinBars: 1 };
const CROSS_DOWN_RULE: Rule = { kind: 'cross', metric: 'histogram', direction: 'down', withinBars: 1 };
const HISTOGRAM_UP_RULE: Rule = {
  kind: 'compare',
  left: { kind: 'metric', metric: 'histogram', lagBars: 0 },
  op: 'gt',
  right: { kind: 'metric', metric: 'histogram', lagBars: 1 },
};
const HISTOGRAM_DOWN_RULE: Rule = {
  kind: 'compare',
  left: { kind: 'metric', metric: 'histogram', lagBars: 0 },
  op: 'lt',
  right: { kind: 'metric', metric: 'histogram', lagBars: 1 },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidCalendarDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function shanghaiDate(isoTimestamp: string): string {
  const date = new Date(isoTimestamp);
  if (!Number.isFinite(date.getTime())) throw new Error(`无效请求时间：${isoTimestamp}`);
  const parts = SHANGHAI_DATE_FORMATTER.formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  const result = `${get('year')}-${get('month')}-${get('day')}`;
  if (!isValidCalendarDate(result)) throw new Error(`无法解析上海日期：${isoTimestamp}`);
  return result;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function errorWithCause(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = (error as Error & { cause?: unknown }).cause;
  if (cause instanceof Error) {
    const code = (cause as Error & { code?: unknown }).code;
    return `${error.name}: ${error.message} (cause: ${code ? `${String(code)} ` : ''}${cause.message})`;
  }
  if (cause !== undefined) return `${error.name}: ${error.message} (cause: ${String(cause)})`;
  return `${error.name}: ${error.message}`;
}

function liveFailureError(detail: LiveFailureDetail, cause?: unknown): Error {
  const message = `${detail.code} 真实行情获取失败：${detail.lastError}；请求证据=${JSON.stringify(detail)}`;
  return cause === undefined ? new Error(message) : new Error(message, { cause });
}

function validMacdPoints(history: readonly MacdHistoryPoint[]): ValidMacdPoint[] {
  return history.filter((point): point is ValidMacdPoint =>
    point.formulaReady
    && Number.isFinite(point.close)
    && point.close > 0
    && typeof point.dif === 'number' && Number.isFinite(point.dif)
    && typeof point.dea === 'number' && Number.isFinite(point.dea)
    && typeof point.histogram === 'number' && Number.isFinite(point.histogram),
  );
}

function requireEpsilon(tolerance: number, close: number): number {
  const epsilon = computeEpsilon(tolerance, close);
  if (epsilon === undefined) throw new Error(`无法计算 epsilon：tolerance=${tolerance}, close=${close}`);
  return epsilon;
}

function toSnapshotPoint(point: ValidMacdPoint): MacdHistorySnapshotPoint {
  return {
    date: point.date,
    close: point.close,
    dif: point.dif,
    dea: point.dea,
    histogram: point.histogram,
    provisional: false,
  };
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function providerForHost(hostname: string): RequestProvider {
  if (hostname === 'push2his.eastmoney.com' || hostname === 'push2.eastmoney.com') return '东方财富';
  if (hostname === 'ifzq.gtimg.cn' || hostname === 'qt.gtimg.cn') return '腾讯行情';
  if (hostname === 'finance.pae.baidu.com' || hostname === 'sp0.baidu.com') return '百度行情';
  return 'unknown';
}

function kindForHost(hostname: string): RequestKind {
  return HISTORY_REQUEST_HOSTS.has(hostname) ? 'history' : 'quote';
}

/**
 * 在测试侧观察生产链路发出的所有 fetch：请求前建条目，记录原始响应字节 SHA256 与状态，
 * 失败记录带 cause 的错误文本；前序成功请求证据不会被后续失败覆盖。finally 必恢复原 fetch。
 */
async function captureFetchRequests<T>(
  operation: () => Promise<T>,
  fetchImpl?: typeof fetch,
): Promise<CaptureOutcome<T>> {
  const globalFetchHost = globalThis as unknown as { fetch: typeof fetch };
  const originalFetch = globalFetchHost.fetch;
  const delegate = fetchImpl ?? originalFetch;
  const requests: RequestEvidence[] = [];
  let sequence = 0;
  globalFetchHost.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    sequence += 1;
    const requestedAt = new Date().toISOString();
    const url = requestUrl(input);
    const parsed = new URL(url);
    const entry: RequestEvidence = {
      sequence,
      kind: kindForHost(parsed.hostname),
      provider: providerForHost(parsed.hostname),
      requestedAt,
      url: parsed.toString(),
      params: Object.fromEntries(parsed.searchParams.entries()),
      httpStatus: null,
      responseSha256: null,
    };
    requests.push(entry);
    try {
      const response = await delegate(input, init);
      entry.httpStatus = response.status;
      try {
        // 基于原始响应字节计算 SHA256，不重新序列化 JSON。
        const bytes = new Uint8Array(await response.clone().arrayBuffer());
        entry.responseSha256 = sha256Hex(bytes);
      } catch (bodyError) {
        entry.error = `响应体读取失败：${errorWithCause(bodyError)}`;
      }
      return response;
    } catch (error) {
      entry.error = errorWithCause(error);
      throw error;
    }
  }) as typeof fetch;
  try {
    return { value: await operation(), requests };
  } catch (error) {
    return { error, requests };
  } finally {
    globalFetchHost.fetch = originalFetch;
  }
}

function productionHistoryRequirements(): HistoryDepthRequirements {
  const config = defaultFilterConfig();
  return {
    ...(config.daily.enabled ? { minimumDailyBars: config.daily.minBars } : {}),
    ...(config.weekly.enabled ? { minimumWeeklyBars: config.weekly.minBars } : {}),
    ...(config.monthly.enabled ? { minimumMonthlyBars: config.monthly.minBars } : {}),
  };
}

function isTauriRuntime(): boolean {
  return Boolean((globalThis as { isTauri?: unknown }).isTauri);
}

function failedSourcesFromEvidence(
  requests: readonly RequestEvidence[],
  quoteSource: string,
  historySource: string,
): SourceFailure[] {
  const failures: SourceFailure[] = [];
  for (const request of requests) {
    const succeeded = request.error === undefined
      && request.httpStatus !== null
      && request.httpStatus >= 200
      && request.httpStatus < 300;
    if (!succeeded) {
      failures.push({
        provider: request.provider,
        kind: request.kind,
        endpoint: request.url,
        httpStatus: request.httpStatus,
        error: request.error ?? `HTTP ${String(request.httpStatus)}`,
      });
      continue;
    }
    const adopted = request.kind === 'history'
      ? request.provider === historySource
      : request.provider === quoteSource;
    if (!adopted) {
      failures.push({
        provider: request.provider,
        kind: request.kind,
        endpoint: request.url,
        httpStatus: request.httpStatus,
        error: '生产链路未采用该响应（身份、解析或回退规则拒绝）',
      });
    }
  }
  return failures;
}

/**
 * BaoStock 生产通道经 Tauri invoke 调用 fetch_baostock_etf_daily_history。
 * Node/Vitest 验收环境没有 Tauri 宿主，生产回退链在该来源处会失败；
 * 当生产顺序中 BaoStock 排在最终胜出源之前时，如实记为失败来源（不伪造成功）。
 */
function tauriProviderFailures(
  fallbackOrder: readonly NoAdjustHistoryProvider[],
  historySource: string,
  tauriRuntime: boolean,
): SourceFailure[] {
  if (tauriRuntime) return [];
  const winnerIndex = fallbackOrder.indexOf(historySource as NoAdjustHistoryProvider);
  if (winnerIndex <= 0) return [];
  return fallbackOrder
    .slice(0, winnerIndex)
    .filter((provider) => provider === 'BaoStock')
    .map((provider) => ({
      provider,
      kind: 'history' as const,
      endpoint: 'tauri://invoke/fetch_baostock_etf_daily_history',
      httpStatus: null,
      error: 'BaoStock 经 Tauri invoke 调用，当前 Node 验收环境无 Tauri 宿主，生产链路该来源失败',
    }));
}

/** 保留测试侧防御校验：真实日历日期、严格升序、正收盘价、不得晚于可信交易日与请求上海日。 */
function assertConfirmedDailySeries(
  bars: readonly DailyBar[],
  tradingDate: string | undefined,
  requestedAt: string,
): void {
  if (!tradingDate || !isValidCalendarDate(tradingDate)) {
    throw new Error('缺少可信源端交易日期，拒绝确认历史序列');
  }
  const requestDate = shanghaiDate(requestedAt);
  if (bars.length === 0) throw new Error('不复权日线为空');
  let previousDate = '';
  for (const bar of bars) {
    if (!isValidCalendarDate(bar.date)) throw new Error(`无效日线日期：${String(bar.date)}`);
    if (bar.date <= previousDate) throw new Error(`日线未严格升序或重复：${bar.date}`);
    if (!Number.isFinite(bar.close) || bar.close <= 0) throw new Error(`无效收盘价：${String(bar.close)}`);
    if (bar.date > tradingDate) throw new Error(`日线日期晚于可信交易日期：${bar.date} > ${tradingDate}`);
    if (bar.date > requestDate) throw new Error(`日线日期晚于请求日期：${bar.date} > ${requestDate}`);
    previousDate = bar.date;
  }
}

async function fetchEtfLiveHistory(
  code: string,
  exchange: 'SH' | 'SZ',
  fetchImpl?: typeof fetch,
): Promise<EtfLiveFetchResult> {
  const request: MarketQuoteRequest = { code, market: exchange === 'SH' ? '沪市' : '深市' };
  const requirements = productionHistoryRequirements();
  const fallbackOrder = noAdjustHistoryProviderOrder(requirements);
  const historyProviderOrder = ['东方财富', ...fallbackOrder];
  const requestedAt = new Date().toISOString();
  let quote: MarketQuote | undefined;
  let normalized: Awaited<ReturnType<typeof fetchConfirmedTechnicalHistory>> | undefined;
  const outcome = await captureFetchRequests(async () => {
    quote = await fetchLatestQuote(request);
    normalized = await fetchConfirmedTechnicalHistory(request, 'daily', quote, undefined, {
      allowBaoStock: true,
      requirements,
    });
  }, fetchImpl);
  const requests = outcome.requests;
  if (outcome.error !== undefined) {
    throw liveFailureError({
      code,
      exchange,
      initialRequestedAt: requestedAt,
      quoteSource: quote?.source ?? null,
      lastError: errorWithCause(outcome.error),
      requests,
    }, outcome.error);
  }
  if (!quote) {
    throw liveFailureError({
      code,
      exchange,
      initialRequestedAt: requestedAt,
      quoteSource: null,
      lastError: '生产报价入口未返回行情',
      requests,
    });
  }
  if (!normalized || normalized.validity !== 'VALID') {
    const reason = normalized
      ? `${normalized.validity}：${normalized.reason}`
      : '生产历史入口未返回结果';
    throw liveFailureError({
      code,
      exchange,
      initialRequestedAt: requestedAt,
      quoteSource: quote.source,
      lastError: `不复权日线不可用（${reason}）`,
      requests,
    });
  }
  const series = normalized.series;
  const historySource = series.source;
  if (!historySource || !ALLOWED_HISTORY_SOURCES.includes(historySource)) {
    throw liveFailureError({
      code,
      exchange,
      initialRequestedAt: requestedAt,
      quoteSource: quote.source,
      lastError: `历史来源不在允许的不复权来源列表：${String(historySource)}`,
      requests,
    });
  }
  try {
    assertConfirmedDailySeries(series.bars, quote.tradingDate, requestedAt);
  } catch (error) {
    throw liveFailureError({
      code,
      exchange,
      initialRequestedAt: requestedAt,
      quoteSource: quote.source,
      lastError: errorWithCause(error),
      requests,
    }, error);
  }
  if (series.bars.length < MIN_LIVE_DAILY_BARS) {
    throw liveFailureError({
      code,
      exchange,
      initialRequestedAt: requestedAt,
      quoteSource: quote.source,
      lastError: `确认日线历史不足 ${MIN_LIVE_DAILY_BARS} 根：${series.bars.length}`,
      requests,
    });
  }
  const successfulHistoryProviders = new Set(
    requests
      .filter((item) => item.kind === 'history'
        && item.error === undefined
        && item.httpStatus !== null
        && item.httpStatus >= 200
        && item.httpStatus < 300)
      .map((item) => item.provider),
  );
  if (historySource !== 'BaoStock' && !successfulHistoryProviders.has(historySource)) {
    throw liveFailureError({
      code,
      exchange,
      initialRequestedAt: requestedAt,
      quoteSource: quote.source,
      lastError: `历史来源缺少成功的请求证据：成功来源=${[...successfulHistoryProviders].join(',') || '无'}，采用来源=${historySource}`,
      requests,
    });
  }
  const failedSources = [
    ...failedSourcesFromEvidence(requests, quote.source, historySource),
    ...tauriProviderFailures(fallbackOrder, historySource, isTauriRuntime()),
  ];
  return {
    requestedAt,
    quote,
    series,
    historySource,
    requests,
    failedSources,
    historyProviderOrder,
  };
}

/**
 * 生产周期确认：周/月由同一确认日线聚合，再用生产 selectConfirmedMacdBars 按可信
 * quote(tradingDate/quotedAt) 排除进行中周期；同时用生产 buildPeriodSnapshot 生成快照
 * 供 summarize 做生产快照一致性对照。日线不再无条件 slice(-1)，而是使用生产确认结果。
 */
function prepareInterval(
  daily: readonly DailyBar[],
  interval: TechnicalInterval,
  quoteContext: MacdQuoteContext,
  dailyExcludedInProgressBar: boolean,
  historySource: TechnicalQuoteSource,
): PreparedInterval {
  if (daily.length === 0) throw new Error('日线为空');
  const rawBars = interval === 'daily'
    ? daily
    : interval === 'weekly'
      ? aggregateWeekly(daily)
      : aggregateMonthly(daily);
  const selection = selectConfirmedMacdBars(rawBars, interval, quoteContext);
  if (!selection.valid) throw new Error(`${interval} 周期确认失败：${selection.reason}`);
  const bars: DailyBar[] = selection.bars.map((bar) => ({ date: bar.date, close: bar.close }));
  const last = bars[bars.length - 1];
  if (!last) throw new Error(`${interval} 没有已确认 K 线`);
  const excludedInProgressBar = dailyExcludedInProgressBar || selection.excludedInProgressBar;
  const series: ConfirmedTechnicalSeries = {
    interval,
    asOfDate: last.date,
    bars,
    excludedInProgressBar,
    source: historySource,
  };
  const history = calculateMacdHistoryFromConfirmedSeries(series);
  const productionSnapshot = buildPeriodSnapshot(interval, daily, quoteContext);
  return { bars, history, excludedInProgressBar, productionSnapshot };
}

function countWithProduction(valid: readonly ValidMacdPoint[], tolerance: number): SensitivityCounts {
  const counts: SensitivityCounts = {
    difNearZero: 0,
    spreadNearZero: 0,
    crossUp: 0,
    crossDown: 0,
    histogramUp: 0,
    histogramDown: 0,
  };
  const snapshots = valid.map(toSnapshotPoint);
  for (let index = 0; index < valid.length; index += 1) {
    const point = valid[index];
    const epsilon = requireEpsilon(tolerance, point.close);
    const tail = [snapshots[index]];
    if (evaluateRule(tail, DIF_NEAR_ZERO_RULE, epsilon) === 'true') counts.difNearZero += 1;
    if (evaluateRule(tail, SPREAD_NEAR_ZERO_RULE, epsilon) === 'true') counts.spreadNearZero += 1;
    if (index === 0) continue;
    const pairTail = [snapshots[index - 1], snapshots[index]];
    if (evaluateRule(pairTail, CROSS_UP_RULE, epsilon) === 'true') counts.crossUp += 1;
    if (evaluateRule(pairTail, CROSS_DOWN_RULE, epsilon) === 'true') counts.crossDown += 1;
    if (evaluateRule(pairTail, HISTOGRAM_UP_RULE, epsilon) === 'true') counts.histogramUp += 1;
    if (evaluateRule(pairTail, HISTOGRAM_DOWN_RULE, epsilon) === 'true') counts.histogramDown += 1;
  }
  return counts;
}

function buildProductionSnapshot(
  interval: TechnicalInterval,
  history: readonly MacdHistoryPoint[],
  confirmedBars: number,
): PeriodMetricSnapshot {
  const last = history.at(-1);
  if (!last || typeof last.dif !== 'number' || typeof last.dea !== 'number' || typeof last.histogram !== 'number') {
    throw new Error(`${interval} 缺少可用的最新 MACD 指标`);
  }
  return {
    period: interval,
    status: confirmedBars >= MIN_MACD_BARS ? 'ready' : 'insufficient_history',
    barCount: confirmedBars,
    dif: last.dif,
    dea: last.dea,
    difMinusDea: last.dif - last.dea,
    histogram: last.histogram,
    close: last.close,
    lastBarDate: last.date,
    provisional: false,
    historyTail: history.slice(-HISTORY_TAIL_LENGTH).map((point) => ({
      date: point.date,
      close: point.close,
      dif: point.dif as number,
      dea: point.dea as number,
      histogram: point.histogram as number,
      provisional: false,
    })),
  };
}

function assertProductionSnapshotParity(
  code: string,
  interval: TechnicalInterval,
  snapshot: PeriodMetricSnapshot,
  history: readonly MacdHistoryPoint[],
  valid: readonly ValidMacdPoint[],
  confirmedBars: number,
): void {
  if (snapshot.status !== 'ready') {
    throw new Error(
      `${code} ${interval} 生产快照未就绪：${snapshot.status}${snapshot.reason ? `（${snapshot.reason}）` : ''}`,
    );
  }
  if (snapshot.barCount !== confirmedBars) {
    throw new Error(`${code} ${interval} 生产快照 barCount=${snapshot.barCount} 与确认根数 ${confirmedBars} 不一致`);
  }
  const last = valid[valid.length - 1];
  if (!last) throw new Error(`${code} ${interval} 缺少有效 MACD 点`);
  if (snapshot.lastBarDate !== last.date
    || snapshot.close !== last.close
    || snapshot.dif !== last.dif
    || snapshot.dea !== last.dea
    || snapshot.histogram !== last.histogram
    || snapshot.difMinusDea !== last.dif - last.dea) {
    throw new Error(`${code} ${interval} 生产快照最新指标与历史序列不一致`);
  }
  const expectedTail = history.slice(-HISTORY_TAIL_LENGTH).map((point) => ({
    date: point.date,
    close: point.close,
    dif: point.dif,
    dea: point.dea,
    histogram: point.histogram,
    provisional: false,
  }));
  if (JSON.stringify(snapshot.historyTail) !== JSON.stringify(expectedTail)) {
    throw new Error(`${code} ${interval} 生产快照 historyTail 与历史序列不一致`);
  }
}

function summarize(
  code: string,
  name: string,
  interval: TechnicalInterval,
  history: readonly MacdHistoryPoint[],
  context: SummarizeContext,
): SummarizedObservation {
  const confirmedBars = context.confirmedBars;
  const valid = validMacdPoints(history);
  if (valid.length < MIN_MACD_BARS) {
    throw new Error(`${code} ${interval} 有效 MACD 历史不足 ${MIN_MACD_BARS} 根：${valid.length}`);
  }

  const byTolerance = CANDIDATE_TOLERANCES.map((tolerance): ToleranceStats => {
    let difNearZero = 0;
    let spreadNearZero = 0;
    let crossUp = 0;
    let crossDown = 0;
    let histogramUp = 0;
    let histogramDown = 0;
    for (let index = 0; index < valid.length; index += 1) {
      const point = valid[index];
      const epsilon = requireEpsilon(tolerance, point.close);
      const spread = point.dif - point.dea;
      const normalizedHistogram = point.histogram / 2;
      if (Math.abs(point.dif) <= epsilon) difNearZero += 1;
      if (Math.abs(spread) <= epsilon) spreadNearZero += 1;
      if (Math.abs(normalizedHistogram - spread) > Math.max(1e-12, Math.abs(spread) * 1e-10)) {
        throw new Error(`${code} ${interval} ${point.date} histogram/2 与 DIF-DEA 不一致`);
      }
      if (index === 0) continue;
      const previous = valid[index - 1];
      const previousSpread = previous.dif - previous.dea;
      // Production evaluates this transition as of the current point: one epsilon
      // derived from the current close applies to both sides of the cross.
      if (previousSpread < -epsilon && spread > epsilon) crossUp += 1;
      if (previousSpread > epsilon && spread < -epsilon) crossDown += 1;
      const histogramDelta = normalizedHistogram - previous.histogram / 2;
      // Histogram changes use the same as-of epsilon as production compare rules.
      if (histogramDelta > epsilon) histogramUp += 1;
      if (histogramDelta < -epsilon) histogramDown += 1;
    }
    const stats: ToleranceStats = {
      tolerance, difNearZero, spreadNearZero, crossUp, crossDown, histogramUp, histogramDown,
    };
    const production = countWithProduction(valid, tolerance);
    for (const metric of SENSITIVITY_METRICS) {
      if (production[metric] !== stats[metric]) {
        throw new Error(
          `${code} ${interval} ${metric} tolerance=${tolerance} 生产求值不一致：`
          + `production=${production[metric]} summary=${stats[metric]}`,
        );
      }
    }
    return stats;
  });

  const baseline = byTolerance.find((item) => item.tolerance === TOLERANCE_VALUE);
  if (!baseline) throw new Error('候选列表缺少当前默认 tolerance-v1');
  const changes = byTolerance.map((candidate) => ({
    tolerance: candidate.tolerance,
    difNearZeroDelta: candidate.difNearZero - baseline.difNearZero,
    spreadNearZeroDelta: candidate.spreadNearZero - baseline.spreadNearZero,
    crossUpDelta: candidate.crossUp - baseline.crossUp,
    crossDownDelta: candidate.crossDown - baseline.crossDown,
    histogramUpDelta: candidate.histogramUp - baseline.histogramUp,
    histogramDownDelta: candidate.histogramDown - baseline.histogramDown,
  }));

  const defaultCondition = defaultFilterConfig()[interval];
  const admissionCondition = { ...defaultCondition, enabled: true, rules: [SPREAD_NEAR_ZERO_RULE] };
  const productionSnapshotParityVerified = context.productionSnapshot !== undefined;
  if (context.productionSnapshot) {
    assertProductionSnapshotParity(
      code, interval, context.productionSnapshot, history, valid, confirmedBars,
    );
  }
  const snapshot = context.productionSnapshot ?? buildProductionSnapshot(interval, history, confirmedBars);
  const evaluatePeriodVerdict = evaluatePeriod(snapshot, admissionCondition, TOLERANCE_VALUE);
  const admitted = snapshot.status === 'ready' && snapshot.barCount >= defaultCondition.minBars;
  if (!admitted && evaluatePeriodVerdict !== 'null') {
    throw new Error(`${code} ${interval} 未达生产 minBars=${defaultCondition.minBars}，evaluatePeriod 未返回 null`);
  }
  if (admitted && (evaluatePeriodVerdict === 'null' || evaluatePeriodVerdict === 'disabled')) {
    throw new Error(`${code} ${interval} 达生产准入但 evaluatePeriod 返回 ${evaluatePeriodVerdict}`);
  }
  if (admitted && snapshot.close !== undefined) {
    const expectedVerdict = evaluateRule(
      snapshot.historyTail,
      SPREAD_NEAR_ZERO_RULE,
      requireEpsilon(TOLERANCE_VALUE, snapshot.close),
    );
    if (evaluatePeriodVerdict !== expectedVerdict) {
      throw new Error(
        `${code} ${interval} evaluatePeriod=${evaluatePeriodVerdict} 与 evaluateRule=${expectedVerdict} 不一致`,
      );
    }
  }

  const first = valid[0];
  const last = valid[valid.length - 1];
  const confirmedFirst = history[0];
  const confirmedLast = history[history.length - 1];
  if (!confirmedFirst || !confirmedLast) throw new Error(`${code} ${interval} 缺少确认 K 线边界`);
  return {
    code,
    name,
    interval,
    historySource: context.historySource,
    quoteSource: context.quoteSource,
    adjustment: context.adjustment,
    confirmedBars,
    macdReadyBars: valid.length,
    excludedInProgressBar: context.excludedInProgressBar,
    sourceFirstDate: context.sourceFirstDate ?? confirmedFirst.date,
    sourceLastDate: context.sourceLastDate ?? confirmedLast.date,
    sourceBarCount: context.sourceBarCount ?? confirmedBars,
    confirmedFirstDate: confirmedFirst.date,
    confirmedLastDate: confirmedLast.date,
    firstDate: first.date,
    lastDate: last.date,
    latestClose: last.close,
    productionAdmission: {
      status: admitted ? 'APPLICABLE' : 'NOT_APPLICABLE',
      minBars: defaultCondition.minBars,
      confirmedBars,
      evaluatePeriodVerdict,
    },
    productionSnapshotParityVerified,
    productionRuleParityVerified: true,
    byTolerance,
    changesVsCurrentDefault: changes,
  };
}

function neutralHistory(count = 33): MacdHistoryPoint[] {
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(2026, 0, index + 1));
    return {
      date: date.toISOString().slice(0, 10),
      close: 100,
      dif: 0,
      dea: 0,
      histogram: 0,
      formulaReady: true,
      zeroAxis: 'at-zero',
      lineRelation: 'equal',
      crossEvent: 'none',
      lastCross: 'unknown',
      arrangement: 'neutral',
      momentum: 'neutral',
    };
  });
}

function weekdaysEnding(endDate: string, count: number): DailyBar[] {
  const cursor = new Date(`${endDate}T00:00:00.000Z`);
  const bars: DailyBar[] = [];
  while (bars.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) bars.unshift({ date: cursor.toISOString().slice(0, 10), close: 3 + bars.length * 0.0001 });
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return bars;
}

function isRequestEvidence(value: unknown): value is RequestEvidence {
  if (!isRecord(value)) return false;
  return typeof value.sequence === 'number' && Number.isInteger(value.sequence) && value.sequence >= 1
    && (value.kind === 'quote' || value.kind === 'history')
    && typeof value.provider === 'string' && (REQUEST_PROVIDERS as readonly string[]).includes(value.provider)
    && typeof value.requestedAt === 'string' && value.requestedAt.length > 0
    && typeof value.url === 'string' && value.url.length > 0
    && isRecord(value.params)
    && Object.values(value.params).every((item) => typeof item === 'string')
    && (value.httpStatus === null || (typeof value.httpStatus === 'number' && Number.isInteger(value.httpStatus)))
    && (value.responseSha256 === null || (typeof value.responseSha256 === 'string' && /^[0-9a-f]{64}$/i.test(value.responseSha256)))
    && (value.error === undefined || typeof value.error === 'string');
}

function isLiveFailureDetail(value: unknown): value is LiveFailureDetail {
  if (!isRecord(value)) return false;
  return typeof value.code === 'string' && value.code.length > 0
    && (value.exchange === 'SH' || value.exchange === 'SZ')
    && typeof value.initialRequestedAt === 'string' && value.initialRequestedAt.length > 0
    && (value.quoteSource === null || (typeof value.quoteSource === 'string' && value.quoteSource.length > 0))
    && typeof value.lastError === 'string'
    && Array.isArray(value.requests)
    && value.requests.every(isRequestEvidence);
}

function parseFetchFailureDetail(error: unknown): LiveFailureDetail | undefined {
  if (!(error instanceof Error)) return undefined;
  const marker = '请求证据=';
  let searchEnd = error.message.length;
  while (searchEnd > 0) {
    const markerIndex = error.message.lastIndexOf(marker, searchEnd - 1);
    if (markerIndex < 0) return undefined;
    try {
      const parsed: unknown = JSON.parse(error.message.slice(markerIndex + marker.length).trim());
      if (isLiveFailureDetail(parsed)) return parsed;
    } catch {
      // Try an earlier marker; a marker may legitimately appear inside string values.
    }
    searchEnd = markerIndex;
  }
  return undefined;
}

function failureDetailFromError(error: unknown): LiveFailureDetail {
  if (!(error instanceof Error)) throw new Error(`未捕获到 Error：${String(error)}`);
  const detail = parseFetchFailureDetail(error);
  if (!detail) throw new Error(`错误消息缺少有效请求证据：${error.message}`);
  return detail;
}

function buildLiveFailureReport(
  error: unknown,
  requestEvidence: readonly RequestEvidenceSummary[],
  runAt = new Date().toISOString(),
): LiveFailureReport {
  const evidence = [...requestEvidence];
  const detail = parseFetchFailureDetail(error);
  if (detail) {
    evidence.push({
      code: detail.code,
      exchange: detail.exchange,
      requestedAt: detail.initialRequestedAt,
      requests: detail.requests,
    });
  }
  return {
    runAt,
    status: 'FAILED',
    source: LIVE_SOURCE_LABEL,
    adjustment: ADJUSTMENT,
    historyProviderOrder: ['东方财富', ...noAdjustHistoryProviderOrder(productionHistoryRequirements())],
    error: errorWithCause(error),
    requestEvidence: evidence,
  };
}

function transportFailure(): TypeError {
  const cause = Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' });
  return new TypeError('fetch failed', { cause });
}

function fakeFetch(handler: (url: string) => Response): typeof fetch {
  return (async (input: RequestInfo | URL) => handler(requestUrl(input))) as typeof fetch;
}

function tencentSymbol(code: string, exchange: 'SH' | 'SZ'): string {
  return `${exchange === 'SH' ? 'sh' : 'sz'}${code}`;
}

function tencentQuoteText(
  code: string,
  exchange: 'SH' | 'SZ',
  tradingDate: string,
  time: string,
  name = 'TESTETF',
): string {
  const fields = Array.from({ length: 50 }, () => '');
  fields[0] = '1';
  fields[1] = name;
  fields[2] = code;
  fields[3] = '4.125';
  fields[4] = '4.000';
  fields[30] = tradingDate.replace(/-/g, '') + time.replace(/:/g, '');
  fields[32] = '3.13';
  return `v_${tencentSymbol(code, exchange)}="${fields.join('~')}";`;
}

function tencentKlineText(symbol: string, bars: readonly DailyBar[]): string {
  return JSON.stringify({
    code: 0,
    msg: '',
    data: {
      [symbol]: {
        day: bars.map((bar) => [
          bar.date,
          String(bar.close),
          String(bar.close),
          String(bar.close),
          String(bar.close),
          '1000',
        ]),
      },
    },
  });
}

function sandboxBars(count: number, endDate: string): DailyBar[] {
  const cursor = new Date(`${endDate}T00:00:00.000Z`);
  const bars: DailyBar[] = [];
  while (bars.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) {
      bars.unshift({ date: cursor.toISOString().slice(0, 10), close: 4 + bars.length * 0.0001 });
    }
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return bars;
}

function expectedSha256(text: string): string {
  return sha256Hex(new TextEncoder().encode(text));
}

describe('P0 tolerance sensitivity evaluator semantics', () => {
  it('uses the current as-of close epsilon for both sides of a cross and histogram delta', () => {
    const history: MacdHistoryPoint[] = [
      ...neutralHistory(),
      {
        date: '2026-02-03',
        close: 100,
        dif: 0,
        dea: 0.0005,
        histogram: -0.001,
        formulaReady: true,
        zeroAxis: 'at-zero',
        lineRelation: 'bearish',
        crossEvent: 'none',
        lastCross: 'unknown',
        arrangement: 'unknown',
        momentum: 'neutral',
      },
      {
        date: '2026-02-04',
        close: 1,
        dif: 0.0002,
        dea: 0,
        histogram: 0.0004,
        formulaReady: true,
        zeroAxis: 'above',
        lineRelation: 'bullish',
        crossEvent: 'golden',
        lastCross: 'golden',
        arrangement: 'new-golden',
        momentum: 'bull-strengthening',
      },
    ];

    const report = summarize('510300', '沪深300ETF', 'daily', history, {
      confirmedBars: history.length,
      excludedInProgressBar: false,
      historySource: '东方财富',
      quoteSource: '东方财富',
      adjustment: ADJUSTMENT,
    });
    const currentDefault = report.byTolerance.find((item) => item.tolerance === TOLERANCE_VALUE);
    expect(currentDefault).toMatchObject({ crossUp: 1, histogramUp: 1 });
    expect(report.productionRuleParityVerified).toBe(true);
  });

  it('covers downward cross and histogram transitions through production evaluateRule', () => {
    const history: MacdHistoryPoint[] = [
      ...neutralHistory(),
      {
        date: '2026-02-03',
        close: 100,
        dif: 0,
        dea: 0.0005,
        histogram: -0.001,
        formulaReady: true,
        zeroAxis: 'at-zero',
        lineRelation: 'bearish',
        crossEvent: 'none',
        lastCross: 'unknown',
        arrangement: 'unknown',
        momentum: 'neutral',
      },
      {
        date: '2026-02-04',
        close: 1,
        dif: 0.0002,
        dea: 0,
        histogram: 0.0004,
        formulaReady: true,
        zeroAxis: 'above',
        lineRelation: 'bullish',
        crossEvent: 'golden',
        lastCross: 'golden',
        arrangement: 'new-golden',
        momentum: 'bull-strengthening',
      },
      {
        date: '2026-02-05',
        close: 1,
        dif: -0.0002,
        dea: 0,
        histogram: -0.0004,
        formulaReady: true,
        zeroAxis: 'below',
        lineRelation: 'bearish',
        crossEvent: 'death',
        lastCross: 'death',
        arrangement: 'new-death',
        momentum: 'bear-strengthening',
      },
    ];

    const report = summarize('510300', '沪深300ETF', 'daily', history, {
      confirmedBars: history.length,
      excludedInProgressBar: false,
      historySource: '东方财富',
      quoteSource: '东方财富',
      adjustment: ADJUSTMENT,
    });
    const currentDefault = report.byTolerance.find((item) => item.tolerance === TOLERANCE_VALUE);
    expect(currentDefault).toMatchObject({
      crossUp: 1, crossDown: 1, histogramUp: 1, histogramDown: 1,
    });
    expect(countWithProduction(validMacdPoints(history), TOLERANCE_VALUE)).toMatchObject({
      crossUp: 1, crossDown: 1, histogramUp: 1, histogramDown: 1,
    });
  });

  it('keeps completed daily/weekly/monthly bars and excludes only the period containing the trusted trading date', () => {
    const fridayEnding = weekdaysEnding('2026-12-18', 40);
    const mondayQuote: MacdQuoteContext = {
      tradingDate: '2026-12-21',
      quotedAt: '2026-12-21 15:00:00（北京时间）',
    };
    const daily = prepareInterval(fridayEnding, 'daily', mondayQuote, false, '东方财富');
    expect(daily.bars.at(-1)?.date).toBe('2026-12-18');
    expect(daily.excludedInProgressBar).toBe(false);
    const weekly = prepareInterval(fridayEnding, 'weekly', mondayQuote, false, '东方财富');
    expect(weekly.bars.at(-1)?.date).toBe('2026-12-18');
    expect(weekly.excludedInProgressBar).toBe(false);
    const monthly = prepareInterval(fridayEnding, 'monthly', mondayQuote, false, '东方财富');
    expect(monthly.bars.at(-1)?.date).toBe('2026-11-30');
    expect(monthly.excludedInProgressBar).toBe(true);

    const fridayAfterClose: MacdQuoteContext = {
      tradingDate: '2026-12-18',
      quotedAt: '2026-12-18 15:00:00（北京时间）',
    };
    const currentWeek = prepareInterval(fridayEnding, 'weekly', fridayAfterClose, false, '东方财富');
    expect(currentWeek.bars.at(-1)?.date).toBe('2026-12-11');
    expect(currentWeek.excludedInProgressBar).toBe(true);

    const fridayBeforeClose: MacdQuoteContext = {
      tradingDate: '2026-12-18',
      quotedAt: '2026-12-18 14:30:00（北京时间）',
    };
    const intradayDaily = prepareInterval(fridayEnding, 'daily', fridayBeforeClose, false, '东方财富');
    expect(intradayDaily.bars.at(-1)?.date).toBe('2026-12-17');
    expect(intradayDaily.excludedInProgressBar).toBe(true);

    const octoberEnding = weekdaysEnding('2026-10-30', 40);
    const novQuote: MacdQuoteContext = {
      tradingDate: '2026-11-02',
      quotedAt: '2026-11-02 15:00:00（北京时间）',
    };
    const previousMonth = prepareInterval(octoberEnding, 'monthly', novQuote, false, '东方财富');
    expect(previousMonth.bars.at(-1)?.date).toBe('2026-10-30');
    expect(previousMonth.excludedInProgressBar).toBe(false);
    const newWeek = prepareInterval(octoberEnding, 'weekly', novQuote, false, '东方财富');
    expect(newWeek.bars.at(-1)?.date).toBe('2026-10-30');
    expect(newWeek.excludedInProgressBar).toBe(false);
  });

  it('covers the admitted production minBars branch through evaluatePeriod and evaluateRule parity', () => {
    const history = neutralHistory(170);
    const report = summarize('510300', '沪深300ETF', 'daily', history, {
      confirmedBars: 170,
      excludedInProgressBar: false,
      historySource: '东方财富',
      quoteSource: '东方财富',
      adjustment: ADJUSTMENT,
    });
    expect(report.productionAdmission).toEqual({
      status: 'APPLICABLE',
      minBars: 160,
      confirmedBars: 170,
      evaluatePeriodVerdict: 'true',
    });
    expect(report.productionRuleParityVerified).toBe(true);
  });

  it('rejects invalid calendar dates, non-ascending bars and bars later than trusted or request dates', () => {
    const request = '2026-12-21T10:00:00.000Z';
    expect(() => assertConfirmedDailySeries(
      [{ date: '2026-12-18', close: 4 }], '2026-12-21', request,
    )).not.toThrow();
    expect(() => assertConfirmedDailySeries(
      [{ date: '2026-02-30', close: 4 }], '2026-12-21', request,
    )).toThrow(/无效日线日期/);
    expect(() => assertConfirmedDailySeries(
      [{ date: '2026-12-22', close: 4 }], '2026-12-21', request,
    )).toThrow(/晚于可信交易日期/);
    expect(() => assertConfirmedDailySeries(
      [{ date: '2026-12-22', close: 4 }], '2026-12-23', request,
    )).toThrow(/晚于请求日期/);
    expect(() => assertConfirmedDailySeries(
      [{ date: '2026-12-18', close: 4 }, { date: '2026-12-18', close: 4 }], '2026-12-21', request,
    )).toThrow(/未严格升序/);
    expect(() => assertConfirmedDailySeries(
      [{ date: '2026-12-18', close: 0 }], '2026-12-21', request,
    )).toThrow(/无效收盘价/);
    expect(() => assertConfirmedDailySeries([], '2026-12-21', request)).toThrow(/为空/);
  });

  it('attaches every provider attempt and underlying transport cause to the thrown error', async () => {
    const fetchImpl = fakeFetch(() => { throw transportFailure(); });
    let error: unknown;
    try {
      await fetchEtfLiveHistory('510300', 'SH', fetchImpl);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    const detail = failureDetailFromError(error);
    expect(detail.code).toBe('510300');
    expect(detail.exchange).toBe('SH');
    expect(detail.quoteSource).toBeNull();
    expect(detail.initialRequestedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(detail.lastError).toContain('东方财富失败');
    expect(detail.lastError).toContain('腾讯失败');
    expect(detail.lastError).toContain('百度');
    expect(detail.requests).toHaveLength(4);
    detail.requests.forEach((request, index) => {
      expect(request.sequence).toBe(index + 1);
      expect(request.kind).toBe('quote');
      expect(request.requestedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(request.httpStatus).toBeNull();
      expect(request.responseSha256).toBeNull();
      expect(request.error).toContain('UND_ERR_SOCKET');
      expect(request.error).toContain('other side closed');
    });
    expect(detail.requests.map((request) => request.provider)).toEqual([
      '东方财富', '腾讯行情', '百度行情', '百度行情',
    ]);
    expect(detail.requests[0].params.secid).toBe('1.510300');
    expect(detail.requests[1].url).toContain('.cn/q=sh510300');
    expect((error as Error & { cause?: unknown }).cause).toBeInstanceOf(Error);
  });

  it('retains prior successful provider evidence and HTTP status when a later response body read fails', async () => {
    const bodyText = '{"ok":true}';
    const expectedHash = expectedSha256(bodyText);
    const outcome = await captureFetchRequests(async () => {
      await fetch('https://qt.gtimg.cn/q=sh510300');
      await fetch('https://ifzq.gtimg.cn/appstock/app/kline/kline?param=sh510300,day,,,2000');
    }, (async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.includes('qt.gtimg.cn')) return new Response(bodyText, { status: 200 });
      return {
        status: 200,
        clone: () => ({
          arrayBuffer: async () => { throw new Error('body stream broken'); },
        }),
      } as unknown as Response;
    }) as typeof fetch);
    expect(outcome.error).toBeUndefined();
    expect(outcome.requests).toHaveLength(2);
    const first = outcome.requests[0];
    expect(first.sequence).toBe(1);
    expect(first.kind).toBe('quote');
    expect(first.provider).toBe('腾讯行情');
    expect(first.httpStatus).toBe(200);
    expect(first.responseSha256).toBe(expectedHash);
    expect(first.error).toBeUndefined();
    const second = outcome.requests[1];
    expect(second.sequence).toBe(2);
    expect(second.kind).toBe('history');
    expect(second.provider).toBe('腾讯行情');
    expect(second.params.param).toBe('sh510300,day,,,2000');
    expect(second.httpStatus).toBe(200);
    expect(second.responseSha256).toBeNull();
    expect(second.error).toContain('body stream broken');
  });

  it('uses the production multi-source fallback when Eastmoney fails and keeps per-provider SHA256 evidence', async () => {
    const bars = sandboxBars(1800, '2026-12-18');
    const quoteText = tencentQuoteText('510300', 'SH', '2026-12-21', '15:00:00');
    const klineText = tencentKlineText('sh510300', bars);
    const fetchImpl = fakeFetch((url) => {
      if (url.includes('push2.eastmoney.com')) throw transportFailure();
      if (url.includes('qt.gtimg.cn')) return new Response(quoteText, { status: 200 });
      if (url.includes('push2his.eastmoney.com')) throw transportFailure();
      if (url.includes('ifzq.gtimg.cn')) return new Response(klineText, { status: 200 });
      throw new Error(`unexpected URL ${url}`);
    });
    const result = await fetchEtfLiveHistory('510300', 'SH', fetchImpl);
    expect(result.quote.source).toBe('腾讯行情');
    expect(result.quote.tradingDate).toBe('2026-12-21');
    expect(result.quote.quotedAt).toContain('15:00:00');
    expect(result.historySource).toBe('腾讯行情');
    expect(result.series.source).toBe('腾讯行情');
    expect(result.series.bars).toHaveLength(1800);
    expect(result.series.bars[0].date).toBe(bars[0].date);
    expect(result.series.bars.at(-1)?.date).toBe('2026-12-18');
    expect(result.series.excludedInProgressBar).toBe(false);
    expect(result.historyProviderOrder).toEqual([
      '东方财富', ...noAdjustHistoryProviderOrder(productionHistoryRequirements()),
    ]);
    expect(result.historyProviderOrder).toEqual(['东方财富', 'BaoStock', '腾讯行情']);
    expect(result.requests.map((item) => `${item.sequence}:${item.provider}:${item.kind}`)).toEqual([
      '1:东方财富:quote',
      '2:腾讯行情:quote',
      '3:东方财富:history',
      '4:腾讯行情:history',
    ]);
    const [eastmoneyQuote, tencentQuote, eastmoneyHistory, tencentHistory] = result.requests;
    expect(eastmoneyQuote.httpStatus).toBeNull();
    expect(eastmoneyQuote.responseSha256).toBeNull();
    expect(eastmoneyQuote.error).toContain('UND_ERR_SOCKET');
    expect(tencentQuote.httpStatus).toBe(200);
    expect(tencentQuote.responseSha256).toBe(expectedSha256(quoteText));
    expect(eastmoneyHistory.httpStatus).toBeNull();
    expect(eastmoneyHistory.responseSha256).toBeNull();
    expect(eastmoneyHistory.error).toContain('other side closed');
    expect(tencentHistory.httpStatus).toBe(200);
    expect(tencentHistory.responseSha256).toBe(expectedSha256(klineText));
    expect(tencentHistory.params.param).toBe('sh510300,day,,,2000');
    expect(result.failedSources.map((item) => `${item.provider}:${item.kind}`)).toEqual([
      '东方财富:quote', '东方财富:history', 'BaoStock:history',
    ]);
  });

  it('rejects a response whose security code does not match and falls back to the verified provider', async () => {
    const bars = sandboxBars(1800, '2026-12-18');
    const quoteText = tencentQuoteText('510300', 'SH', '2026-12-21', '15:00:00');
    const klineText = tencentKlineText('sh510300', bars);
    const wrongCodeBody = JSON.stringify({
      data: { code: '510050', klines: ['2026-12-18,4,4,4,4,0,0,0,0,0,0'] },
    });
    const fetchImpl = fakeFetch((url) => {
      if (url.includes('push2.eastmoney.com')) throw transportFailure();
      if (url.includes('qt.gtimg.cn')) return new Response(quoteText, { status: 200 });
      if (url.includes('push2his.eastmoney.com')) return new Response(wrongCodeBody, { status: 200 });
      if (url.includes('ifzq.gtimg.cn')) return new Response(klineText, { status: 200 });
      throw new Error(`unexpected URL ${url}`);
    });
    const result = await fetchEtfLiveHistory('510300', 'SH', fetchImpl);
    expect(result.historySource).toBe('腾讯行情');
    expect(result.series.bars).toHaveLength(1800);
    const eastmoneyHistory = result.requests.find((item) => item.kind === 'history' && item.provider === '东方财富');
    expect(eastmoneyHistory?.httpStatus).toBe(200);
    expect(eastmoneyHistory?.responseSha256).toBe(expectedSha256(wrongCodeBody));
    const rejected = result.failedSources.find((item) => item.provider === '东方财富' && item.kind === 'history');
    expect(rejected?.httpStatus).toBe(200);
    expect(rejected?.error).toContain('未采用');
  });

  it('fails closed when production history contains a bar later than the trusted trading date', async () => {
    const bars = sandboxBars(40, '2026-12-22');
    const quoteText = tencentQuoteText('510300', 'SH', '2026-12-21', '15:00:00');
    const klineText = tencentKlineText('sh510300', bars);
    const fetchImpl = fakeFetch((url) => {
      if (url.includes('push2.eastmoney.com')) throw transportFailure();
      if (url.includes('qt.gtimg.cn')) return new Response(quoteText, { status: 200 });
      if (url.includes('push2his.eastmoney.com')) throw transportFailure();
      if (url.includes('ifzq.gtimg.cn')) return new Response(klineText, { status: 200 });
      throw new Error(`unexpected URL ${url}`);
    });
    let error: unknown;
    try {
      await fetchEtfLiveHistory('510300', 'SH', fetchImpl);
    } catch (caught) {
      error = caught;
    }
    const detail = failureDetailFromError(error);
    expect(detail.quoteSource).toBe('腾讯行情');
    expect(detail.lastError).toContain('历史 K 线日期晚于源端交易日期');
    expect(detail.requests).toHaveLength(4);
    const tencentHistory = detail.requests[3];
    expect(tencentHistory.httpStatus).toBe(200);
    expect(tencentHistory.responseSha256).toBe(expectedSha256(klineText));
  });

  it('treats BaoStock as unavailable in a Node host instead of fabricating history', async () => {
    if (isTauriRuntime()) return;
    await expect(fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' },
      {
        code: '510300',
        source: '腾讯行情',
        tradingDate: '2026-12-21',
        quotedAt: '2026-12-21 15:00:00（北京时间）',
      },
      'BaoStock',
    )).rejects.toThrow();
  });

  it('appends failed security evidence to top-level requestEvidence without dropping prior samples', async () => {
    const previous: RequestEvidenceSummary[] = [{
      code: '510300',
      exchange: 'SH',
      requestedAt: '2026-12-21T06:00:00.000Z',
      requests: [{
        sequence: 1,
        kind: 'history',
        provider: '腾讯行情',
        requestedAt: '2026-12-21T06:00:00.000Z',
        url: 'https://ifzq.gtimg.cn/appstock/app/kline/kline?param=sh510300%2Cday%2C%2C%2C2000',
        params: { param: 'sh510300,day,,,2000' },
        httpStatus: 200,
        responseSha256: 'a'.repeat(64),
      }],
    }];
    const fetchImpl = fakeFetch(() => { throw transportFailure(); });
    let error: unknown;
    try {
      await fetchEtfLiveHistory('159915', 'SZ', fetchImpl);
    } catch (caught) {
      error = caught;
    }
    const report = buildLiveFailureReport(error, previous, '2026-12-21T06:00:10.000Z');
    expect(report.status).toBe('FAILED');
    expect(report.requestEvidence).toHaveLength(2);
    expect(report.requestEvidence[0]).toEqual(previous[0]);
    expect(previous).toHaveLength(1);
    const failed = report.requestEvidence[1];
    expect(failed.code).toBe('159915');
    expect(failed.exchange).toBe('SZ');
    expect(failed.requests).toHaveLength(4);
    const detail = failureDetailFromError(error);
    expect(failed.requestedAt).toBe(detail.initialRequestedAt);
    expect(failed.requests[0].params.secid).toBe('0.159915');
    expect(failed.requests[1].url).toContain('.cn/q=sz159915');
    failed.requests.forEach((request, index) => {
      expect(request.sequence).toBe(index + 1);
      expect(request.kind).toBe('quote');
      expect(request.httpStatus).toBeNull();
      expect(request.responseSha256).toBeNull();
      expect(request.error).toContain('UND_ERR_SOCKET');
    });
    expect(report.error).toContain('请求证据=');
    expect(detail.requests).toEqual(failed.requests);
  });

  it('keeps original error and prior evidence when failure evidence payload is missing or malformed', () => {
    const previous: RequestEvidenceSummary[] = [{
      code: '510300',
      exchange: 'SH',
      requestedAt: '2026-12-21T06:00:00.000Z',
      requests: [{
        sequence: 1,
        kind: 'history',
        provider: '腾讯行情',
        requestedAt: '2026-12-21T06:00:00.000Z',
        url: 'https://ifzq.gtimg.cn/appstock/app/kline/kline?param=sh510300%2Cday%2C%2C%2C2000',
        params: { param: 'sh510300,day,,,2000' },
        httpStatus: 200,
        responseSha256: 'a'.repeat(64),
      }],
    }];
    const malformed = new Error('original upstream reset; 请求证据={broken');
    const malformedReport = buildLiveFailureReport(malformed, previous, '2026-12-21T06:00:10.000Z');
    expect(malformedReport.error).toBe('Error: original upstream reset; 请求证据={broken');
    expect(malformedReport.requestEvidence).toEqual(previous);

    const invalidShape = new Error('original network timeout; 请求证据={"code":123}');
    const invalidShapeReport = buildLiveFailureReport(invalidShape, previous, '2026-12-21T06:00:10.000Z');
    expect(invalidShapeReport.error).toBe('Error: original network timeout; 请求证据={"code":123}');
    expect(invalidShapeReport.requestEvidence).toEqual(previous);
  });
});

describe.skipIf(!process.env.ETF_TOLERANCE_LIVE)('P0 真实 ETF 容差敏感性（生产多源不复权历史）', () => {
  it('覆盖 5 只 ETF × 日/周/月，并输出 EPS 候选对分类边界的影响', async () => {
    const report: SummarizedObservation[] = [];
    const requestEvidence: RequestEvidenceSummary[] = [];
    const instruments: EtfSourceReport[] = [];
    const historyProviderOrder = ['东方财富', ...noAdjustHistoryProviderOrder(productionHistoryRequirements())];
    try {
      for (const [code, exchange, name] of SAMPLE) {
        const fetched = await fetchEtfLiveHistory(code, exchange);
        requestEvidence.push({
          code,
          exchange,
          requestedAt: fetched.requestedAt,
          requests: fetched.requests,
        });
        const historySource = fetched.historySource;
        const dailyBars: DailyBar[] = fetched.series.bars.map((bar) => ({ date: bar.date, close: bar.close }));
        const quoteContext: MacdQuoteContext = {
          tradingDate: fetched.quote.tradingDate,
          quotedAt: fetched.quote.quotedAt,
        };
        const dailyExcluded = fetched.series.excludedInProgressBar;
        const etfObservations: SummarizedObservation[] = [];
        for (const interval of ['daily', 'weekly', 'monthly'] as const) {
          const prepared = prepareInterval(dailyBars, interval, quoteContext, dailyExcluded, historySource);
          const observation = summarize(code, name, interval, prepared.history, {
            confirmedBars: prepared.productionSnapshot.barCount,
            excludedInProgressBar: prepared.excludedInProgressBar,
            historySource,
            quoteSource: fetched.quote.source,
            adjustment: ADJUSTMENT,
            productionSnapshot: prepared.productionSnapshot,
            sourceFirstDate: dailyBars[0].date,
            sourceLastDate: dailyBars[dailyBars.length - 1].date,
            sourceBarCount: dailyBars.length,
          });
          etfObservations.push(observation);
          report.push(observation);
        }
        const dailyObservation = etfObservations[0];
        instruments.push({
          code,
          exchange,
          name,
          requestedAt: fetched.requestedAt,
          quoteSource: fetched.quote.source,
          quoteTradingDate: fetched.quote.tradingDate ?? null,
          quoteTime: fetched.quote.quotedAt ?? null,
          historySource,
          adjustment: ADJUSTMENT,
          sourceFirstDate: dailyBars[0].date,
          sourceLastDate: dailyBars[dailyBars.length - 1].date,
          sourceBarCount: dailyBars.length,
          confirmedFirstDate: dailyObservation.confirmedFirstDate,
          confirmedLastDate: dailyObservation.confirmedLastDate,
          dailyExcludedInProgressBar: dailyExcluded,
          failedSources: fetched.failedSources,
          requestCount: fetched.requests.length,
        });
      }

      expect(report).toHaveLength(SAMPLE.length * 3);
      const productionAdmissionSummary = {
        total: report.length,
        applicable: report.filter((item) => item.productionAdmission.status === 'APPLICABLE').length,
        notApplicable: report.filter((item) => item.productionAdmission.status === 'NOT_APPLICABLE').length,
        byInterval: Object.fromEntries((['daily', 'weekly', 'monthly'] as const).map((interval) => {
          const rows = report.filter((item) => item.interval === interval);
          return [interval, {
            applicable: rows.filter((item) => item.productionAdmission.status === 'APPLICABLE').length,
            notApplicable: rows.filter((item) => item.productionAdmission.status === 'NOT_APPLICABLE').length,
          }];
        })),
      };
      console.log(JSON.stringify({
        runAt: new Date().toISOString(),
        source: LIVE_SOURCE_LABEL,
        quoteProviderOrder: QUOTE_PROVIDER_ORDER,
        historyProviderOrder,
        adjustment: ADJUSTMENT,
        toleranceVersion: TOLERANCE_VERSION,
        currentDefault: TOLERANCE_VALUE,
        candidates: CANDIDATE_TOLERANCES,
        sampleCount: SAMPLE.length,
        intervalCount: 3,
        productionAdmissionSummary,
        instruments,
        requestEvidence,
        observations: report,
      }, null, 2));
    } catch (error) {
      console.log(JSON.stringify(buildLiveFailureReport(error, requestEvidence), null, 2));
      throw error;
    }
  }, 240_000);
});
