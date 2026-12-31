import type { ConfirmedTechnicalSeries } from './technical-state/types';
import { formatIsoDateDay, isIsoDate, mondayEpochDay, parseIsoDateDay } from './iso-date';

export type MacdInterval = 'daily' | 'weekly' | 'monthly';
export type MacdTone = 'bullish' | 'bearish' | 'mixed' | 'neutral' | 'unknown';
export type MacdAvailability = 'ready' | 'insufficient-history' | 'unavailable' | 'invalid-data';
export type MacdCrossDirection = 'golden' | 'death' | 'unknown';
export type MacdCrossEvent = 'golden' | 'death' | 'none' | 'unknown';
export type MacdZeroAxis = 'above' | 'below' | 'at-zero' | 'unknown';
export type MacdLineRelation = 'bullish' | 'bearish' | 'equal' | 'unknown';
export type MacdArrangement =
  | 'new-golden' | 'new-death' | 'bull-after-golden' | 'bear-after-death'
  | 'bull-history-unknown' | 'bear-history-unknown' | 'neutral' | 'unknown';
export type MacdMomentum =
  | 'bull-strengthening' | 'bull-weakening' | 'bear-strengthening'
  | 'bear-weakening' | 'neutral' | 'unknown';

export interface MacdBar { date: string; close: string | number }
export interface MacdQuoteContext { tradingDate?: string; quotedAt?: string }
export interface MacdHistoryPoint {
  date: string;
  close: number;
  dif?: number;
  dea?: number;
  histogram?: number;
  formulaReady: boolean;
  zeroAxis: MacdZeroAxis;
  lineRelation: MacdLineRelation;
  crossEvent: MacdCrossEvent;
  lastCross: MacdCrossDirection;
  lastCrossDate?: string;
  arrangement: MacdArrangement;
  arrangementStartDate?: string;
  momentum: MacdMomentum;
}

export interface MacdPeriodState {
  interval: MacdInterval;
  availability: MacdAvailability;
  asOfDate?: string;
  error?: string;
  /** Number of confirmed bars consumed by the EMA chain. */
  barsUsed?: number;
  /** First confirmed bar used as the deterministic EMA seed. */
  emaSeedDate?: string;
  /** Bars beyond the 35-bar formula minimum used by the EMA seed calculation. */
  preRollBars?: number;
  dif?: number;
  dea?: number;
  histogram?: number;
  zeroAxis: MacdZeroAxis;
  lineRelation: MacdLineRelation;
  crossEvent: MacdCrossEvent;
  lastCross: MacdCrossDirection;
  lastCrossDate?: string;
  arrangement: MacdArrangement;
  arrangementStartDate?: string;
  momentum: MacdMomentum;
  zeroTone: MacdTone;
  arrangementTone: MacdTone;
  momentumTone: MacdTone;
}
export interface MacdMultiTimeframeState {
  daily: MacdPeriodState;
  weekly: MacdPeriodState;
  monthly: MacdPeriodState;
  summary: string;
  summaryDetail: string;
  summaryTone: MacdTone;
  detailTone: MacdTone;
}

const FAST_PERIOD = 12;
const SLOW_PERIOD = 26;
const SIGNAL_PERIOD = 9;
export const MIN_MACD_BARS = SLOW_PERIOD + SIGNAL_PERIOD;

/** Empirically observed stability gate from 4 ETFs × 3 intervals, rolling seed comparison. */
export const MACD_STABILITY_MIN_BARS: Readonly<Record<MacdInterval, number>> = {
  daily: 160,
  weekly: 160,
  monthly: 100,
};

export function minimumMacdHistoryBars(interval: MacdInterval): number {
  return MACD_STABILITY_MIN_BARS[interval];
}

export function insufficientMacdPeriod(interval: MacdInterval, error: string): MacdPeriodState {
  return emptyPeriod(interval, error, 'insufficient-history');
}
export function invalidMacdPeriod(interval: MacdInterval, error: string): MacdPeriodState {
  return emptyPeriod(interval, error, 'invalid-data');
}

