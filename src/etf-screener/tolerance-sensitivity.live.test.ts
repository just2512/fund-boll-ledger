/** P0 真实 ETF 容差敏感性专项。
 *
 * 显式运行：
 *   ETF_TOLERANCE_LIVE=1 npx vitest run src/etf-screener/tolerance-sensitivity.live.test.ts
 *
 * 只请求东方财富不复权日线，分别对日/周/月真实 MACD 历史序列评估多个候选 EPS。
 * 不写入仓库数据文件，不调整默认容差；外部源失败必须保留为失败/UNKNOWN。
 */
declare const process: { env: Record<string, string | undefined> };

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { calculateMacdHistoryFromConfirmedSeries, MIN_MACD_BARS } from '../macd';
import type { MacdHistoryPoint } from '../macd';
import type { ConfirmedTechnicalSeries, TechnicalInterval } from '../technical-state/types';
import { aggregateMonthly, aggregateWeekly, monthKey, weekKey } from './aggregate';
import { computeEpsilon, evaluatePeriod, evaluateRule, type PeriodVerdict } from './filter';
import type { DailyBar } from './history';
import { defaultFilterConfig, TOLERANCE_VALUE } from './presets';
import { HISTORY_TAIL_LENGTH } from './snapshot';
import type {
  MacdHistorySnapshotPoint,
  PeriodMetricSnapshot,
  Rule,
} from './types';

const HEADERS = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://quote.eastmoney.com/' };
const SOURCE_URL = 'https://push2his.eastmoney.com/api/qt/stock/kline/get';
const SOURCE_LABEL = 'Eastmoney push2his';
const ADJUSTMENT = 'none';
const UT = 'bd1d9ddb04089700cf9c27f6f7426281';
const CANDIDATE_TOLERANCES = [5e-5, 1e-4, 2e-4, 5e-4] as const;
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
const SHANGHAI_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

interface RequestEvidence {
  page: number;
  attempt: number;
  requestedAt: string;
  url: string;
  params: Record<string, string>;
  httpStatus: number | null;
  responseSha256: string | null;
  error?: string;
}

interface DailyFetchResult {
  requestedAt: string;
  bars: DailyBar[];
  evidence: RequestEvidence[];
}

interface FetchDailyOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

