/** P5 同指数分组视图 —— 只分组，不排序、不比较、不排名（§11）。
 *
 * 纯函数：不请求网络、不写文件。分组依据只能来自已核验（verification === 'verified'）
 * 且关键字段完整的指数基准元数据；缺失 / 冲突 / 待核验 / 字段不完整 → 归入 unresolved
 * （界面「指数信息待核实」区域）。绝不按名称或代码前缀归组。
 */

import type { EtfBenchmarkMetadata, EtfScanRow } from './types';

export interface IndexGroup {
  indexProvider: string;
  indexCode: string;
  indexMethodologyVersion: string;
  returnType: 'price_return' | 'total_return' | 'net_total_return';
  currency: string;
  fxHedged: boolean;
  rows: EtfScanRow[];
}

export interface IndexGrouping {
  groups: IndexGroup[];
  /** 缺失 / 冲突 / 待核验 / 字段不完整，界面进入「指数信息待核实」。 */
  unresolved: EtfScanRow[];
}

const KEY_FIELDS = ['indexProvider', 'indexCode', 'indexMethodologyVersion', 'returnType', 'currency', 'fxHedged'] as const;

function groupKeyOf(b: EtfBenchmarkMetadata): string | undefined {
  if (b.verification !== 'verified') return undefined;
  if (!b.indexProvider || !b.indexCode) return undefined;
  if (!b.indexMethodologyVersion) return undefined;
  if (b.returnType === undefined || b.returnType === 'unknown') return undefined;
  if (!b.currency) return undefined;
  if (typeof b.fxHedged !== 'boolean') return undefined;
  return JSON.stringify([b.indexProvider, b.indexCode, b.indexMethodologyVersion, b.returnType, b.currency, b.fxHedged]);
}

/** 按已核验指数元数据分组；strategyType / replicationMethod 仅作产品属性展示，不参与分组键。 */
export function groupByIndex(rows: readonly EtfScanRow[]): IndexGrouping {
  const groups = new Map<string, IndexGroup>();
  const unresolved: EtfScanRow[] = [];

  for (const row of rows) {
    const b = row.benchmark;
    const key = b ? groupKeyOf(b) : undefined;
    if (key === undefined || b === undefined) {
      unresolved.push(row);
      continue;
    }
    let group = groups.get(key);
    if (!group) {
      group = {
        indexProvider: b.indexProvider as string,
        indexCode: b.indexCode as string,
        indexMethodologyVersion: b.indexMethodologyVersion as string,
        returnType: b.returnType as Exclude<EtfBenchmarkMetadata['returnType'], 'unknown' | undefined>,
        currency: b.currency as string,
        fxHedged: b.fxHedged as boolean,
        rows: [],
      };
      groups.set(key, group);
    }
    group.rows.push(row);
  }

  return { groups: [...groups.values()], unresolved };
}

/**
 * 分组键是否由同一套权威字段构成。供测试与界面声明使用。
 * 键字段（KEY_FIELDS）序列化后一致即视为同组；策略 / 复制方式不参与。
 */
export function groupKeyFields(b: EtfBenchmarkMetadata): ReadonlyArray<string> {
  return KEY_FIELDS.filter((k) => b[k] !== undefined && b[k] !== '' && b[k] !== 'unknown' && b[k] !== null);
}