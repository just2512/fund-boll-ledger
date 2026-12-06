/** ETF 扫描器 —— 预设与版本常量（P0）。
 *
 * 依据 docs/ETF_SCANNER_EXECUTION_HANDBOOK.md §3.3、§3.5。
 */

import { MIN_MACD_BARS } from '../macd';
import type { FilterConfig, PeriodCondition, PeriodKey } from './types';

/** 版本化容差初始候选值（§3.3）。1e-4 为候选，P0 结束前以敏感性验证修订。 */
export const TOLERANCE_VERSION = 'tolerance-v1';
export const TOLERANCE_VALUE = 1e-4;

/** 初始历史门槛（§3.5 默认预设）。 */
export const DEFAULT_MIN_BARS: Readonly<Record<PeriodKey, number>> = {
  monthly: 100,
  weekly: 160,
  daily: 160,
};

/** 月线宽松预设（§3.5）。 */
export const LOOSE_MONTHLY_MIN_BARS = 60;

/** 聚合版本、EMA 种子策略、比较策略版本 —— 用于快照头部的可追溯字段（§7）。 */
export const AGGREGATION_VERSION = 'aggregation-v1';
export const EMA_SEED_POLICY = 'first-close-seed';
export const COMPARISON_POLICY_VERSION = 'comparison-v1';
export const SOURCE_UNIVERSE_VERSION = 'universe-v1';

/** 快照 schema 版本（§7）。 */
export const SCAN_SNAPSHOT_SCHEMA_VERSION = 1;

/** 三周期最小门槛下限校验值（从 macd.ts 导出，勿在别处重写）。 */
export const MIN_BARS_LOWER_BOUND = MIN_MACD_BARS;

export function emptyPeriodCondition(): PeriodCondition {
  return { enabled: false, minBars: 0, rules: [] };
}

/** 空白配置：全部周期禁用，禁止筛选（§3.4 规则 7）。 */
export function emptyFilterConfig(): FilterConfig {
  return {
    schemaVersion: 1,
    monthly: emptyPeriodCondition(),
    weekly: emptyPeriodCondition(),
    daily: emptyPeriodCondition(),
    combine: 'and',
    tolerance: { version: TOLERANCE_VERSION, mode: 'relative-to-close', value: TOLERANCE_VALUE },
  };
}

/** 默认门槛配置模板：三周期启用、无规则（UI 需补规则后方可筛选）。 */
export function defaultFilterConfig(): FilterConfig {
  return {
    schemaVersion: 1,
    monthly: { enabled: true, minBars: DEFAULT_MIN_BARS.monthly, rules: [] },
    weekly: { enabled: true, minBars: DEFAULT_MIN_BARS.weekly, rules: [] },
    daily: { enabled: true, minBars: DEFAULT_MIN_BARS.daily, rules: [] },
    combine: 'and',
    tolerance: { version: TOLERANCE_VERSION, mode: 'relative-to-close', value: TOLERANCE_VALUE },
  };
}