/**
 * Relative Price Strength (RPS) pure calculation, verified against
 * Sequoia-X commit 1bc54e5617b25f3c2c27ffb67750f45e4292bc32:
 * sequoia_x/strategy/rps_breakout.py.
 *
 * RPS here is a cross-sectional percentile rank of trailing closes, not a
 * return forecast or a win-rate estimate. Stock and ETF pools are ranked
 * independently; no provider, storage, UI, scheduler or generic DSL is added.
 */
import type { AssetType } from './types';

export interface RpsPriceBar {
  date: string;
  close: number;
  /** Required for the replayable Sequoia-X 120-day rolling-high breakout check. */
  high?: number;
}

export interface RpsSecurityHistory {
  symbol: string;
  assetType: AssetType;
  bars: readonly RpsPriceBar[];
}

export interface RpsBreakoutOptions {
  /** Sequoia-X default: 120 rows back for the trailing return. */
  period?: number;
  /** Sequoia-X default: top percentile cutoff >= 90. */
  threshold?: number;
  /** Sequoia-X default: rolling high window uses rps_period (120). */
  highWindow?: number;
  /** Sequoia-X default: min_periods = rps_period // 2 = 60. */
  highMinPeriods?: number;
  /** Sequoia-X default: close >= rollingHigh * 0.90. */
  breakoutRatio?: number;
  /** Optional cutoff; bars after this date are ignored. */
  asOfDate?: string;
}

export type RpsBreakoutStatus = 'MATCH' | 'NO_MATCH' | 'UNKNOWN';

export interface RpsBreakoutResult {
  symbol: string;
  assetType: AssetType;
  status: RpsBreakoutStatus;
  /** Decimal trailing return: (close_latest - close_{period} rows ago) / close_{period} rows ago. */
  periodReturn?: number;
  /** Cross-sectional percentile rank within the same asset pool, 0..100. */
  rps?: number;
  rollingHigh?: number;
  reason?: string;
}

interface ResolvedOptions {
  period: number;
  threshold: number;
  highWindow: number;
  highMinPeriods: number;
  breakoutRatio: number;
  asOfDate?: string;
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function resolveOptions(options: RpsBreakoutOptions | undefined): ResolvedOptions | string {
  const period = options?.period ?? 120;
  const threshold = options?.threshold ?? 90;
  const highWindow = options?.highWindow ?? period;
  const highMinPeriods = options?.highMinPeriods ?? Math.floor(period / 2);
  const breakoutRatio = options?.breakoutRatio ?? 0.90;
  if (!Number.isInteger(period) || period < 2) return 'INVALID_PARAMETERS:period';
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) return 'INVALID_PARAMETERS:threshold';
  if (!Number.isInteger(highWindow) || highWindow < 1) return 'INVALID_PARAMETERS:highWindow';
  if (!Number.isInteger(highMinPeriods) || highMinPeriods < 1 || highMinPeriods > highWindow) {
    return 'INVALID_PARAMETERS:highMinPeriods';
  }
  if (!Number.isFinite(breakoutRatio) || breakoutRatio <= 0) return 'INVALID_PARAMETERS:breakoutRatio';
  if (options?.asOfDate !== undefined && !isCalendarDate(options.asOfDate)) {
    return 'INVALID_AS_OF_DATE';
  }
  return { period, threshold, highWindow, highMinPeriods, breakoutRatio, ...(options?.asOfDate ? { asOfDate: options.asOfDate } : {}) };
}

interface PreparedHistory {
  symbol: string;
  assetType: AssetType;
  bars: readonly RpsPriceBar[];
  error?: string;
}

function prepareHistory(history: RpsSecurityHistory, asOfDate?: string): PreparedHistory {
  if (history.assetType !== 'stock' && history.assetType !== 'etf') {
    return { symbol: history.symbol, assetType: history.assetType, bars: [], error: 'INVALID_ASSET_TYPE' };
  }
  const selected = asOfDate === undefined
    ? history.bars
    : history.bars.filter((bar) => bar.date <= asOfDate);
  if (selected.length === 0) {
    return { symbol: history.symbol, assetType: history.assetType, bars: [], error: 'NO_HISTORY' };
  }
  let previous: string | undefined;
  for (const bar of selected) {
    if (!isCalendarDate(bar.date)) {
      return { symbol: history.symbol, assetType: history.assetType, bars: [], error: `INVALID_HISTORY:${String(bar.date)}` };
    }
    if (!Number.isFinite(bar.close) || bar.close <= 0) {
      return { symbol: history.symbol, assetType: history.assetType, bars: [], error: `INVALID_HISTORY:${bar.date}` };
    }
    if (bar.high !== undefined && (!Number.isFinite(bar.high) || bar.high <= 0)) {
      return { symbol: history.symbol, assetType: history.assetType, bars: [], error: `INVALID_HISTORY:${bar.date}:high` };
    }
    if (previous !== undefined && bar.date <= previous) {
      return { symbol: history.symbol, assetType: history.assetType, bars: [], error: `INVALID_HISTORY:duplicate_or_unordered:${bar.date}` };
    }
    previous = bar.date;
  }
  return { symbol: history.symbol, assetType: history.assetType, bars: selected };
}

