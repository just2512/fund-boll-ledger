/** ETF 扫描器 —— 条件求值纯函数（P0 v1.1）。
 *
 * 依据 docs/ETF_SCANNER_EXECUTION_HANDBOOK.md v1.1 §3.2、§3.3、§3.4、§3.6。
 * 固定规则：
 * - histogram 进入比较器前归一化为 H/2 = DIF-DEA；dif/dea 保持原值；
 * - abs 变换在归一化之后执行；
 * - 所有比较值处于价格差值尺度，容差只定义一次。
 */
import { MIN_MACD_BARS } from '../macd';
import { APPROVED_STRATEGY_IDS } from './types';
import type {
  CompareOp,
  FilterConfig,
  LagBars,
  MacdMetric,
  MacdHistorySnapshotPoint,
  MetricTransform,
  Operand,
  PeriodCondition,
  PeriodKey,
  PeriodMetricSnapshot,
  Rule,
  EtfScanRow,
} from './types';

export const PERIOD_KEYS: readonly PeriodKey[] = ['monthly', 'weekly', 'daily'] as const;

export type PeriodVerdict = 'true' | 'false' | 'null' | 'disabled';
export type OverallVerdict = 'match' | 'no_match' | 'unjudgeable' | 'invalid_config';
export type RuleVerdict = 'true' | 'false' | 'null';

export interface PeriodEvaluation {
  overall: OverallVerdict;
  periods: Record<PeriodKey, PeriodVerdict>;
}

/** 容差 ε = value × |close|；close 缺省/非正/非有限返回 undefined。 */
export function computeEpsilon(toleranceValue: number, close: number | undefined): number | undefined {
  if (close === undefined || !Number.isFinite(close) || close <= 0) return undefined;
  if (!Number.isFinite(toleranceValue) || toleranceValue < 0) return undefined;
  return toleranceValue * Math.abs(close);
}

/** 五比较符。d = a - b。 */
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

function applyTransform(value: number, transform: MetricTransform | undefined): number {
  return transform === 'abs' ? Math.abs(value) : value;
}

/** 按历史尾部展开的规范化指标序列（与 historyTail 对齐）。 */
function metricSeries(tail: readonly MacdHistorySnapshotPoint[], metric: MacdMetric): (number | undefined)[] {
  return tail.map((point) => {
    if (metric === 'dif') return point.dif;
    if (metric === 'dea') return point.dea;
    return point.histogram / 2;
  });
}

/** 解析操作数到单个数；lagBars 越界或值缺失返回 undefined。 */
function resolveOperand(tail: readonly MacdHistorySnapshotPoint[], operand: Operand): number | undefined {
  if (operand.kind === 'constant') return operand.value;
  const series = metricSeries(tail, operand.metric);
  const index = series.length - 1 - operand.lagBars;
  if (index < 0 || index >= series.length) return undefined;
  const value = series[index];
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return applyTransform(value, operand.transform);
}

export function evaluateCompareRule(tail: readonly MacdHistorySnapshotPoint[], rule: Extract<Rule, { kind: 'compare' }>, eps: number): RuleVerdict {
  const left = resolveOperand(tail, rule.left);
  const right = resolveOperand(tail, rule.right);
  if (left === undefined || right === undefined) return 'null';
  return compareValues(left, right, rule.op, eps) ? 'true' : 'false';
}

export function evaluateCrossRule(tail: readonly MacdHistorySnapshotPoint[], rule: Extract<Rule, { kind: 'cross' }>, eps: number): RuleVerdict {
  const series = metricSeries(tail, rule.metric);
  const n = rule.withinBars;
  if (series.length < n + 1) return 'null';
  let sawUndefined = false;
  for (let i = series.length - n; i < series.length; i += 1) {
    const prev = series[i - 1];
    const curr = series[i];
    if (prev === undefined || curr === undefined || !Number.isFinite(prev) || !Number.isFinite(curr)) {
      sawUndefined = true;
      continue;
    }
    const crossedUp = rule.direction === 'up' && prev < -eps && curr > eps;
    const crossedDown = rule.direction === 'down' && prev > eps && curr < -eps;
    if (crossedUp || crossedDown) return 'true';
  }
  return sawUndefined ? 'null' : 'false';
}

export function evaluateRule(tail: readonly MacdHistorySnapshotPoint[], rule: Rule, eps: number): RuleVerdict {
  return rule.kind === 'compare' ? evaluateCompareRule(tail, rule, eps) : evaluateCrossRule(tail, rule, eps);
}

/** 周期内 AND/OR 三值组合（§3.4 规则 4/5）。 */
function combineRules(verdicts: RuleVerdict[], combine: 'and' | 'or'): PeriodVerdict {
  if (combine === 'and') {
    if (verdicts.some((v) => v === 'false')) return 'false';
    if (verdicts.some((v) => v === 'null')) return 'null';
    return 'true';
  }
  if (verdicts.some((v) => v === 'true')) return 'true';
  if (verdicts.some((v) => v === 'null')) return 'null';
  return 'false';
}

