/** ETF 扫描器 —— FilterConfig v1 → v2 确定性迁移（P0 v1.1 §3.4）。
 *
 * 迁移不得暗中调整用户阈值，不得静默覆盖损坏配置。重复迁移幂等：
 * v2 输入原样返回，v1 输入确定性映射，其它版本报错。
 */
import type { CompareOp, FilterConfig, MacdMetric, Operand, PeriodCondition, Rule } from './types';

export type MigrationResult = { ok: true; config: FilterConfig } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isV1Metric(value: unknown): value is MacdMetric {
  return value === 'dif' || value === 'dea' || value === 'histogram';
}

function isCompareOp(value: unknown): value is CompareOp {
  return value === 'gt' || value === 'gte' || value === 'eq' || value === 'lte' || value === 'lt';
}

function migrateV1Rule(raw: unknown): Rule | null {
  if (!isRecord(raw) || !isV1Metric(raw.left) || !isCompareOp(raw.op) || !isRecord(raw.right)) return null;
  const left: Operand = { kind: 'metric', metric: raw.left, lagBars: 0 };
  let right: Operand;
  if (raw.right.kind === 'zero') {
    right = { kind: 'constant', value: 0, unit: 'canonical-price-difference' };
  } else if (raw.right.kind === 'metric' && isV1Metric(raw.right.metric)) {
    right = { kind: 'metric', metric: raw.right.metric, lagBars: 0 };
  } else {
    return null;
  }
  return { kind: 'compare', left, op: raw.op, right };
}

function migrateV1Period(raw: unknown): PeriodCondition | null {
  if (!isRecord(raw) || typeof raw.enabled !== 'boolean') return null;
  if (!Number.isInteger(raw.minBars) || (raw.minBars as number) < 0) return null;
  if (!Array.isArray(raw.rules)) return null;
  const rules: Rule[] = [];
  for (const rule of raw.rules) {
    const migrated = migrateV1Rule(rule);
    if (!migrated) return null;
    rules.push(migrated);
  }
  return { enabled: raw.enabled, minBars: raw.minBars as number, combine: 'and', rules };
}

function migrateV1toV2(input: Record<string, unknown>): MigrationResult {
  if (input.combine !== 'and') return { ok: false, error: '旧 combine 字段损坏' };
  const tolerance = isRecord(input.tolerance) ? input.tolerance : undefined;
  if (
    !tolerance ||
    tolerance.mode !== 'relative-to-close' ||
    typeof tolerance.version !== 'string' ||
    tolerance.version.trim().length === 0 ||
    typeof tolerance.value !== 'number' ||
    !Number.isFinite(tolerance.value) ||
    tolerance.value < 0
  ) {
    return { ok: false, error: '旧 tolerance 字段损坏' };
  }
  const monthly = migrateV1Period(input.monthly);
  const weekly = migrateV1Period(input.weekly);
  const daily = migrateV1Period(input.daily);
  if (!monthly || !weekly || !daily) return { ok: false, error: '周期字段损坏或规则无法完整映射，需人工处理' };
  return {
    ok: true,
    config: {
      schemaVersion: 2,
      monthly,
      weekly,
      daily,
      periodCombine: 'and',
      tolerance: { version: tolerance.version, mode: 'relative-to-close', value: tolerance.value },
    },
  };
}

/** Compatibility read: legacy strategy selections are ignored, never surfaced as production strategies. */
export function stripLegacyStrategies(input: Record<string, unknown>): FilterConfig {
  const normalized = { ...input };
  delete normalized.strategies;
  return normalized as unknown as FilterConfig;
}

/** 幂等迁移：v2 原样返回（仅剥离已下线策略兼容字段），v1 确定性映射，其它版本/损坏拒绝。 */
export function migrateFilterConfig(input: unknown): MigrationResult {
  if (!isRecord(input)) return { ok: false, error: '配置不是对象' };
  if (input.schemaVersion === 2) {
    return { ok: true, config: stripLegacyStrategies(input) };
  }
  if (input.schemaVersion === 1) {
    return migrateV1toV2(input);
  }
  return { ok: false, error: `不支持的 schemaVersion：${String(input.schemaVersion)}` };
}