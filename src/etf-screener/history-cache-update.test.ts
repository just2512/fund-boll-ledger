import { describe, expect, it } from 'vitest';
import { createHistoryCacheRecord, type HistoryCacheIdentity } from './history';
import { updateHistoryCacheRecord } from './history-cache-update';

const identity: HistoryCacheIdentity = {
  assetType: 'etf', code: '510300', exchange: 'SH', provider: 'eastmoney',
  adjustment: 'none', timeframe: '1d', schemaVersion: 1, parserVersion: 'kline-v1',
};
const existing = () => createHistoryCacheRecord({
  identity, fetchedAt: '2026-12-04T10:00:00.000Z',
  bars: [
    { date: '2026-12-02', close: 4.1 },
    { date: '2026-12-03', close: 4.15 },
    { date: '2026-12-04', close: 4.2 },
  ],
});

describe('incremental history cache update', () => {
  it('merges new bars only after an identical tail overlap', () => {
    const result = updateHistoryCacheRecord({
      existing: existing(), identity, fetchedAt: '2026-12-07T10:00:00.000Z',
      incoming: [
        { date: '2026-12-04', close: 4.2 },
        { date: '2026-12-07', close: 4.3 },
      ],
    });
    expect(result.status).toBe('updated');
    if (result.status === 'updated') {
      expect(result.overlapCount).toBe(1);
      expect(result.record.bars).toEqual([
        { date: '2026-12-02', close: 4.1 },
        { date: '2026-12-03', close: 4.15 },
        { date: '2026-12-04', close: 4.2 },
        { date: '2026-12-07', close: 4.3 },
      ]);
    }
  });

  it('requires full refresh when overlapping source data changes', () => {
    const result = updateHistoryCacheRecord({
      existing: existing(), identity, fetchedAt: '2026-12-07T10:00:00.000Z',
      incoming: [
        { date: '2026-12-04', close: 4.21 },
        { date: '2026-12-07', close: 4.3 },
      ],
    });
    expect(result).toEqual({
      status: 'full_refresh_required', reason: 'overlap_changed:2026-12-04',
    });
  });

  it('does not append a disconnected page without overlap', () => {
    const result = updateHistoryCacheRecord({
      existing: existing(), identity, fetchedAt: '2026-12-07T10:00:00.000Z',
      incoming: [{ date: '2026-12-07', close: 4.3 }],
    });
    expect(result).toEqual({ status: 'full_refresh_required', reason: 'overlap_missing' });
  });

  it('requires the newest cached bar to be part of the overlap', () => {
    const result = updateHistoryCacheRecord({
      existing: existing(), identity, fetchedAt: '2026-12-07T10:00:00.000Z',
      incoming: [
        { date: '2026-12-03', close: 4.15 },
        { date: '2026-12-07', close: 4.3 },
      ],
    });
    expect(result).toEqual({ status: 'full_refresh_required', reason: 'tail_overlap_missing' });
  });

  it('rejects invalid incoming ordering and an invalid legacy cache', () => {
    expect(updateHistoryCacheRecord({
      existing: existing(), identity, fetchedAt: '2026-12-07T10:00:00.000Z',
      incoming: [{ date: '2026-12-07', close: 4.3 }, { date: '2026-12-04', close: 4.2 }],
    })).toMatchObject({
      status: 'full_refresh_required',
      reason: expect.stringContaining('incoming_history_invalid:'),
    });
    expect(updateHistoryCacheRecord({
      existing: { bars: existing().bars }, identity, fetchedAt: '2026-12-07T10:00:00.000Z',
      incoming: [{ date: '2026-12-04', close: 4.2 }, { date: '2026-12-07', close: 4.3 }],
    })).toEqual({
      status: 'full_refresh_required', reason: 'existing_cache_invalid:identity_mismatch:assetType',
    });
  });

  it.each([
    ['provider', { ...identity, provider: 'other-provider' }],
    ['adjustment', { ...identity, adjustment: 'qfq' as const }],
    ['timeframe', { ...identity, timeframe: '1w' as const }],
  ])('requires a full refresh when cached %s identity differs', (_dimension, requestedIdentity) => {
    const cached = existing();
    const result = updateHistoryCacheRecord({
      existing: cached,
      identity: requestedIdentity,
      fetchedAt: '2026-12-07T10:00:00.000Z',
      incoming: [
        { date: '2026-12-04', close: 4.2 },
        { date: '2026-12-07', close: 4.3 },
      ],
    });

    expect(result).toEqual({
      status: 'full_refresh_required',
      reason: `existing_cache_invalid:identity_mismatch:${_dimension}`,
    });
    expect(cached.bars).toHaveLength(3);
    expect(cached.provider).toBe('eastmoney');
    expect(cached.adjustment).toBe('none');
  });

});
