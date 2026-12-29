/** P7 盘中预览 —— 三周期同源预览构造引擎（§12）。
 *
 * 纯函数：同一已确认日线序列 + 同一根 provisional 日线 → 日/周/月快照。
 * 不请求网络、不写缓存/账本；provisional 绝不进入策略计算结果。
 */
import {
  MIN_MACD_BARS,
  calculateMacdFromConfirmedSeries,
  calculateMacdHistoryFromConfirmedSeries,
} from '../macd';
import type { ConfirmedTechnicalSeries, TechnicalInterval } from '../technical-state/types';
import { isIsoDate } from '../iso-date';
import { aggregateMonthly, aggregateWeekly } from './aggregate';
import { evaluateEtfProductionStrategies } from './etf-production-strategies';
import { HISTORY_TAIL_LENGTH } from './snapshot';
import { buildEtfScanSnapshotFromRows, type ScanInputRow } from './scan-engine';
import { buildProvisionalBar, isProvisionalNewer, type IntradayQuote } from './preview';
import type { DailyBar } from './history';
import type {
  EtfScanRow,
  EtfScanSnapshot,
  MacdHistorySnapshotPoint,
  PeriodKey,
  PeriodMetricSnapshot,
  StrategyResult,
} from './types';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function unavailablePeriod(period: PeriodKey, reason: string): PeriodMetricSnapshot {
  return {
    period,
    status: 'unavailable',
    barCount: 0,
    provisional: false,
    historyTail: [],
    reason,
  };
}

function previewStrategyResults(
  input: ScanInputRow,
  stale: boolean,
): StrategyResult[] {
  // Strategies always consume the confirmed sequence only. The provisional bar
  // is never passed here, so an intraday quote cannot manufacture a new signal.
  const lastConfirmed = input.daily[input.daily.length - 1];
  return evaluateEtfProductionStrategies({
    daily: input.daily,
    instrumentStatus: input.instrumentStatus,
    ...(lastConfirmed ? { asOfDate: lastConfirmed.date } : {}),
    stale,
  });
}

function previewRowMetadata(input: ScanInputRow) {
  return {
    code: input.code,
    name: input.name,
    exchange: input.exchange,
    assetClass: input.assetClass,
    marketScope: input.marketScope,
    ...(input.listingDate ? { listingDate: input.listingDate } : {}),
    instrumentStatus: input.instrumentStatus,
    ...(input.benchmark ? { benchmark: input.benchmark } : {}),
    ...(input.classificationSource ? { classificationSource: input.classificationSource } : {}),
    ...(input.sourceEvidence ? { sourceEvidence: input.sourceEvidence } : {}),
    ...(input.historySource ? { historySource: input.historySource } : {}),
    ...(input.quoteSource ? { quoteSource: input.quoteSource } : {}),
    ...(input.quoteTime ? { quoteTime: input.quoteTime } : {}),
    ...(input.tradingDate ? { tradingDate: input.tradingDate } : {}),
  };
}

function periodBars(daily: readonly DailyBar[], period: PeriodKey): readonly DailyBar[] {
  if (period === 'daily') return daily;
  if (period === 'weekly') return aggregateWeekly(daily);
  return aggregateMonthly(daily);
}

function buildPreviewPeriodSnapshot(
  period: PeriodKey,
  combinedDaily: readonly DailyBar[],
): PeriodMetricSnapshot {
  let bars: readonly DailyBar[];
  try {
    bars = periodBars(combinedDaily, period);
  } catch (error) {
    return {
      period,
      status: 'data_error',
      barCount: 0,
      provisional: false,
      historyTail: [],
      reason: `盘中预览聚合失败：${errorMessage(error)}`,
    };
  }

  const last = bars[bars.length - 1];
  const base = {
    period,
    barCount: bars.length,
    ...(last ? { lastBarDate: last.date, close: last.close } : {}),
    provisional: true,
    historyTail: [] as MacdHistorySnapshotPoint[],
  };
  if (!last) {
    return { ...base, status: 'unavailable', reason: '当前周期没有已确认或盘中临时 K 线' };
  }
  if (bars.length < MIN_MACD_BARS) {
    return {
      ...base,
      status: 'insufficient_history',
      reason: `已确认历史加盘中临时 K 线不足 MACD 公式最低 ${MIN_MACD_BARS} 根`,
    };
  }

  const series: ConfirmedTechnicalSeries = {
    interval: period as TechnicalInterval,
    asOfDate: last.date,
    bars,
    excludedInProgressBar: false,
  };
  const history = calculateMacdHistoryFromConfirmedSeries(series);
  const macd = calculateMacdFromConfirmedSeries(series, history);
  if (macd.availability !== 'ready') {
    return {
      ...base,
      status: macd.availability === 'insufficient-history' ? 'insufficient_history' : 'data_error',
      reason: macd.error,
    };
  }

  const tail = history.slice(-HISTORY_TAIL_LENGTH).map((point, index, points): MacdHistorySnapshotPoint => ({
    date: point.date,
    close: point.close,
    dif: point.dif as number,
    dea: point.dea as number,
    histogram: point.histogram as number,
    provisional: index === points.length - 1,
  }));
  const dif = macd.dif as number;
  const dea = macd.dea as number;
  return {
    ...base,
    status: 'ready',
    dif,
    dea,
    difMinusDea: dif - dea,
    histogram: macd.histogram,
    historyTail: tail,
  };
}

