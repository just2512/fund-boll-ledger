import { describe, it, expect } from 'vitest';
import type { EtfBenchmarkMetadata, EtfScanRow } from './types';
import { groupByIndex, type IndexGrouping } from './group-by-index';

function bench(o: Partial<EtfBenchmarkMetadata> = {}): EtfBenchmarkMetadata {
  return {
    verification: 'verified',
    indexProvider: 'CSI',
    indexCode: '000300',
    indexName: '沪深300',
    indexMethodologyVersion: '2020-06',
    returnType: 'price_return',
    currency: 'CNY',
    fxHedged: false,
    strategyType: 'passive',
    replicationMethod: 'full',
    ...o,
  };
}

function row(label: string, b?: EtfBenchmarkMetadata): EtfScanRow {
  const name = label;
  return {
    code: `51${label}`, name, exchange: 'SH', assetClass: 'stock', marketScope: 'domestic',
    instrumentStatus: 'active', benchmark: b, periods: {} as EtfScanRow['periods'],
    fetchedAt: '2026-12-06T00:00:00Z', issues: [],
  };
}

describe('P5 同指数分组（§11）', () => {
  it('同一指数不同名称仍按权威字段归入同组', () => {
    const a = row('000001', bench());
    const b = row('000002', bench());
    const result = groupByIndex([a, b]);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].rows).toHaveLength(2);
    expect(result.unresolved).toHaveLength(0);
  });

  it('indexCode / returnType / currency / fxHedged / 方法版本任一不同 → 不得误并组', () => {
    const base = row('a', bench());
    const groups = groupByIndex([
      base,
      row('b', bench({ indexCode: '000905' })),
      row('c', bench({ returnType: 'total_return' })),
      row('d', bench({ currency: 'USD' })),
      row('e', bench({ fxHedged: true })),
      row('f', bench({ indexMethodologyVersion: '2024-01' })),
    ]);
    expect(groups.groups).toHaveLength(6);
    expect(groups.unresolved).toHaveLength(0);
  });

  it('strategyType / replicationMethod 不同不拆组（仅作产品属性展示）', () => {
    const a = row('a', bench({ strategyType: 'passive' }));
    const b = row('b', bench({ strategyType: 'enhanced', replicationMethod: 'sampling' }));
    const result = groupByIndex([a, b]);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].rows).toHaveLength(2);
  });

  it('缺失 / 冲突 / 待核验 / 字段不完整 → unresolved（指数信息待核实）', () => {
    const missing = row('x', undefined);
    const conflict = row('y', bench({ verification: 'conflict' }));
    const pending = row('z', bench({ verification: 'pending' }));
    const noCode = row('w', bench({ indexCode: undefined }));
    const unknownReturn = row('v', bench({ returnType: 'unknown' }));
    const result = groupByIndex([missing, conflict, pending, noCode, unknownReturn]);
    expect(result.groups).toHaveLength(0);
    expect(result.unresolved).toHaveLength(5);
  });

  it('同组保留全部行的唯一键，不按名称或代码前缀归组', () => {
    // 名称 / 代码前缀完全相同但指数代码不同，不能只凭前缀合并
    const a = row('510300', bench({ indexCode: '000300' }));
    const b = row('510301', bench({ indexCode: '000905' }));
    const result: IndexGrouping = groupByIndex([a, b]);
    expect(result.groups).toHaveLength(2);
  });
});