interface FetchFailureDetail {
  code: string;
  exchange: 'SH' | 'SZ';
  page: number;
  initialRequestedAt: string;
  completedPages: number;
  collectedBarCount: number;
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
  endpoint: string;
  adjustment: string;
  error: string;
  requestEvidence: RequestEvidenceSummary[];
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

interface SummarizedObservation {
  code: string;
  name: string;
  interval: TechnicalInterval;
  source: string;
  adjustment: string;
  confirmedBars: number;
  macdReadyBars: number;
  excludedInProgressBar: boolean;
  confirmedFirstDate: string;
  confirmedLastDate: string;
  firstDate: string;
  lastDate: string;
  latestClose: number;
  productionAdmission: ProductionAdmission;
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

function fetchFailureError(
  code: string,
  exchange: 'SH' | 'SZ',
  page: number,
  initialRequestedAt: string,
  completedPages: number,
  collectedBarCount: number,
  requests: readonly RequestEvidence[],
  lastError: string,
): Error {
  const detail: FetchFailureDetail = {
    code,
    exchange,
    page,
    initialRequestedAt,
    completedPages,
    collectedBarCount,
    lastError,
    requests: [...requests],
  };
  return new Error(`${code} 第 ${page} 页拉取失败：${lastError}；请求证据=${JSON.stringify(detail)}`);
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

async function fetchDaily(
  code: string,
  exchange: 'SH' | 'SZ',
  minBars = 1000,
  options: FetchDailyOptions = {},
): Promise<DailyFetchResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const wait = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const secid = `${exchange === 'SH' ? '1' : '0'}.${code}`;
  const marketId = secid.split('.')[0];
  const requestedAt = new Date().toISOString();
  const pages: DailyBar[][] = [];
  const evidence: RequestEvidence[] = [];
  let end = shanghaiDate(requestedAt).replace(/-/g, '');
  let total = 0;
  let pageNumber = 0;

  while (total < minBars && pages.length < 4) {
    pageNumber += 1;
    let page: DailyBar[] | undefined;
    let lastError: string | undefined;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const attemptRequestedAt = new Date().toISOString();
      const requestDate = shanghaiDate(attemptRequestedAt);
      const requestEndUpperBound = requestDate.replace(/-/g, '');
      const boundedEnd = end > requestEndUpperBound ? requestEndUpperBound : end;
      const params: Record<string, string> = {
        secid,
        fields1: 'f1,f2,f3,f4,f5,f6',
        fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61',
        klt: '101',
        fqt: '0',
        end: boundedEnd,
        lmt: '1000',
        ut: UT,
        _: String(Date.now()),
      };
      const url = new URL(SOURCE_URL);
      url.search = new URLSearchParams(params).toString();
      const entry: RequestEvidence = {
        page: pageNumber,
        attempt: attempt + 1,
        requestedAt: attemptRequestedAt,
        url: url.toString(),
        params,
        httpStatus: null,
        responseSha256: null,
      };
      evidence.push(entry);
      try {
        const response = await fetchImpl(url, { headers: HEADERS });
        entry.httpStatus = response.status;
        const rawBytes = new Uint8Array(await response.arrayBuffer());
        entry.responseSha256 = sha256Hex(rawBytes);
        const rawText = new TextDecoder().decode(rawBytes);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const json: unknown = JSON.parse(rawText);
        if (!isRecord(json) || !isRecord(json.data)) throw new Error('响应缺少 data');
        const data = json.data;
        if (String(data.code ?? '').trim() !== code) {
          throw new Error(`${code} 响应代码不一致：${String(data.code)}`);
        }
        if (data.market !== undefined && data.market !== null && String(data.market) !== marketId) {
          throw new Error(`${code} 响应市场不一致：${String(data.market)} != ${marketId}`);
        }
        const klines = data.klines;
        if (!Array.isArray(klines)) throw new Error('响应缺少 data.klines');
        page = klines.map((line): DailyBar => {
          if (typeof line !== 'string') throw new Error(`${code} 日线行不是字符串`);
          const [date, , rawClose] = line.split(',');
          if (!isValidCalendarDate(date)) throw new Error(`${code} 无效日期：${String(date)}`);
          if (date > requestDate) throw new Error(`${code} 返回晚于请求日期的日线：${date} > ${requestDate}`);
          const close = Number(rawClose);
          if (!Number.isFinite(close) || close <= 0) {
            throw new Error(`${code} 无效收盘价：${String(rawClose)}`);
          }
          return { date, close };
        });
        break;
      } catch (error) {
        lastError = errorWithCause(error);
        entry.error = lastError;
        if (attempt < 3) await wait(800 * (2 ** attempt));
      }
    }
    if (!page) {
      throw fetchFailureError(
        code, exchange, pageNumber, requestedAt, pages.length, total, evidence, lastError ?? '未知错误',
      );
    }
    if (page.length === 0) break;
    pages.push(page);
    total += page.length;

    let earliest = page[0].date;
    for (const bar of page) if (bar.date < earliest) earliest = bar.date;
    const previous = new Date(`${earliest}T00:00:00.000Z`);
    previous.setUTCDate(previous.getUTCDate() - 1);
    end = previous.toISOString().slice(0, 10).replace(/-/g, '');
    await wait(200);
  }