export function evaluatePeriod(period: PeriodMetricSnapshot, condition: PeriodCondition, toleranceValue: number): PeriodVerdict {
  if (!condition.enabled) return 'disabled';
  if (period.status !== 'ready') return 'null';
  if (period.barCount < condition.minBars) return 'null';
  if (condition.rules.length === 0) return 'null';
  const eps = computeEpsilon(toleranceValue, period.close);
  if (eps === undefined) return 'null';
  const tail = period.historyTail;
  const verdicts = condition.rules.map((rule) => evaluateRule(tail, rule, eps));
  return combineRules(verdicts, condition.combine);
}

function combinePeriods(verdicts: PeriodVerdict[], periodCombine: 'and' | 'or'): OverallVerdict {
  const enabled = verdicts.filter((v) => v !== 'disabled');
  if (enabled.length === 0) return 'invalid_config';
  if (periodCombine === 'and') {
    if (enabled.some((v) => v === 'false')) return 'no_match';
    if (enabled.every((v) => v === 'true')) return 'match';
    return 'unjudgeable';
  }
  if (enabled.some((v) => v === 'true')) return 'match';
  if (enabled.every((v) => v === 'false')) return 'no_match';
  return 'unjudgeable';
}

export function evaluateRow(row: EtfScanRow, config: FilterConfig): PeriodEvaluation {
  const periods = { monthly: 'disabled', weekly: 'disabled', daily: 'disabled' } as Record<PeriodKey, PeriodVerdict>;
  if (validateFilterConfig(config).length > 0) {
    return { overall: 'invalid_config', periods };
  }
  for (const key of PERIOD_KEYS) {
    periods[key] = evaluatePeriod(row.periods[key], config[key], config.tolerance.value);
  }
  return { overall: combinePeriods([periods.monthly, periods.weekly, periods.daily], config.periodCombine), periods };
}


function isConfigRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateOperandShape(value: unknown): string | undefined {
  const operand = isConfigRecord(value) ? value : undefined;
  if (!operand) return '操作数必须为对象';
  if (operand.kind === 'constant') {
    if (typeof operand.value !== 'number' || !Number.isFinite(operand.value)) return '常量必须为有限数';
    if (operand.unit !== 'canonical-price-difference') return '常量单位无效';
    return undefined;
  }
  if (operand.kind === 'metric') {
    if (!['dif', 'dea', 'histogram'].includes(String(operand.metric))) return '指标无效';
    if (typeof operand.lagBars !== 'number' || !Number.isInteger(operand.lagBars) || operand.lagBars < 0 || operand.lagBars > 5) {
      return 'lagBars 必须为 0 到 5 的整数';
    }
    if (operand.transform !== undefined && operand.transform !== 'identity' && operand.transform !== 'abs') {
      return 'transform 必须为 identity 或 abs';
    }
    return undefined;
  }
  return 'kind 必须为 metric 或 constant';
}

function validateRuleShape(value: unknown): string | undefined {
  const rule = isConfigRecord(value) ? value : undefined;
  if (!rule) return '规则必须为对象';
  if (rule.kind === 'compare') {
    if (!['gt', 'gte', 'eq', 'lte', 'lt'].includes(String(rule.op))) return '比较符无效';
    const leftError = validateOperandShape(rule.left);
    if (leftError) return `左操作数：${leftError}`;
    const rightError = validateOperandShape(rule.right);
    if (rightError) return `右操作数：${rightError}`;
    return undefined;
  }
  if (rule.kind === 'cross') {
    if (rule.metric !== 'dif' && rule.metric !== 'histogram') return 'cross 指标必须为 dif 或 histogram';
    if (rule.direction !== 'up' && rule.direction !== 'down') return 'cross direction 必须为 up 或 down';
    if (typeof rule.withinBars !== 'number' || !Number.isInteger(rule.withinBars) || rule.withinBars < 1 || rule.withinBars > 5) {
      return 'cross withinBars 必须为 1 到 5 的整数';
    }
    return undefined;
  }
  return 'kind 必须为 compare 或 cross';
}