function intervalKey(date: string, interval: MacdInterval): string {
  if (interval === 'daily') return date;
  if (interval === 'monthly') return date.slice(0, 7);
  const day = parseIsoDateDay(date);
  if (day !== undefined) return formatIsoDateDay(mondayEpochDay(day));
  // Preserve the previous failure mode for malformed calendar dates.
  const parsed = new Date(date + 'T00:00:00.000Z');
  const daysSinceMonday = (parsed.getUTCDay() + 6) % 7;
  parsed.setUTCDate(parsed.getUTCDate() - daysSinceMonday);
  return parsed.toISOString().slice(0, 10);
}

function emptyPeriod(interval: MacdInterval, error: string, availability: MacdAvailability = 'invalid-data'): MacdPeriodState {
  return {
    interval, availability, error, zeroAxis: 'unknown', lineRelation: 'unknown', crossEvent: 'unknown',
    lastCross: 'unknown', arrangement: 'unknown', momentum: 'unknown',
    zeroTone: 'unknown', arrangementTone: 'unknown', momentumTone: 'unknown',
  };
}
export function unavailableMacdPeriod(interval: MacdInterval, error: string): MacdPeriodState {
  return emptyPeriod(interval, error, 'unavailable');
}

function ema(values: number[], period: number): number[] {
  const alpha = 2 / (period + 1);
  const out: number[] = [];
  let previous = values[0];
  out.push(previous);
  for (let i = 1; i < values.length; i += 1) {
    previous = values[i] * alpha + previous * (1 - alpha);
    out.push(previous);
  }
  return out;
}


function macdMomentumAt(histogram: number, previousHistogram: number | undefined): MacdMomentum {
  if (previousHistogram === undefined) return 'unknown';
  if (histogram > 0) {
    if (histogram > previousHistogram) return 'bull-strengthening';
    if (histogram < previousHistogram) return 'bull-weakening';
  } else if (histogram < 0) {
    if (Math.abs(histogram) > Math.abs(previousHistogram)) return 'bear-strengthening';
    if (Math.abs(histogram) < Math.abs(previousHistogram)) return 'bear-weakening';
  }
  return 'neutral';
}

function arrangementAt(
  crossEvent: MacdCrossEvent,
  lineRelation: MacdLineRelation,
  lastCross: MacdCrossDirection,
): MacdArrangement {
  if (crossEvent === 'golden') return 'new-golden';
  if (crossEvent === 'death') return 'new-death';
  if (lineRelation === 'bullish') return lastCross === 'golden' ? 'bull-after-golden' : 'bull-history-unknown';
  if (lineRelation === 'bearish') return lastCross === 'death' ? 'bear-after-death' : 'bear-history-unknown';
  if (lineRelation === 'equal') return 'neutral';
  return 'unknown';
}

interface MacdSeriesArrays {
  dif: number[];
  dea: number[];
  histogram: number[];
}

function buildMacdSeriesArrays(bars: readonly { date: string; close: number }[]): MacdSeriesArrays {
  const closes = bars.map((bar) => bar.close);
  const fast = ema(closes, FAST_PERIOD);
  const slow = ema(closes, SLOW_PERIOD);
  const dif = fast.map((value, index) => value - slow[index]);
  const dea = ema(dif, SIGNAL_PERIOD);
  const histogram = dif.map((value, index) => 2 * (value - dea[index]));
  return { dif, dea, histogram };
}

/**
 * Build history points from `fromIndex` onward. Cross state is still walked from
 * bar 0 so the trailing window carries identical lastCross/arrangement values.
 */