  try {
    const byDate = new Map<string, number>();
    for (const page of pages) {
      for (const bar of page) {
        if (!isValidCalendarDate(bar.date) || !Number.isFinite(bar.close) || bar.close <= 0) {
          throw new Error(`${code} 存在无效日线：${JSON.stringify(bar)}`);
        }
        const previous = byDate.get(bar.date);
        if (previous !== undefined && previous !== bar.close) throw new Error(`${code} 分页重叠冲突：${bar.date}`);
        byDate.set(bar.date, bar.close);
      }
    }
    return {
      requestedAt,
      bars: [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, close]) => ({ date, close })),
      evidence,
    };
  } catch (error) {
    const message = errorWithCause(error);
    throw fetchFailureError(code, exchange, pageNumber, requestedAt, pages.length, total, evidence, message);
  }
}

function intervalHistory(daily: readonly DailyBar[], interval: TechnicalInterval, requestedAt: string) {
  if (daily.length === 0) throw new Error('日线为空');
  const requestDate = shanghaiDate(requestedAt);
  let bars: DailyBar[];
  let excludedInProgressBar: boolean;
  if (interval === 'daily') {
    // 无可信 quoteTime：日线继续保守排除最新一根，并按实际排除标记。
    bars = daily.slice(0, -1);
    excludedInProgressBar = true;
  } else {
    const aggregated = interval === 'weekly' ? aggregateWeekly(daily) : aggregateMonthly(daily);
    if (aggregated.length === 0) throw new Error(`${interval} 无聚合数据`);
    const latest = aggregated[aggregated.length - 1];
    const inProgress = interval === 'weekly'
      ? weekKey(latest.date) === weekKey(requestDate)
      : monthKey(latest.date) === monthKey(requestDate);
    bars = inProgress ? aggregated.slice(0, -1) : aggregated;
    excludedInProgressBar = inProgress;
  }
  const last = bars.at(-1);
  if (!last) throw new Error(`${interval} 无聚合数据`);
  const series: ConfirmedTechnicalSeries = {
    interval,
    asOfDate: last.date,
    bars: bars.map((bar) => ({ date: bar.date, close: bar.close })),
    excludedInProgressBar,
  };
  return {
    bars,
    excludedInProgressBar,
    history: calculateMacdHistoryFromConfirmedSeries(series),
  };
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

function summarize(
  code: string,
  name: string,
  interval: TechnicalInterval,
  history: readonly MacdHistoryPoint[],
  confirmedBars = history.length,
  excludedInProgressBar = false,
): SummarizedObservation {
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
  const snapshot = buildProductionSnapshot(interval, history, confirmedBars);
  const evaluatePeriodVerdict = evaluatePeriod(snapshot, admissionCondition, TOLERANCE_VALUE);
  const admitted = snapshot.status === 'ready' && confirmedBars >= defaultCondition.minBars;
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
    source: SOURCE_LABEL,
    adjustment: ADJUSTMENT,
    confirmedBars,
    macdReadyBars: valid.length,
    excludedInProgressBar,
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
    productionRuleParityVerified: true,
    byTolerance,
    changesVsCurrentDefault: changes,
  };
}

function neutralHistory(): MacdHistoryPoint[] {
  return Array.from({ length: 33 }, (_, index) => ({
    date: new Date(Date.UTC(2026, 0, index + 1)).toISOString().slice(0, 10),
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
  }));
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
  return typeof value.page === 'number' && Number.isInteger(value.page) && value.page >= 1
    && typeof value.attempt === 'number' && Number.isInteger(value.attempt) && value.attempt >= 1
    && typeof value.requestedAt === 'string' && value.requestedAt.length > 0
    && typeof value.url === 'string' && value.url.length > 0
    && isRecord(value.params)
    && Object.values(value.params).every((item) => typeof item === 'string')
    && (value.httpStatus === null || (typeof value.httpStatus === 'number' && Number.isInteger(value.httpStatus)))
    && (value.responseSha256 === null || (typeof value.responseSha256 === 'string' && /^[0-9a-f]{64}$/i.test(value.responseSha256)))
    && (value.error === undefined || typeof value.error === 'string');
}