/** 构造不可用的预览行：保留元数据与可核验来源，不伪造任何指标字段。 */
export function buildUnavailablePreviewRow(input: ScanInputRow, reason: string): EtfScanRow {
  return {
    ...previewRowMetadata(input),
    periods: {
      monthly: unavailablePeriod('monthly', reason),
      weekly: unavailablePeriod('weekly', reason),
      daily: unavailablePeriod('daily', reason),
    },
    strategyResults: previewStrategyResults(input, true),
    fetchedAt: new Date().toISOString(),
    issues: [reason],
  };
}

/**
 * 用同源 confirmed 日线 + 同一根 provisional 日线构造预览行。
 * 报价日期不晚于已确认最后一根、asOf 不一致、报价非法或缺少确认历史时，
 * 返回带清晰 reason 的 unavailable 行，绝不覆盖确认 K 线。
 */
export function buildPreviewScanRow(
  input: ScanInputRow,
  quote: IntradayQuote,
  asOf: string,
): EtfScanRow {
  if (!isIsoDate(asOf)) {
    return buildUnavailablePreviewRow(input, `预览 asOf 日期无效：${asOf || '(empty)'}`);
  }
  if (!quote || typeof quote.date !== 'string' || !isIsoDate(quote.date)
    || typeof quote.price !== 'number' || !Number.isFinite(quote.price) || quote.price <= 0) {
    return buildUnavailablePreviewRow(input, '盘中报价无效（缺少有效交易日期或最新价），拒绝构造临时 K 线');
  }
  if (quote.date !== asOf) {
    return buildUnavailablePreviewRow(
      input,
      `报价交易日期 ${quote.date} 与预览 asOf ${asOf} 不一致，拒绝混合日期`,
    );
  }
  const confirmedDaily = input.daily;
  const lastConfirmed = confirmedDaily[confirmedDaily.length - 1];
  if (!lastConfirmed) {
    return buildUnavailablePreviewRow(input, '缺少已确认日线历史，拒绝仅用盘中报价构造预览');
  }
  if (!isIsoDate(lastConfirmed.date)) {
    return buildUnavailablePreviewRow(input, `已确认最后一根日期无效：${lastConfirmed.date}`);
  }
  if (!isProvisionalNewer(lastConfirmed.date, quote.date)) {
    return buildUnavailablePreviewRow(
      input,
      `报价交易日期 ${quote.date} 不晚于已确认最后一根 ${lastConfirmed.date}，拒绝用盘中价覆盖确认 K 线`,
    );
  }
  const provisionalBar = buildProvisionalBar(confirmedDaily, quote);
  if (!provisionalBar) {
    return buildUnavailablePreviewRow(input, '盘中报价非法或未晚于已确认历史，拒绝构造临时 K 线');
  }

  const combinedDaily = [...confirmedDaily, provisionalBar];
  const periods = {
    monthly: buildPreviewPeriodSnapshot('monthly', combinedDaily),
    weekly: buildPreviewPeriodSnapshot('weekly', combinedDaily),
    daily: buildPreviewPeriodSnapshot('daily', combinedDaily),
  } as Record<PeriodKey, PeriodMetricSnapshot>;

  const rowMetadata = previewRowMetadata(input);
  return {
    ...rowMetadata,
    tradingDate: quote.date,
    ...(quote.quoteTime ?? input.quoteTime ? { quoteTime: quote.quoteTime ?? input.quoteTime } : {}),
    periods,
    strategyResults: previewStrategyResults(input, false),
    fetchedAt: new Date().toISOString(),
    issues: [],
  };
}

export interface PreviewScanRowInput {
  input: ScanInputRow;
  quote: IntradayQuote;
}

/** 组装 mode=preview 的临时快照；不修改任何 confirmed 快照或缓存。 */
export function buildPreviewSnapshotFromRows(
  asOf: string,
  rows: readonly EtfScanRow[],
): EtfScanSnapshot {
  return buildEtfScanSnapshotFromRows({
    mode: 'preview',
    asOf,
    adjustment: 'none',
    rows,
  });
}

export function buildPreviewEtfScanSnapshot(options: {
  asOf: string;
  rows: readonly PreviewScanRowInput[];
}): EtfScanSnapshot {
  const rows = options.rows.map(({ input, quote }) => buildPreviewScanRow(input, quote, options.asOf));
  return buildPreviewSnapshotFromRows(options.asOf, rows);
}
