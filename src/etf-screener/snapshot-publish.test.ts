import { describe, it, expect } from 'vitest';
import { decideSnapshotPublish, snapshotChecksum, validateScanSnapshot } from './snapshot-publish';
import type { EtfScanSnapshot } from './types';

const period = { status: 'ready' as const, barCount: 2000, provisional: false, historyTail: [] };
const row: EtfScanSnapshot['rows'][number] = {
  code: '510300', name: '沪深300ETF', exchange: 'SH', assetClass: 'stock', marketScope: 'domestic',
  instrumentStatus: 'active', fetchedAt: '2026-12-06T00:00:00Z', issues: [],
  periods: {
    monthly: { ...period, period: 'monthly' },
    weekly: { ...period, period: 'weekly' },
    daily: { ...period, period: 'daily' },
  },
};

function snap(overrides: Partial<EtfScanSnapshot> = {}): EtfScanSnapshot {
  return {
    schemaVersion: 1, mode: 'confirmed', asOf: '2026-12-05', generatedAt: '2026-12-06T00:00:00Z',
    adjustment: 'none', macdFormulaVersion: 'technical-formula-v1', emaSeedPolicy: 'first-close-seed',
    aggregationVersion: 'aggregation-v1', comparisonPolicyVersion: 'comparison-v2', sourceUniverseVersion: 'universe-v1',
    rows: [row],
    ...overrides,
  };
}

describe('P8 静态快照发布门控（§13）', () => {
  it('snapshotChecksum：决定论且随内容变化', () => {
    expect(snapshotChecksum('abc')).toBe(snapshotChecksum('abc'));
    expect(snapshotChecksum('abc')).not.toBe(snapshotChecksum('abd'));
    expect(snapshotChecksum('')).toMatch(/^[0-9a-f]{16}$/);
  });

  it('validateScanSnapshot：合法快照错误列表为空', () => {
    expect(validateScanSnapshot(snap())).toEqual([]);
  });

  it('validateScanSnapshot：缺 schema/asOf/adjustment/版本/行结构 均报错', () => {
    expect(validateScanSnapshot(null)).toContain('快照必须是对象');
    const e = validateScanSnapshot({ ...snap(), schemaVersion: undefined, asOf: '2026/12/05', adjustment: 'bad', macdFormulaVersion: '', rows: [{}] });
    expect(e).toContain('缺少 schemaVersion');
    expect(e).toContain('asOf 必须是 YYYY-MM-DD');
    expect(e).toContain('adjustment 必须是 none|qfq');
    expect(e).toContain('缺少 macdFormulaVersion');
    expect(e.some((m) => m.includes('rows[0].code'))).toBe(true);
  });

  it('decideSnapshotPublish：无历史→new；更新 asOf→new；同 asOf 同校验和→noop', () => {
    expect(decideSnapshotPublish(undefined, { asOf: '2026-12-05', generatedAt: 'x', checksum: 'a' })).toEqual({ publish: true, reason: 'new' });
    expect(decideSnapshotPublish({ asOf: '2026-12-05', generatedAt: 'x', checksum: 'a' }, { asOf: '2026-12-06', generatedAt: 'y', checksum: 'b' })).toEqual({ publish: true, reason: 'new' });
    expect(decideSnapshotPublish({ asOf: '2026-12-06', generatedAt: 'x', checksum: 'a' }, { asOf: '2026-12-06', generatedAt: 'y', checksum: 'a' })).toEqual({ publish: true, reason: 'noop' });
  });

  it('decideSnapshotPublish：同 asOf 不同校验和→conflict；更旧 asOf→拒', () => {
    expect(decideSnapshotPublish({ asOf: '2026-12-06', generatedAt: 'x', checksum: 'a' }, { asOf: '2026-12-06', generatedAt: 'y', checksum: 'b' })).toEqual({ publish: false, reason: 'same-asof-conflict' });
    expect(decideSnapshotPublish({ asOf: '2026-12-06', generatedAt: 'x', checksum: 'a' }, { asOf: '2026-12-05', generatedAt: 'y', checksum: 'b' })).toEqual({ publish: false, reason: 'older-asof' });
  });
});