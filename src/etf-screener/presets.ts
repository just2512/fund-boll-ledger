/** ETF 扫描器 —— 预设与版本常量（P0 v1.1 §3.3、§3.5）。 */
import { MIN_MACD_BARS } from '../macd';
import type { FilterConfig, PeriodCondition, PeriodKey, Rule } from './types';

export const TOLERANCE_VERSION = 'tolerance-v1';
export const TOLERANCE_VALUE = 1e-4;

export const DEFAULT_MIN_BARS: Readonly<Record<PeriodKey, number>> = {
  monthly: 100,
  weekly: 160,
  daily: 160,
};

export const LOOSE_MONTHLY_MIN_BARS = 60;

export const AGGREGATION_VERSION = 'aggregation-v1';
export const EMA_SEED_POLICY = 'first-close-seed';
export const COMPARISON_POLICY_VERSION = 'comparison-v2';
export const SOURCE_UNIVERSE_VERSION = 'official-sse-szse-etf-v1';
export const SCAN_SNAPSHOT_SCHEMA_VERSION = 1;
export const MIN_BARS_LOWER_BOUND = MIN_MACD_BARS;

export function emptyPeriodCondition(): PeriodCondition {
  return { enabled: false, minBars: 0, combine: 'and', rules: [] };
}

export function emptyFilterConfig(): FilterConfig {
  return {
    schemaVersion: 2,
    monthly: emptyPeriodCondition(),
    weekly: emptyPeriodCondition(),
    daily: emptyPeriodCondition(),
    periodCombine: 'and',
    tolerance: { version: TOLERANCE_VERSION, mode: 'relative-to-close', value: TOLERANCE_VALUE },
    strategies: [],
  };
}

export function defaultFilterConfig(): FilterConfig {
  return {
    schemaVersion: 2,
    monthly: { enabled: true, minBars: DEFAULT_MIN_BARS.monthly, combine: 'and', rules: [] },
    weekly: { enabled: true, minBars: DEFAULT_MIN_BARS.weekly, combine: 'and', rules: [] },
    daily: { enabled: true, minBars: DEFAULT_MIN_BARS.daily, combine: 'and', rules: [] },
    periodCombine: 'and',
    tolerance: { version: TOLERANCE_VERSION, mode: 'relative-to-close', value: TOLERANCE_VALUE },
    strategies: [],
  };
}

/** 月线宽松预设：只降低月线历史门槛，保留当前容差与周期间组合。 */
export function applyLooseMonthlyPreset(config: FilterConfig): FilterConfig {
  const createDefaultRule = (): Rule => ({
    kind: 'compare',
    left: { kind: 'metric', metric: 'dif', lagBars: 0 },
    op: 'gt',
    right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' },
  });
  return {
    ...config,
    monthly: { enabled: true, minBars: LOOSE_MONTHLY_MIN_BARS, combine: 'and', rules: [createDefaultRule()] },
    weekly: { enabled: true, minBars: DEFAULT_MIN_BARS.weekly, combine: 'and', rules: [createDefaultRule()] },
    daily: { enabled: true, minBars: DEFAULT_MIN_BARS.daily, combine: 'and', rules: [createDefaultRule()] },
  };
}