function buildMacdHistoryPoints(
  bars: readonly { date: string; close: number }[],
  series: MacdSeriesArrays,
  fromIndex: number,
): MacdHistoryPoint[] {
  const { dif, dea, histogram } = series;
  const points: MacdHistoryPoint[] = [];
  let lastCross: MacdCrossDirection = 'unknown';
  let lastCrossDate: string | undefined;
  for (let index = 0; index < bars.length; index += 1) {
    const bar = bars[index];
    let crossEvent: MacdCrossEvent = index === 0 ? 'unknown' : 'none';
    if (index > 0 && dif[index - 1] <= dea[index - 1] && dif[index] > dea[index]) {
      crossEvent = 'golden';
      lastCross = 'golden';
      lastCrossDate = bar.date;
    } else if (index > 0 && dif[index - 1] >= dea[index - 1] && dif[index] < dea[index]) {
      crossEvent = 'death';
      lastCross = 'death';
      lastCrossDate = bar.date;
    }
    if (index < fromIndex) continue;
    const lineRelation: MacdLineRelation = dif[index] > dea[index] ? 'bullish' : dif[index] < dea[index] ? 'bearish' : 'equal';
    const zeroAxis: MacdZeroAxis = dif[index] > 0 ? 'above' : dif[index] < 0 ? 'below' : 'at-zero';
    const arrangement = arrangementAt(crossEvent, lineRelation, lastCross);
    const arrangementStartDate = lastCrossDate && (
      (lineRelation === 'bullish' && lastCross === 'golden') ||
      (lineRelation === 'bearish' && lastCross === 'death')
    ) ? lastCrossDate : undefined;
    points.push({
      date: bar.date,
      close: bar.close,
      dif: dif[index],
      dea: dea[index],
      histogram: histogram[index],
      formulaReady: index >= MIN_MACD_BARS - 1,
      zeroAxis,
      lineRelation,
      crossEvent,
      lastCross,
      ...(lastCrossDate ? { lastCrossDate } : {}),
      arrangement,
      ...(arrangementStartDate ? { arrangementStartDate } : {}),
      momentum: macdMomentumAt(histogram[index], index > 0 ? histogram[index - 1] : undefined),
    });
  }
  return points;
}

function buildMacdHistory(bars: readonly { date: string; close: number }[]): MacdHistoryPoint[] {
  if (bars.length === 0) return [];
  return buildMacdHistoryPoints(bars, buildMacdSeriesArrays(bars), 0);
}

/** Historical MACD formula output for every supplied confirmed bar, even when
 * the longer product-state stability gate has not yet been reached. */
export function calculateMacdHistoryFromConfirmedSeries(series: ConfirmedTechnicalSeries): MacdHistoryPoint[] {
  const { bars } = series;
  if (bars.length === 0 || series.asOfDate !== bars[bars.length - 1]?.date) return [];
  let previousDate = '';
  for (const bar of bars) {
    if (!hasIsoDateFormat(bar.date) || bar.date <= previousDate ||
        !Number.isFinite(bar.close) || bar.close <= 0) return [];
    previousDate = bar.date;
  }
  return buildMacdHistory(bars);
}