/** Pandas rank(pct=True) default method='average', ascending, multiplied by 100. */
function percentileRank(value: number, values: readonly number[]): number {
  const less = values.filter((candidate) => candidate < value).length;
  const equal = values.filter((candidate) => candidate === value).length;
  const averageRank = less + (equal + 1) / 2;
  return (averageRank / values.length) * 100;
}

/**
 * Evaluate RPS breakout for a mixed input list while enforcing separate
 * asset pools. Results are returned in input order; each result belongs to
 * exactly one pool.
 */
export function evaluateRpsBreakout(
  histories: readonly RpsSecurityHistory[],
  options?: RpsBreakoutOptions,
): RpsBreakoutResult[] {
  const resolved = resolveOptions(options);
  if (typeof resolved === 'string') {
    return histories.map((history) => ({
      symbol: history.symbol, assetType: history.assetType, status: 'UNKNOWN', reason: resolved,
    }));
  }

  const duplicateKeys = new Set<string>();
  const seenKeys = new Set<string>();
  for (const history of histories) {
    const key = `${history.assetType}\u0000${history.symbol}`;
    if (seenKeys.has(key)) duplicateKeys.add(key);
    seenKeys.add(key);
  }

  const prepared = histories.map((history) => prepareHistory(history, resolved.asOfDate));
  const byPool = new Map<AssetType, PreparedHistory[]>();
  for (const history of prepared) {
    if (history.error) continue;
    if (duplicateKeys.has(`${history.assetType}\u0000${history.symbol}`)) continue;
    const list = byPool.get(history.assetType) ?? [];
    list.push(history);
    byPool.set(history.assetType, list);
  }

  const computed = new Map<number, RpsBreakoutResult>();
  for (const [assetType, pool] of byPool) {
    const poolLatestDate = pool.reduce((latest, history) =>
      history.bars[history.bars.length - 1].date > latest ? history.bars[history.bars.length - 1].date : latest,
    '');
    // Sequoia-X ranks every same-date security with a valid trailing return
    // before applying the rolling-high breakout filter. A missing/insufficient
    // high series must not change the percentile denominator for other symbols.
    const returnCandidates: Array<{
      index: number;
      history: PreparedHistory;
      periodReturn: number;
      rollingHigh?: number;
      highError?: string;
    }> = [];
    for (const history of pool) {
      const index = prepared.indexOf(history);
      const bars = history.bars;
      const latest = bars[bars.length - 1];
      if (latest.date !== poolLatestDate) {
        computed.set(index, {
          symbol: history.symbol, assetType, status: 'UNKNOWN',
          reason: `MISSING_LATEST_BAR:poolLatest=${poolLatestDate},symbolLatest=${latest.date}`,
        });
        continue;
      }
      if (bars.length < resolved.period + 1) {
        computed.set(index, {
          symbol: history.symbol, assetType, status: 'UNKNOWN',
          reason: `INSUFFICIENT_HISTORY:required=${resolved.period + 1},available=${bars.length}`,
        });
        continue;
      }

      const referenceClose = bars[bars.length - 1 - resolved.period].close;
      const periodReturn = (latest.close - referenceClose) / referenceClose;
      const highSlice = bars.slice(-resolved.highWindow);
      const availableHighs = highSlice.flatMap((bar) =>
        bar.high === undefined ? [] : [bar.high],
      );
      let rollingHigh: number | undefined;
      let highError: string | undefined;
      if (availableHighs.length < resolved.highMinPeriods) {
        highError = availableHighs.length === 0
          ? 'MISSING_HIGH'
          : `INSUFFICIENT_HIGH_HISTORY:required=${resolved.highMinPeriods},available=${availableHighs.length}`;
      } else {
        rollingHigh = Math.max(...availableHighs);
      }
      returnCandidates.push({ index, history, periodReturn, rollingHigh, highError });
    }

    // The cross-sectional rank denominator is the full set with valid trailing
    // return on the pool's latest date, independently of high-field readiness.
    const returnValues = returnCandidates.map((entry) => entry.periodReturn);
    for (const entry of returnCandidates) {
      const { history, periodReturn, rollingHigh, highError, index } = entry;
      const rps = percentileRank(periodReturn, returnValues);
      if (rollingHigh === undefined) {
        computed.set(index, {
          symbol: history.symbol, assetType, status: 'UNKNOWN', periodReturn, rps,
          reason: highError ?? 'MISSING_HIGH',
        });
        continue;
      }
      const latest = history.bars[history.bars.length - 1];
      const strong = rps >= resolved.threshold;
      const breakout = latest.close >= rollingHigh * resolved.breakoutRatio;
      computed.set(index, {
        symbol: history.symbol, assetType, status: strong && breakout ? 'MATCH' : 'NO_MATCH',
        periodReturn, rps, rollingHigh,
      });
    }
  }

  return histories.map((history, index) => {
    const key = `${history.assetType}\u0000${history.symbol}`;
    if (duplicateKeys.has(key)) {
      return { symbol: history.symbol, assetType: history.assetType, status: 'UNKNOWN', reason: 'DUPLICATE_SYMBOL_IN_POOL' };
    }
    const preparedHistory = prepared[index];
    if (preparedHistory.error) {
      return { symbol: history.symbol, assetType: history.assetType, status: 'UNKNOWN', reason: preparedHistory.error };
    }
    return computed.get(index) ?? {
      symbol: history.symbol, assetType: history.assetType, status: 'UNKNOWN', reason: 'UNCOMPUTED_SYMBOL',
    };
  });
}