function isFetchFailureDetail(value: unknown): value is FetchFailureDetail {
  if (!isRecord(value)) return false;
  return typeof value.code === 'string' && value.code.length > 0
    && (value.exchange === 'SH' || value.exchange === 'SZ')
    && typeof value.page === 'number' && Number.isInteger(value.page) && value.page >= 1
    && typeof value.initialRequestedAt === 'string' && value.initialRequestedAt.length > 0
    && typeof value.completedPages === 'number' && Number.isInteger(value.completedPages) && value.completedPages >= 0
    && typeof value.collectedBarCount === 'number' && Number.isInteger(value.collectedBarCount) && value.collectedBarCount >= 0
    && typeof value.lastError === 'string'
    && Array.isArray(value.requests)
    && value.requests.every(isRequestEvidence);
}

function parseFetchFailureDetail(error: unknown): FetchFailureDetail | undefined {
  if (!(error instanceof Error)) return undefined;
  const marker = '请求证据=';
  let searchEnd = error.message.length;
  while (searchEnd > 0) {
    const markerIndex = error.message.lastIndexOf(marker, searchEnd - 1);
    if (markerIndex < 0) return undefined;
    try {
      const parsed: unknown = JSON.parse(error.message.slice(markerIndex + marker.length).trim());
      if (isFetchFailureDetail(parsed)) return parsed;
    } catch {
      // Try an earlier marker; a marker may legitimately appear inside string values.
    }
    searchEnd = markerIndex;
  }
  return undefined;
}

