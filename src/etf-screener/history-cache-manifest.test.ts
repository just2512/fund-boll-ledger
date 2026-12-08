import { describe, expect, it } from 'vitest';
import {
  createHistoryCacheRecord,
  validateHistoryCacheRecord,
  type HistoryCacheIdentity,
} from './history-cache-manifest';

const identity = (overrides: Partial<HistoryCacheIdentity> = {}): HistoryCacheIdentity => ({
  assetType: 'etf',
  code: '510300',
  exchange: 'SH',
  provider: 'eastmoney',
  adjustment: 'none',
  timeframe: '1d',
  schemaVersion: 1,
  parserVersion: 'kline-v1',
  ...overrides,
});

const bars = [
  { date: '2026-12-03', close: 4.21 },
  { date: '2026-12-04', close: 4.23 },
];

function record(overrides: Partial<HistoryCacheIdentity> = {}) {
  return createHistoryCacheRecord({
    identity: identity(overrides),
    fetchedAt: '2026-12-07T00:00:00.000Z',
    bars,
  });
}

describe('P2 历史缓存元数据与来源隔离', () => {
  it('写入包含完整身份维度和 lastBarDate 的缓存键', () => {
    const saved = record();
    expect(saved).toMatchObject({
      assetType: 'etf',
      exchange: 'SH',
      code: '510300',
      provider: 'eastmoney',
      adjustment: 'none',
      timeframe: '1d',
      schemaVersion: 1,
      parserVersion: 'kline-v1',
      barCount: 2,
      firstBarDate: '2026-12-03',
      lastBarDate: '2026-12-04',
    });
    expect(saved.cacheKey).toBe('etf|510300|SH|eastmoney|none|1d|v1|kline-v1|2026-12-04');
  });

  it('身份与版本完全匹配时允许复用', () => {
    const saved = record();
    expect(validateHistoryCacheRecord(saved, identity())).toEqual({ valid: true, record: saved });
  });

  it.each([
    ['assetType', { assetType: 'stock' as const }],
    ['exchange', { exchange: 'SZ' as const }],
    ['code', { code: '159915' }],
    ['provider', { provider: 'other-provider' }],
    ['adjustment', { adjustment: 'qfq' as const }],
    ['timeframe', { timeframe: '1w' as const }],
    ['schemaVersion', { schemaVersion: 2 }],
    ['parserVersion', { parserVersion: 'kline-v2' }],
  ])('维度 %s 不同必须 cache miss', (_field, mismatch) => {
    expect(validateHistoryCacheRecord(record(), identity(mismatch))).toMatchObject({
      valid: false,
      reason: `identity_mismatch:${_field}`,
    });
  });

  it('旧版缺少资产、Provider 和周期元数据的缓存不得复用', () => {
    const legacy = { code: '510300', exchange: 'SH', adjustment: 'none', bars };
    expect(validateHistoryCacheRecord(legacy, identity())).toEqual({
      valid: false,
      reason: 'identity_mismatch:assetType',
    });
  });

  it('barCount 与实际数组长度不一致时拒绝', () => {
    expect(validateHistoryCacheRecord({ ...record(), barCount: 9 }, identity())).toMatchObject({
      valid: false,
      reason: 'bar_count_mismatch',
    });
  });

  it('first / last 日期与 bars 不一致时拒绝', () => {
    expect(validateHistoryCacheRecord({ ...record(), lastBarDate: '2026-12-05' }, identity())).toMatchObject({
      valid: false,
      reason: 'date_bounds_mismatch',
    });
  });

  it('cacheKey 与身份或 lastBarDate 不一致时拒绝', () => {
    expect(validateHistoryCacheRecord({ ...record(), cacheKey: 'wrong-key' }, identity())).toMatchObject({
      valid: false,
      reason: 'cache_key_mismatch',
    });
  });

  it('损坏日期、非正价格、重复 / 乱序日线均拒绝', () => {
    const saved = record();
    expect(validateHistoryCacheRecord({
      ...saved, bars: [{ date: '2026-13-40', close: 1 }], barCount: 1,
      firstBarDate: '2026-13-40', lastBarDate: '2026-13-40',
    }, identity())).toMatchObject({ valid: false, reason: 'bar_invalid:0' });
    expect(() => createHistoryCacheRecord({
      identity: identity(), fetchedAt: '2026-12-07T00:00:00.000Z',
      bars: [{ date: '2026-12-03', close: 0 }],
    })).toThrow(/收盘价无效/);
    expect(() => createHistoryCacheRecord({
      identity: identity(), fetchedAt: '2026-12-07T00:00:00.000Z',
      bars: [{ date: '2026-12-04', close: 1 }, { date: '2026-12-03', close: 2 }],
    })).toThrow(/严格升序/);
  });

  it('空历史不落缓存，fetchedAt 必须是标准 ISO 时间', () => {
    expect(() => createHistoryCacheRecord({
      identity: identity(), fetchedAt: '2026-12-07T00:00:00.000Z', bars: [],
    })).toThrow(/空历史序列/);
    expect(() => createHistoryCacheRecord({
      identity: identity(), fetchedAt: 'not-a-date', bars,
    })).toThrow(/ISO 8601/);
  });

  it('Provider / parserVersion 的分隔符注入拒绝创建缓存记录', () => {
    expect(() => createHistoryCacheRecord({
      identity: identity({ provider: 'eastmoney|stock' }),
      fetchedAt: '2026-12-07T00:00:00.000Z',
      bars,
    })).toThrow(/分隔符/);
    expect(() => createHistoryCacheRecord({
      identity: identity({ parserVersion: 'kline-v1|other' }),
      fetchedAt: '2026-12-07T00:00:00.000Z',
      bars,
    })).toThrow(/分隔符/);
  });

  it('lastBarDate 变化会生成不同缓存键', () => {
    const first = record();
    const later = createHistoryCacheRecord({
      identity: identity(),
      fetchedAt: '2026-12-07T00:00:00.000Z',
      bars: [...bars, { date: '2026-12-07', close: 4.25 }],
    });
    expect(first.cacheKey).not.toBe(later.cacheKey);
  });
  it('stores and validates an incomplete history checkpoint with an older-page cursor', () => {
    const partial = createHistoryCacheRecord({
      identity: cacheIdentity(),
      fetchedAt: '2026-12-07T00:00:00.000Z',
      bars: cacheBars,
      historyComplete: false,
      nextPageEnd: '20261202',
    });
    expect(partial).toMatchObject({ historyComplete: false, nextPageEnd: '20261202' });
    expect(validateHistoryCacheRecord(partial, cacheIdentity())).toMatchObject({
      valid: true, record: { historyComplete: false, nextPageEnd: '20261202' },
    });
    expect(() => createHistoryCacheRecord({
      identity: cacheIdentity(), fetchedAt: '2026-12-07T00:00:00.000Z',
      bars: cacheBars, historyComplete: false, nextPageEnd: '20261204',
    })).toThrow('有效分页游标');
  });
  it('reads legacy valid cache records as completed histories', () => {
    const legacy = makeRecord() as unknown as Record<string, unknown>;
    delete legacy.historyComplete;
    expect(validateHistoryCacheRecord(legacy, cacheIdentity()))
      .toMatchObject({ valid: true, record: { historyComplete: true } });
  });

});