function isClosedLatestPeriod(
  bars: Array<{ date: string; close: number }>,
  interval: MacdInterval,
  context: MacdQuoteContext,
): boolean {
  const tradingDate = context.tradingDate;
  const last = bars.at(-1);
  if (!tradingDate || !last || intervalKey(last.date, interval) !== intervalKey(tradingDate, interval)) return true;
  // Weekly/monthly candles close with the period itself: an intraweek 15:00 stamp proves
  // nothing about the week's close, so any bar sharing the quote's period is unconfirmed
  // and excluded. The bar is picked up only after the quote date moves past the period.
  if (interval !== 'daily') return false;
  // Daily candles close at 15:00 Beijing time. Confirm with the source stamp, never device time.
  // If missing/ambiguous, fail closed.
  const quotedDate = context.quotedAt?.match(/^(\d{4}-\d{2}-\d{2})/)?.[1];
  const timeMatch = context.quotedAt?.match(/(?:^|\s)(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (quotedDate !== tradingDate || !timeMatch) return false;
  return Number(timeMatch[1]) * 60 + Number(timeMatch[2]) >= 15 * 60;
}

export type ConfirmedMacdBarsSelection =
  | {
      valid: true;
      bars: Array<{ date: string; close: number }>;
      excludedInProgressBar: boolean;
    }
  | { valid: false; reason: string; availability: 'unavailable' | 'invalid-data' };

function isCalendarDate(value: string): boolean {
  return isIsoDate(value);
}

/** Structural YYYY-MM-DD check matching the original /^\d{4}-\d{2}-\d{2}$/ regex without RegExp cost. */
function hasIsoDateFormat(value: string): boolean {
  if (value.length !== 10 || value[4] !== '-' || value[7] !== '-') return false;
  for (let index = 0; index < 10; index += 1) {
    if (index === 4 || index === 7) continue;
    const code = value.charCodeAt(index);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

/**
 * Selects only source-date-confirmed bars. Missing/invalid source dates fail closed;
 * a same-day daily bar requires a same-day Beijing timestamp >= 15:00, and a weekly
 * or monthly bar in the quote's current period is always excluded.
 */
type NormalizedConfirmedBars =
  | { ok: true; bars: Array<{ date: string; close: number }> }
  | { ok: false; reason: string; availability: 'unavailable' | 'invalid-data' };

function normalizeConfirmedMacdBarsLegacy(sourceBars: readonly MacdBar[]): NormalizedConfirmedBars {
  const byDate = new Map<string, number>();
  let previousDate = '';
  let alreadySorted = true;
  for (const bar of sourceBars) {
    if (!isCalendarDate(bar.date)) return { ok: false, reason: 'K 线日期无效', availability: 'invalid-data' };
    const close = typeof bar.close === 'number' ? bar.close : Number(String(bar.close).trim());
    if (!Number.isFinite(close) || close <= 0) return { ok: false, reason: 'K 线收盘价无效', availability: 'invalid-data' };
    const existing = byDate.get(bar.date);
    if (existing !== undefined && existing !== close) {
      return { ok: false, reason: '同一交易日期存在冲突收盘价', availability: 'invalid-data' };
    }
    if (previousDate && bar.date < previousDate) alreadySorted = false;
    previousDate = bar.date;
    byDate.set(bar.date, close);
  }

  const entries = [...byDate.entries()];
  if (!alreadySorted) entries.sort(([a], [b]) => a.localeCompare(b));
  return { ok: true, bars: entries.map(([date, close]) => ({ date, close })) };
}

function normalizeConfirmedMacdBars(sourceBars: readonly MacdBar[]): NormalizedConfirmedBars {
  if (sourceBars.length === 0) return { ok: true, bars: [] };
  // Ascending unique dates are the production contract: build the normalized
  // array directly and fall back to the sort/dedupe map only for out-of-order input.
  const normalized: Array<{ date: string; close: number }> = [];
  let previousDate = '';
  for (const bar of sourceBars) {
    if (!isCalendarDate(bar.date)) return { ok: false, reason: 'K 线日期无效', availability: 'invalid-data' };
    const close = typeof bar.close === 'number' ? bar.close : Number(String(bar.close).trim());
    if (!Number.isFinite(close) || close <= 0) return { ok: false, reason: 'K 线收盘价无效', availability: 'invalid-data' };
    if (previousDate) {
      if (bar.date < previousDate) return normalizeConfirmedMacdBarsLegacy(sourceBars);
      if (bar.date === previousDate) {
        const last = normalized[normalized.length - 1];
        if (last.close !== close) return { ok: false, reason: '同一交易日期存在冲突收盘价', availability: 'invalid-data' };
        continue;
      }
    }
    previousDate = bar.date;
    normalized.push({ date: bar.date, close });
  }
  return { ok: true, bars: normalized };
}

export function selectConfirmedMacdBars(
  sourceBars: readonly MacdBar[],
  interval: MacdInterval,
  context: MacdQuoteContext,
): ConfirmedMacdBarsSelection {
  const tradingDate = context.tradingDate;
  if (!tradingDate || !isCalendarDate(tradingDate)) {
    return { valid: false, reason: '缺少有效可信行情交易日期，无法确认 K 线收盘状态', availability: 'unavailable' };
  }

  const normalizedResult = normalizeConfirmedMacdBars(sourceBars);
  if (!normalizedResult.ok) {
    return { valid: false, reason: normalizedResult.reason, availability: normalizedResult.availability };
  }
  const normalized = normalizedResult.bars;
  if (normalized.length === 0) return { valid: false, reason: '没有可用的历史 K 线', availability: 'unavailable' };

  const last = normalized[normalized.length - 1];
  if (last.date > tradingDate) {
    return { valid: false, reason: '历史 K 线日期晚于可信行情交易日期', availability: 'invalid-data' };
  }

  const latestClosed = isClosedLatestPeriod(normalized, interval, context);
  const bars = latestClosed ? normalized : normalized.slice(0, -1);
  return { valid: true, bars, excludedInProgressBar: !latestClosed };
}

export function calculateMacdPeriod(
  sourceBars: MacdBar[],
  interval: MacdInterval,
  context: MacdQuoteContext = {},
): MacdPeriodState {
  const selection = selectConfirmedMacdBars(sourceBars, interval, context);
  if (!selection.valid) return emptyPeriod(interval, selection.reason, selection.availability);
  const bars = selection.bars;
  if (bars.length === 0) return emptyPeriod(interval, '没有已确认收盘的历史 K 线', 'unavailable');
  const minimumStableBars = minimumMacdHistoryBars(interval);
  if (bars.length < minimumStableBars) {
    return insufficientMacdPeriod(interval, '已确认历史 K 线不足 ' + minimumStableBars + ' 根，当前周期 MACD 状态不发布');
  }
  return calculateMacdFromConfirmedSeries({
    interval,
    asOfDate: bars[bars.length - 1].date,
    bars,
    excludedInProgressBar: selection.excludedInProgressBar,
  });

}

/** MACD calculation entry point for the shared, already-confirmed historical series. */
export function calculateMacdFromConfirmedSeries(
  series: ConfirmedTechnicalSeries,
  history?: readonly MacdHistoryPoint[],
): MacdPeriodState {
  const { interval, bars } = series;
  if (bars.length === 0) return emptyPeriod(interval, '没有已确认收盘的历史 K 线', 'insufficient-history');
  if (series.asOfDate !== bars[bars.length - 1]?.date) return emptyPeriod(interval, 'asOfDate 与最后一根确认 K 线日期不一致');
  let previousDate = '';
  for (const bar of bars) {
    if (!hasIsoDateFormat(bar.date) || bar.date <= previousDate) return emptyPeriod(interval, '确认序列日期无效、未排序或存在重复日期');
    if (!Number.isFinite(bar.close) || bar.close <= 0) return emptyPeriod(interval, '确认序列包含非正数或非有限收盘价');
    previousDate = bar.date;
  }
  if (bars.length < MIN_MACD_BARS) {
    return emptyPeriod(interval, '已确认历史 K 线不足 ' + MIN_MACD_BARS + ' 根，无法计算 MACD(12,26,9)', 'insufficient-history');
  }
  if (history && (history.length !== bars.length || history.some((point, index) =>
    point.date !== bars[index]?.date || point.close !== bars[index]?.close
  ))) return emptyPeriod(interval, 'MACD 历史结果与确认序列日期或收盘价不一致');
  const calculatedHistory = history ?? buildMacdHistory(bars);
  const latest = calculatedHistory[calculatedHistory.length - 1];
  if (!latest) return emptyPeriod(interval, 'MACD 历史计算结果不完整');
  return readyMacdPeriod(interval, bars, latest);
}

function readyMacdPeriod(
  interval: MacdInterval,
  bars: readonly { date: string; close: number }[],
  latest: MacdHistoryPoint,
): MacdPeriodState {
  return {
    interval,
    availability: 'ready',
    asOfDate: latest.date,
    barsUsed: bars.length,
    emaSeedDate: bars[0].date,
    preRollBars: Math.max(0, bars.length - MIN_MACD_BARS),
    dif: latest.dif,
    dea: latest.dea,
    histogram: latest.histogram,
    zeroAxis: latest.zeroAxis,
    lineRelation: latest.lineRelation,
    crossEvent: latest.crossEvent,
    lastCross: latest.lastCross,
    ...(latest.lastCrossDate ? { lastCrossDate: latest.lastCrossDate } : {}),
    arrangement: latest.arrangement,
    ...(latest.arrangementStartDate ? { arrangementStartDate: latest.arrangementStartDate } : {}),
    momentum: latest.momentum,
    zeroTone: latest.zeroAxis === 'above' ? 'bullish' : latest.zeroAxis === 'below' ? 'bearish' : 'neutral',
    arrangementTone:
      latest.arrangement === 'new-golden' || latest.arrangement === 'bull-after-golden' ? 'bullish' :
      latest.arrangement === 'new-death' || latest.arrangement === 'bear-after-death' ? 'bearish' : 'neutral',
    momentumTone:
      latest.momentum === 'bull-strengthening' ? 'bullish' :
      latest.momentum === 'bear-strengthening' ? 'bearish' :
      latest.momentum === 'bull-weakening' || latest.momentum === 'bear-weakening' ? 'mixed' :
      latest.momentum === 'neutral' ? 'neutral' : 'unknown',
  };
}

export interface MacdSnapshotFromConfirmedSeries {
  state: MacdPeriodState;
  /** Only the trailing points requested by the caller; latest point matches state. */
  history: MacdHistoryPoint[];
}

/**
 * Windowed equivalent of calculateMacdHistoryFromConfirmedSeries +
 * calculateMacdFromConfirmedSeries for snapshot builders that only consume the
 * latest state and a short trailing window. Arithmetic, validation order and
 * ready/invalid/insufficient results match the two-call path exactly.
 */
export function calculateMacdSnapshotFromConfirmedSeries(
  series: ConfirmedTechnicalSeries,
  tailLength: number,
): MacdSnapshotFromConfirmedSeries {
  const { interval, bars } = series;
  if (bars.length === 0) {
    return { state: emptyPeriod(interval, '没有已确认收盘的历史 K 线', 'insufficient-history'), history: [] };
  }
  if (series.asOfDate !== bars[bars.length - 1]?.date) {
    return { state: emptyPeriod(interval, 'asOfDate 与最后一根确认 K 线日期不一致'), history: [] };
  }
  let previousDate = '';
  for (const bar of bars) {
    if (!hasIsoDateFormat(bar.date) || bar.date <= previousDate) {
      return { state: emptyPeriod(interval, '确认序列日期无效、未排序或存在重复日期'), history: [] };
    }
    if (!Number.isFinite(bar.close) || bar.close <= 0) {
      return { state: emptyPeriod(interval, '确认序列包含非正数或非有限收盘价'), history: [] };
    }
    previousDate = bar.date;
  }
  if (bars.length < MIN_MACD_BARS) {
    return {
      state: emptyPeriod(interval, '已确认历史 K 线不足 ' + MIN_MACD_BARS + ' 根，无法计算 MACD(12,26,9)', 'insufficient-history'),
      history: [],
    };
  }
  const arrays = buildMacdSeriesArrays(bars);
  const windowLength = Number.isFinite(tailLength) ? Math.max(1, Math.trunc(tailLength)) : 1;
  const history = buildMacdHistoryPoints(bars, arrays, Math.max(0, bars.length - windowLength));
  const latest = history[history.length - 1];
  if (!latest) return { state: emptyPeriod(interval, 'MACD 历史计算结果不完整'), history: [] };
  return { state: readyMacdPeriod(interval, bars, latest), history };
}

const INTERVAL_LABEL: Record<MacdInterval, string> = { monthly: '月线', weekly: '周线', daily: '日线' };

export function macdArrangementLabel(state: MacdPeriodState): string {
  if (state.availability === 'insufficient-history') return '历史不足';
  if (state.availability !== 'ready') return state.availability === 'invalid-data' ? '数据无效' : '数据不可用';
  switch (state.arrangement) {
    case 'new-golden': return '新金叉';
    case 'new-death': return '新死叉';
    case 'bull-after-golden': return '金叉后多头排列';
    case 'bear-after-death': return '死叉后空头排列';
    case 'bull-history-unknown': return '多头排列·交叉历史不足';
    case 'bear-history-unknown': return '空头排列·交叉历史不足';
    case 'neutral': return 'DIF/DEA 重合';
    default: return '状态不明';
  }
}
export function macdZeroAxisLabel(state: MacdPeriodState): string {
  if (state.availability === 'insufficient-history') return '历史不足';
  if (state.availability !== 'ready') return state.availability === 'invalid-data' ? '数据无效' : '数据不可用';
  if (state.zeroAxis === 'above') return 'DIF 零轴上方';
  if (state.zeroAxis === 'below') return 'DIF 零轴下方';
  if (state.zeroAxis === 'at-zero') return 'DIF 位于零轴';
  return '状态不明';
}
export function macdMomentumLabel(state: MacdPeriodState): string {
  if (state.availability === 'insufficient-history') return '历史不足';
  if (state.availability !== 'ready') return state.availability === 'invalid-data' ? '数据无效' : '数据不可用';
  switch (state.momentum) {
    case 'bull-strengthening': return '多头动能增强';
    case 'bull-weakening': return '多头动能减弱';
    case 'bear-strengthening': return '空头动能增强';
    case 'bear-weakening': return '空头动能减弱';
    case 'neutral': return '动能变化不明显';
    default: return '动能不明';
  }
}
export function summarizeMacdPeriods(
  periods: { daily: MacdPeriodState; weekly: MacdPeriodState; monthly: MacdPeriodState },
): MacdMultiTimeframeState {
  const ordered: MacdPeriodState[] = [periods.monthly, periods.weekly, periods.daily];
  const available = ordered.filter((state) => !state.error && state.zeroAxis !== 'unknown');
  if (available.length !== 3) {
    return {
      ...periods, summary: 'MACD 数据不完整',
      summaryDetail: available.length === 0 ? '刷新行情后重试' : '部分周期不可用',
      summaryTone: 'unknown', detailTone: 'unknown',
    };
  }
  const axes = ordered.map((state) => state.zeroAxis);
  const allBullish = axes.every((axis) => axis === 'above');
  const allBearish = axes.every((axis) => axis === 'below');
  const summary = allBullish ? '三周期 DIF 位于零轴上方' : allBearish ? '三周期 DIF 位于零轴下方' : 'DIF 零轴位置分化';
  const summaryTone: MacdTone = allBullish || allBearish ? 'neutral' : 'mixed';
  const fresh = ordered.find((state) => state.crossEvent === 'golden' || state.crossEvent === 'death');
  let summaryDetail: string;
  let detailTone: MacdTone;
  if (fresh) {
    summaryDetail = INTERVAL_LABEL[fresh.interval] + (fresh.crossEvent === 'golden' ? '新金叉' : '新死叉');
    detailTone = fresh.crossEvent === 'golden' ? 'bullish' : 'bearish';
    if ((allBullish && fresh.crossEvent === 'death') || (allBearish && fresh.crossEvent === 'golden')) detailTone = 'mixed';
  } else {
    summaryDetail = macdMomentumLabel(periods.daily);
    detailTone = periods.daily.momentumTone;
  }
  return { ...periods, summary, summaryDetail, summaryTone, detailTone };
}