function failureDetailFromError(error: unknown): FetchFailureDetail {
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
    source: SOURCE_LABEL,
    endpoint: SOURCE_URL,
    adjustment: ADJUSTMENT,
    error: errorWithCause(error),
    requestEvidence: evidence,
  };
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

    const report = summarize('510300', '沪深300ETF', 'daily', history);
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

    const report = summarize('510300', '沪深300ETF', 'daily', history);
    const currentDefault = report.byTolerance.find((item) => item.tolerance === TOLERANCE_VALUE);
    expect(currentDefault).toMatchObject({
      crossUp: 1, crossDown: 1, histogramUp: 1, histogramDown: 1,
    });
    expect(countWithProduction(validMacdPoints(history), TOLERANCE_VALUE)).toMatchObject({
      crossUp: 1, crossDown: 1, histogramUp: 1, histogramDown: 1,
    });
  });

  it('keeps completed weekly/monthly bars at a new period and only drops the current period', () => {
    const mondayRequest = '2026-12-21T01:59:52.000Z';
    const fridayEnding = weekdaysEnding('2026-12-18', 40);
    const weekly = intervalHistory(fridayEnding, 'weekly', mondayRequest);
    expect(weekly.bars.at(-1)?.date).toBe('2026-12-18');
    expect(weekly.excludedInProgressBar).toBe(false);
    const monthly = intervalHistory(fridayEnding, 'monthly', mondayRequest);
    expect(monthly.bars.at(-1)?.date).toBe('2026-11-30');
    expect(monthly.excludedInProgressBar).toBe(true);

    const currentWeekRequest = '2026-12-18T01:00:00.000Z';
    const currentWeek = intervalHistory(fridayEnding, 'weekly', currentWeekRequest);
    expect(currentWeek.bars.at(-1)?.date).toBe('2026-12-11');
    expect(currentWeek.excludedInProgressBar).toBe(true);

    const newMonthRequest = '2026-11-02T01:00:00.000Z';
    const octoberEnding = weekdaysEnding('2026-10-30', 40);
    const previousMonth = intervalHistory(octoberEnding, 'monthly', newMonthRequest);
    expect(previousMonth.bars.at(-1)?.date).toBe('2026-10-30');
    expect(previousMonth.excludedInProgressBar).toBe(false);
    const newWeek = intervalHistory(octoberEnding, 'weekly', newMonthRequest);
    expect(newWeek.bars.at(-1)?.date).toBe('2026-10-30');
    expect(newWeek.excludedInProgressBar).toBe(false);
  });

  it('attaches every transport-failure request attempt and underlying cause to the thrown error', async () => {
    let calls = 0;
    const cause = Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' });
    const fetchImpl = (async () => {
      calls += 1;
      throw new TypeError('fetch failed', { cause });
    }) as unknown as typeof fetch;
    let error: unknown;
    try {
      await fetchDaily('510300', 'SH', 1800, { fetchImpl, sleep: async () => undefined });
    } catch (caught) {
      error = caught;
    }
    expect(calls).toBe(4);
    const detail = failureDetailFromError(error);
    expect(detail.code).toBe('510300');
    expect(detail.exchange).toBe('SH');
    expect(detail.page).toBe(1);
    expect(detail.completedPages).toBe(0);
    expect(detail.collectedBarCount).toBe(0);
    expect(detail.lastError).toContain('UND_ERR_SOCKET');
    expect(detail.lastError).toContain('other side closed');
    expect(detail.requests).toHaveLength(4);
    detail.requests.forEach((request, index) => {
      expect(request.page).toBe(1);
      expect(request.attempt).toBe(index + 1);
      expect(request.requestedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(request.url).toContain('https://push2his.eastmoney.com/api/qt/stock/kline/get?');
      expect(request.params.secid).toBe('1.510300');
      expect(request.params.klt).toBe('101');
      expect(request.params.fqt).toBe('0');
      expect(request.params.lmt).toBe('1000');
      expect(request.httpStatus).toBeNull();
      expect(request.responseSha256).toBeNull();
      expect(request.error).toContain('UND_ERR_SOCKET');
      expect(request.error).toContain('other side closed');
    });
  });

  it('retains prior successful page evidence and HTTP status when a later body read fails', async () => {
    const endDate = new Date(`${shanghaiDate(new Date().toISOString())}T00:00:00.000Z`);
    endDate.setUTCDate(endDate.getUTCDate() - 3);
    const klines = Array.from({ length: 1000 }, (_, index) => {
      const date = new Date(endDate);
      date.setUTCDate(date.getUTCDate() - (999 - index));
      return `${date.toISOString().slice(0, 10)},0,${(1 + index / 10000).toFixed(4)}`;
    });
    const bodyText = JSON.stringify({ data: { code: '510300', market: 1, klines } });
    const expectedHash = sha256Hex(new TextEncoder().encode(bodyText));
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      if (calls === 1) return new Response(bodyText, { status: 200 });
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => { throw new Error('body stream broken'); },
      } as unknown as Response;
    }) as unknown as typeof fetch;
    let error: unknown;
    try {
      await fetchDaily('510300', 'SH', 1800, { fetchImpl, sleep: async () => undefined });
    } catch (caught) {
      error = caught;
    }
    expect(calls).toBe(5);
    const detail = failureDetailFromError(error);
    expect(detail.page).toBe(2);
    expect(detail.completedPages).toBe(1);
    expect(detail.collectedBarCount).toBe(1000);
    expect(detail.lastError).toContain('body stream broken');
    expect(detail.requests).toHaveLength(5);
    const firstPage = detail.requests[0];
    expect(firstPage.page).toBe(1);
    expect(firstPage.attempt).toBe(1);
    expect(firstPage.httpStatus).toBe(200);
    expect(firstPage.responseSha256).toBe(expectedHash);
    expect(firstPage.error).toBeUndefined();
    detail.requests.slice(1).forEach((request, index) => {
      expect(request.page).toBe(2);
      expect(request.attempt).toBe(index + 1);
      expect(request.httpStatus).toBe(200);
      expect(request.responseSha256).toBeNull();
      expect(request.error).toContain('body stream broken');
    });
  });

  it('appends failed security evidence to top-level requestEvidence without dropping prior samples', async () => {
    const previous: RequestEvidenceSummary[] = [{
      code: '510300',
      exchange: 'SH',
      requestedAt: '2026-12-21T06:00:00.000Z',
      requests: [{
        page: 1,
        attempt: 1,
        requestedAt: '2026-12-21T06:00:00.000Z',
        url: 'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=1.510300',
        params: { secid: '1.510300' },
        httpStatus: 200,
        responseSha256: 'a'.repeat(64),
      }],
    }];
    const cause = Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' });
    const fetchImpl = (async () => {
      throw new TypeError('fetch failed', { cause });
    }) as unknown as typeof fetch;
    let error: unknown;
    try {
      await fetchDaily('159915', 'SZ', 1800, { fetchImpl, sleep: async () => undefined });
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
    failed.requests.forEach((request, index) => {
      expect(request.page).toBe(1);
      expect(request.attempt).toBe(index + 1);
      expect(request.params.secid).toBe('0.159915');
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
        page: 1,
        attempt: 1,
        requestedAt: '2026-12-21T06:00:00.000Z',
        url: 'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=1.510300',
        params: { secid: '1.510300' },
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

describe.skipIf(!process.env.ETF_TOLERANCE_LIVE)('P0 真实 ETF 容差敏感性（东方财富 fqt=0）', () => {
  it('覆盖 5 只 ETF × 日/周/月，并输出 EPS 候选对分类边界的影响', async () => {
    const report: Array<Record<string, unknown>> = [];
    const requestEvidence: RequestEvidenceSummary[] = [];
    try {
      for (const [code, exchange, name] of SAMPLE) {
        const fetched = await fetchDaily(code, exchange, 1800);
        requestEvidence.push({
          code,
          exchange,
          requestedAt: fetched.requestedAt,
          requests: fetched.evidence,
        });
        expect(fetched.bars.length, `${code} 日线历史不足`).toBeGreaterThanOrEqual(1800);
        for (const interval of ['daily', 'weekly', 'monthly'] as const) {
          const { bars, history, excludedInProgressBar } = intervalHistory(fetched.bars, interval, fetched.requestedAt);
          report.push({
            requestedAt: fetched.requestedAt,
            ...summarize(code, name, interval, history, bars.length, excludedInProgressBar),
          });
        }
      }

      expect(report).toHaveLength(SAMPLE.length * 3);
      const observations = report as unknown as SummarizedObservation[];
      const productionAdmissionSummary = {
        total: observations.length,
        applicable: observations.filter((item) => item.productionAdmission.status === 'APPLICABLE').length,
        notApplicable: observations.filter((item) => item.productionAdmission.status === 'NOT_APPLICABLE').length,
        byInterval: Object.fromEntries((['daily', 'weekly', 'monthly'] as const).map((interval) => {
          const rows = observations.filter((item) => item.interval === interval);
          return [interval, {
            applicable: rows.filter((item) => item.productionAdmission.status === 'APPLICABLE').length,
            notApplicable: rows.filter((item) => item.productionAdmission.status === 'NOT_APPLICABLE').length,
          }];
        })),
      };
      console.log(JSON.stringify({
        runAt: new Date().toISOString(),
        source: SOURCE_LABEL,
        endpoint: SOURCE_URL,
        adjustment: ADJUSTMENT,
        toleranceVersion: 'tolerance-v1',
        currentDefault: TOLERANCE_VALUE,
        candidates: CANDIDATE_TOLERANCES,
        sampleCount: SAMPLE.length,
        intervalCount: 3,
        productionAdmissionSummary,
        requestEvidence,
        observations: report,
      }, null, 2));
    } catch (error) {
      console.log(JSON.stringify(buildLiveFailureReport(error, requestEvidence), null, 2));
      throw error;
    }
  }, 240_000);
});
