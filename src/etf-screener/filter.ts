/** ETF 扫描器 —— 条件求值纯函数（P0）。
 *
 * 依据 docs/ETF_SCANNER_EXECUTION_HANDBOOK.md §3.3、§3.5、§3.6。
 * 不做网络请求、不读写文件，保持原始 number 精度，仅负责容差比较与三值判定。
 */
import { MIN_MACD_BARS } from '../macd';
import type {
  CompareOp,
  CompareRule,
  FilterConfig,
  MacdMetric,
  PeriodCondition,
  PeriodKey,
  PeriodMetricSnapshot,
  RuleRight,
  EtfScanRow,
} from './types';

/** 三周期固定顺序（月 → 周 → 日）。 */
export const PERIOD_KEYS: readonly PeriodKey[] = ['monthly', 'weekly', 'daily'] as const;

/** 周期三值结果。disabled 表示该周期未启用，不参与整体判定。 */
export type PeriodVerdict = 'true' | 'false' | 'null' | 'disabled';

/** 整体判定（§3.6）。 */
export type OverallVerdict = 'match' | 'no_match' | 'unjudgeable' | 'invalid_config';

export interface PeriodEvaluation {
  overall: OverallVerdict;
  periods: Record<PeriodKey, PeriodVerdict>;
}

/** 容差 ε = value × |close|。close 缺省 / 非正 / 非有限时返回 undefined，表示无法判定。 */
export function computeEpsilon(toleranceValue: number, close: number | undefined): number | undefined {
  if (close === undefined || !Number.isFinite(close) || close <= 0) return undefined;
  if (!Number.isFinite(toleranceValue) || toleranceValue < 0) return undefined;
  return toleranceValue * Math.abs(close);
}

/** 五比较符（§3.3）。d = a - b，ε 由 computeEpsilon 给出。 */
export function compareValues(a: number, b: number, op: CompareOp, eps: number): boolean {
  const d = a - b;
  switch (op) {
    case 'gt': return d > eps;
    case 'gte': return d >= -eps;
    case 'eq': return Math.abs(d) <= eps;
    case 'lte': return d <= eps;
    case 'lt': return d < -eps;
  }
}

function metricValue(period: PeriodMetricSnapshot, metric: MacdMetric): number | undefined {
  if (metric === 'dif') return period.dif;
  if (metric === 'dea') return period.dea;
  return period.histogram;
}

function rightValue(period: PeriodMetricSnapshot, right: RuleRight): number | undefined {
  if (right.kind === 'zero') return 0;
  return metricValue(period, right.metric);
}

export type RuleVerdict = 'true' | 'false' | 'null';

/** 单条规则三值判定。缺指标值 / 非有限 → null（无法判断）。 */
export function evaluateRule(period: PeriodMetricSnapshot, rule: CompareRule, eps: number): RuleVerdict {
  const left = metricValue(period, rule.left);
  const right = rightValue(period, rule.right);
  if (left === undefined || right === undefined || !Number.isFinite(left) || !Number.isFinite(right)) {
    return 'null';
  }
  return compareValues(left, right, rule.op, eps) ? 'true' : 'false';
}

/**
 * 单周期三值判定（§3.6）：
 * - disabled 周期返回 disabled；
 * - status 非 ready、provisional、barCount < minBars、无有效规则、缺 close → null；
 * - 任一规则明确 false → false（优先于 null）；
 * - 否则有 null → null，全部满足 → true。
 */
export function evaluatePeriod(
  period: PeriodMetricSnapshot,
  condition: PeriodCondition,
  toleranceValue: number,
): PeriodVerdict {
  if (!condition.enabled) return 'disabled';
  if (period.status !== 'ready') return 'null';
  if (period.provisional) return 'null';
  if (period.barCount < condition.minBars) return 'null';
  if (condition.rules.length === 0) return 'null';

  const eps = computeEpsilon(toleranceValue, period.close);
  if (eps === undefined) return 'null';

  let sawNull = false;
  for (const rule of condition.rules) {
    const verdict = evaluateRule(period, rule, eps);
    if (verdict === 'false') return 'false';
    if (verdict === 'null') sawNull = true;
  }
  return sawNull ? 'null' : 'true';
}

