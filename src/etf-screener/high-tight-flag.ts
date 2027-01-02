/**
 * Sequoia-X HighTightFlag pure calculation, verified against
 * Sequoia-X commit 1bc54e5617b25f3c2c27ffb67750f45e4292bc32:
 * sequoia_x/strategy/high_tight_flag.py.
 *
 * This helper implements only the five source conditions. Production
 * registration lives in sequoia-strategies.ts / etf-production-strategies.ts
 * (ETF-only: `supportedAssets: ['etf']`).
 *
 * ETF applicability evidence: the conditions consume only date/high/low/volume
 * from the same-source, unadjusted (adjustment 'none') daily series used by the
 * ETF scanner. Eastmoney kline rows carry f54 high / f55 low / f56 volume in
 * the same row as f53 close (fqt=0); Tencent `newfqkline/get?...bfq` rows carry
 * open/close/high/low/volume in the same row and reject qfq/hfq payloads. All
 * conditions are ratios of high/low and volume-to-mean within one same-source
 * series, so they are unit-invariant (no cross-source or cross-unit mixing) and
 * use no stock-only input (price limits, announcements, corporate actions).
 */
export interface HighTightFlagBar {
  date: string;
  /** Required: daily high in source price units. */
  high?: number;
  /** Required: daily low in source price units. */
  low?: number;
  /** Required: daily volume in source units; never mixed with amount. */
  volume?: number;
}

export interface HighTightFlagInput {
  bars: readonly HighTightFlagBar[];
  /** Optional inclusive cutoff; valid-dated bars after this date are ignored. */
  asOfDate?: string;
}

export type HighTightFlagStatus = 'MATCH' | 'NO_MATCH' | 'UNKNOWN';

export interface HighTightFlagResult {
  status: HighTightFlagStatus;
  reason?: string;
}

const MIN_BARS = 40;
const MOMENTUM_WINDOW = 40;
const CONSOLIDATION_WINDOW = 10;
const VOLUME_WINDOW = 20;

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function unknown(reason: string): HighTightFlagResult {
  return { status: 'UNKNOWN', reason };
}

export function evaluateHighTightFlag(input: HighTightFlagInput): HighTightFlagResult {
  const { bars, asOfDate } = input;
  if (asOfDate !== undefined && !isCalendarDate(asOfDate)) {
    return unknown('INVALID_AS_OF_DATE');
  }

  for (const bar of bars) {
    if (!isCalendarDate(bar.date)) {
      return unknown(`INVALID_HISTORY:${String(bar.date)}`);
    }
  }

  const selected = asOfDate === undefined
    ? bars
    : bars.filter((bar) => bar.date <= asOfDate);

  // Validate all selected history as a data-quality gate; source data problems
  // are UNKNOWN, never silently skipped or converted into NO_MATCH.
  let previous: string | undefined;
  for (const bar of selected) {
    if (previous !== undefined && bar.date <= previous) {
      return unknown(`INVALID_HISTORY:duplicate_or_unordered:${bar.date}`);
    }
    previous = bar.date;
    if (bar.high === undefined || bar.low === undefined || bar.volume === undefined) {
      return unknown(`MISSING_FIELDS:${bar.date}`);
    }
    if (!Number.isFinite(bar.high) || bar.high <= 0
      || !Number.isFinite(bar.low) || bar.low <= 0) {
      return unknown(`INVALID_HISTORY:${bar.date}`);
    }
    if (bar.high < bar.low) {
      return unknown(`INVALID_HISTORY:${bar.date}:high_below_low`);
    }
    if (!Number.isFinite(bar.volume) || bar.volume < 0) {
      return unknown(`INVALID_HISTORY:${bar.date}:volume`);
    }
  }

  if (selected.length < MIN_BARS) {
    return unknown(`INSUFFICIENT_HISTORY:required=${MIN_BARS},available=${selected.length}`);
  }

  // Sequoia-X: df.tail(40) / df.tail(10); df["volume"].iloc[-21:-1].mean().
  const tail40 = selected.slice(-MOMENTUM_WINDOW);
  const tail10 = selected.slice(-CONSOLIDATION_WINDOW);
  const priorVolumes = selected.slice(-(VOLUME_WINDOW + 1), -1);
  const latest = selected[selected.length - 1];

  const high40 = Math.max(...tail40.map((bar) => bar.high as number));
  const low40 = Math.min(...tail40.map((bar) => bar.low as number));
  const high10 = Math.max(...tail10.map((bar) => bar.high as number));
  const low10 = Math.min(...tail10.map((bar) => bar.low as number));
  const volMa20 = priorVolumes.reduce((sum, bar) => sum + (bar.volume as number), 0)
    / priorVolumes.length;

  // Exact source comparisons: > 1.6, < 1.15, >= 0.8, < 0.6.
  const momentum = high40 / low40 > 1.6;
  const consolidation = high10 / low10 < 1.15;
  const highLevel = low10 >= high40 * 0.8;
  const shrink = (latest.volume as number) < volMa20 * 0.6;

  return { status: momentum && consolidation && highLevel && shrink ? 'MATCH' : 'NO_MATCH' };
}
