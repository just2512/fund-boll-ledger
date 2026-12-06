/** P8 静态快照发布门控 —— 结构校验 / 校验和 / asOf 幂等（§13 P8）。
 *
 * 纯函数：不请求网络、不写文件。发布目标为静态 JSON（用户手动刷新），无常驻服务。
 * 这里只管「能不能覆盖上次结果」的判定与快照结构可核验性；交易日历调度、失败保留上次成功并标
 * stale 属运行时，不在本模块。
 */

import type { EtfScanSnapshot, EtfScanRow } from './types';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** FNV-1a 64 位校验和（决定论、无加密依赖），用于静态快照内容可核验与 same-asOf 去重。 */
export function snapshotChecksum(text: string): string {
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < text.length; i += 1) {
    h ^= BigInt(text.charCodeAt(i));
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}

/** 快照结构校验（§13 P8：schema / asOf / adjustment / 版本 / rows 可核验）。返回错误列表，空为通过。 */
export function validateScanSnapshot(value: unknown): string[] {
  const errors: string[] = [];
  if (!value || typeof value !== 'object') return ['快照必须是对象'];
  const s = value as Partial<EtfScanSnapshot>;
  if (typeof s.schemaVersion !== 'number') errors.push('缺少 schemaVersion');
  if (s.mode !== 'confirmed' && s.mode !== 'preview') errors.push('mode 必须是 confirmed|preview');
  if (typeof s.asOf !== 'string' || !DATE_RE.test(s.asOf)) errors.push('asOf 必须是 YYYY-MM-DD');
  if (s.adjustment !== 'none' && s.adjustment !== 'qfq') errors.push('adjustment 必须是 none|qfq');
  if (typeof s.macdFormulaVersion !== 'string' || !s.macdFormulaVersion) errors.push('缺少 macdFormulaVersion');
  if (typeof s.aggregationVersion !== 'string' || !s.aggregationVersion) errors.push('缺少 aggregationVersion');
  if (!Array.isArray(s.rows)) { errors.push('rows 必须是数组'); return errors; }
  for (let i = 0; i < s.rows.length; i += 1) {
    const r: Partial<EtfScanRow> = s.rows[i] ?? {};
    if (!r.code || !/^\d{6}$/.test(r.code)) errors.push(`rows[${i}].code 无效`);
    if (!r.exchange || (r.exchange !== 'SH' && r.exchange !== 'SZ')) errors.push(`rows[${i}].exchange 无效`);
    if (!r.periods || !r.periods.daily || !Array.isArray(r.periods.daily.historyTail)) {
      errors.push(`rows[${i}] 缺少 daily.historyTail`);
    }
  }
  return errors;
}

/** 发布元数据（存于产物或发布库）。 */
export interface SnapshotMeta {
  asOf: string;
  generatedAt: string;
  checksum: string;
}

export type PublishDecision =
  | { publish: true; reason: 'new' | 'noop' }
  | { publish: false; reason: 'older-asof' | 'same-asof-conflict' };

/** 「同一 asOf 不重复污染」+「不覆盖更旧」门控（§13 P8）。 */
export function decideSnapshotPublish(stored: SnapshotMeta | undefined, incoming: SnapshotMeta): PublishDecision {
  if (!stored) return { publish: true, reason: 'new' };
  if (incoming.asOf < stored.asOf) return { publish: false, reason: 'older-asof' };
  if (incoming.asOf === stored.asOf) {
    return incoming.checksum === stored.checksum
      ? { publish: true, reason: 'noop' }
      : { publish: false, reason: 'same-asof-conflict' };
  }
  return { publish: true, reason: 'new' };
}