export function validateFilterConfig(config: FilterConfig): string[] {
  const errors: string[] = [];
  const root = isConfigRecord(config) ? config : undefined;
  if (!root) return ['配置必须为对象'];

  if (root.schemaVersion !== 2) errors.push('schemaVersion 必须为 2');
  if (root.periodCombine !== 'and' && root.periodCombine !== 'or') errors.push('periodCombine 必须为 and 或 or');

  const tolerance = isConfigRecord(root.tolerance) ? root.tolerance : undefined;
  if (!tolerance) {
    errors.push('tolerance 必须为对象');
  } else {
    if (tolerance.mode !== 'relative-to-close') errors.push('容差模式必须为 relative-to-close');
    if (typeof tolerance.version !== 'string' || tolerance.version.trim().length === 0) errors.push('容差版本必须为非空字符串');
    if (typeof tolerance.value !== 'number' || !Number.isFinite(tolerance.value) || tolerance.value < 0) {
      errors.push('容差值必须为非负的有限数');
    }
  }

  let strategyCount = 0;
  if (root.strategies !== undefined) {
    if (!Array.isArray(root.strategies)) {
      errors.push('strategies 必须为数组');
    } else {
      const seenStrategies = new Set<string>();
      for (const value of root.strategies) {
        if (typeof value !== 'string' || !(APPROVED_STRATEGY_IDS as readonly string[]).includes(value)) {
          errors.push(`未知策略：${String(value)}`);
          continue;
        }
        if (seenStrategies.has(value)) {
          errors.push(`策略重复：${value}`);
          continue;
        }
        seenStrategies.add(value);
        strategyCount += 1;
      }
    }
  }

  let anyEnabled = false;
  for (const key of PERIOD_KEYS) {
    const condition = isConfigRecord(root[key]) ? root[key] : undefined;
    if (!condition) {
      errors.push(`${key} 必须为对象`);
      continue;
    }

    if (typeof condition.enabled !== 'boolean') errors.push(`${key}.enabled 必须为布尔值`);
    const enabled = condition.enabled === true;
    if (enabled) anyEnabled = true;

    if (condition.combine !== 'and' && condition.combine !== 'or') {
      errors.push(`${key} 的 combine 必须为 and 或 or`);
    }
    if (enabled && (typeof condition.minBars !== 'number' || !Number.isInteger(condition.minBars) || condition.minBars < MIN_MACD_BARS)) {
      errors.push(`${key} 的 minBars 不得低于公式最低 ${MIN_MACD_BARS} 根`);
    }

    if (!Array.isArray(condition.rules)) {
      errors.push(`${key}.rules 必须为数组`);
      continue;
    }
    if (enabled && condition.rules.length === 0) errors.push(`${key} 已启用但没有有效规则`);
    condition.rules.forEach((rule, index) => {
      const reason = validateRuleShape(rule);
      if (reason) errors.push(`${key} 第 ${index + 1} 条规则无效：${reason}`);
    });
  }

  if (!anyEnabled && strategyCount === 0) errors.push('至少启用一个周期或策略，禁止默认匹配全部 ETF');
  return errors;
}

export interface ScanSummary {
  total: number;
  match: number;
  no_match: number;
  unjudgeable: number;
  invalid_config: boolean;
}

export function summarizeRows(rows: readonly EtfScanRow[], config: FilterConfig): ScanSummary {
  const summary: ScanSummary = { total: rows.length, match: 0, no_match: 0, unjudgeable: 0, invalid_config: false };
  if (validateFilterConfig(config).length > 0) { summary.invalid_config = true; return summary; }
  for (const row of rows) {
    const overall = evaluateRow(row, config).overall;
    if (overall === 'match') summary.match += 1;
    else if (overall === 'no_match') summary.no_match += 1;
    else if (overall === 'unjudgeable') summary.unjudgeable += 1;
  }
  return summary;
}

/** 连续 N 次变化展开为 N 个原子比较（§3.4 规则：N 需要 N+1 根）。 */
export function expandConsecutiveChange(opts: {
  metric: MacdMetric;
  direction: 'up' | 'down' | 'away' | 'toward';
  count: number;
}): Rule[] {
  const { metric, direction, count } = opts;
  const rules: Rule[] = [];
  for (let i = 0; i < count; i += 1) {
    const transform = direction === 'away' || direction === 'toward' ? ('abs' as MetricTransform) : undefined;
    const left: Operand = { kind: 'metric', metric, lagBars: i as LagBars, ...(transform ? { transform } : {}) };
    const right: Operand = { kind: 'metric', metric, lagBars: (i + 1) as LagBars, ...(transform ? { transform } : {}) };
    const op: CompareOp = direction === 'up' || direction === 'away' ? 'gt' : 'lt';
    rules.push({ kind: 'compare', left, op, right });
  }
  return rules;
}

const METRIC_LABEL: Record<MacdMetric, string> = { dif: 'DIF', dea: 'DEA', histogram: '柱体' };
const OP_LABEL: Record<CompareOp, string> = { gt: '>', gte: '≥', eq: '=', lte: '≤', lt: '<' };

function operandLabel(operand: Operand): string {
  if (operand.kind === 'constant') return String(operand.value);
  const lag = operand.lagBars === 0 ? '' : `[${operand.lagBars}根前]`;
  const abs = operand.transform === 'abs' ? '|' : '';
  return `${abs}${METRIC_LABEL[operand.metric]}${lag}${abs}`;
}

export function formatRule(rule: Rule): string {
  if (rule.kind === 'cross') {
    const metricName = rule.metric === 'dif' ? 'DIF' : '柱体';
    return `${metricName}${rule.direction === 'up' ? '上穿' : '下穿'}零轴（${rule.withinBars}根内）`;
  }
  return `${operandLabel(rule.left)} ${OP_LABEL[rule.op]} ${operandLabel(rule.right)}`;
}