/**
 * 整行整体判定（§3.6 真值表）：
 * - 任一启用周期 false → no_match；
 * - 所有启用周期 true → match；
 * - 无 false 且至少一个 null → unjudgeable；
 * - 无启用周期 / 有效规则，或配置非法 → invalid_config。
 */
export function evaluateRow(row: EtfScanRow, config: FilterConfig): PeriodEvaluation {
  const periods = { monthly: 'disabled', weekly: 'disabled', daily: 'disabled' } as Record<PeriodKey, PeriodVerdict>;
  if (validateFilterConfig(config).length > 0) {
    return { overall: 'invalid_config', periods };
  }

  let sawFalse = false;
  let sawNull = false;
  let sawTrue = false;

  for (const key of PERIOD_KEYS) {
    const verdict = evaluatePeriod(row.periods[key], config[key], config.tolerance.value);
    periods[key] = verdict;
    if (verdict === 'false') sawFalse = true;
    else if (verdict === 'null') sawNull = true;
    else if (verdict === 'true') sawTrue = true;
  }

  if (sawFalse) return { overall: 'no_match', periods };
  if (sawTrue && !sawNull) return { overall: 'match', periods };
  if (sawNull) return { overall: 'unjudgeable', periods };
  return { overall: 'invalid_config', periods };
}

/** 配置校验（§3.4 规则 6/7、§3.5）。返回错误列表，空数组表示合法。 */
export function validateFilterConfig(config: FilterConfig): string[] {
  const errors: string[] = [];
  if (config.schemaVersion !== 1) errors.push('schemaVersion 必须为 1');
  if (config.combine !== 'and') errors.push('combine 必须为 and');
  if (config.tolerance.mode !== 'relative-to-close') errors.push('容差模式必须为 relative-to-close');
  if (!Number.isFinite(config.tolerance.value) || config.tolerance.value <= 0) {
    errors.push('容差值必须为正的有限数');
  }

  let anyEnabled = false;
  for (const key of PERIOD_KEYS) {
    const condition = config[key];
    if (!condition.enabled) continue;
    anyEnabled = true;
    if (!Number.isInteger(condition.minBars) || condition.minBars < MIN_MACD_BARS) {
      errors.push(`${key} 的 minBars 不得低于公式最低 ${MIN_MACD_BARS} 根`);
    }
    if (condition.rules.length === 0) {
      errors.push(`${key} 已启用但没有有效规则`);
    }
  }
  if (!anyEnabled) errors.push('至少启用一个周期，禁止默认匹配全部 ETF');

  return errors;
}

/** 扫描摘要（§9 摘要与逐行一致）。invalid_config 时不执行任何求值。 */
export interface ScanSummary {
  total: number;
  match: number;
  no_match: number;
  unjudgeable: number;
  invalid_config: boolean;
}

export function summarizeRows(rows: readonly EtfScanRow[], config: FilterConfig): ScanSummary {
  const summary: ScanSummary = { total: rows.length, match: 0, no_match: 0, unjudgeable: 0, invalid_config: false };
  if (validateFilterConfig(config).length > 0) {
    summary.invalid_config = true;
    return summary;
  }
  for (const row of rows) {
    const overall = evaluateRow(row, config).overall;
    if (overall === 'match') summary.match += 1;
    else if (overall === 'no_match') summary.no_match += 1;
    else if (overall === 'unjudgeable') summary.unjudgeable += 1;
  }
  return summary;
}

const METRIC_LABEL: Record<MacdMetric, string> = { dif: 'DIF', dea: 'DEA', histogram: 'MACD柱体' };
const OP_LABEL: Record<CompareOp, string> = { gt: '>', gte: '≥', eq: '=', lte: '≤', lt: '<' };

/** 单条规则的人类可读摘要（§9 有效规则摘要），只做展示不做求值。 */
export function formatRule(rule: CompareRule): string {
  const right = rule.right.kind === 'zero' ? '0（零轴）' : METRIC_LABEL[rule.right.metric];
  return `${METRIC_LABEL[rule.left]} ${OP_LABEL[rule.op]} ${right}`;
}