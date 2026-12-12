import { describe, expect, it } from 'vitest';
import { createHistoryCacheRecord, type HistoryCacheIdentity } from './history';
import { updateHistoryCacheRecord } from './history-cache-update';

const identity: HistoryCacheIdentity = {
  assetType: 'etf', code: '510300', exchange: 'SH', provider: 'eastmoney',
  adjustment: 'none', timeframe: '1d', schemaVersion: 1, parserVersion: 'kline-v1',
};

const cached = () => createHistoryCacheRecord({
  identity,
  fetchedAt: '2026-12-11T10:00:00.000Z',
  bars: [
    { date: '2026-12-09', close: 4.1 },
    { date: '2026-12-10', close: 4.2 },
  ],
});

describe('incremental cache freshness ordering', () => {
  it('rejects a late-arriving refresh whose fetch timestamp predates the cached record', () => {
    const result = updateHistoryCacheRecord({
      existing: cached(),
      identity,
      fetchedAt: '2026-12-11T09:59:59.000Z',
      incoming: [
        { date: '2026-12-10', close: 4.2 },
        { date: '2026-12-11', close: 4.3 },
      ],
    });

    expect(result).toEqual({
      status: 'full_refresh_required',
      reason: 'incoming_fetch_is_stale',
    });
  });

  it('accepts an equally-timestamped or newer refresh when the overlap is valid', () => {
    const equalTimestamp = updateHistoryCacheRecord({
      existing: cached(),
      identity,
      fetchedAt: '2026-12-11T10:00:00.000Z',
      incoming: [
        { date: '2026-12-10', close: 4.2 },
        { date: '2026-12-11', close: 4.3 },
      ],
    });
    expect(equalTimestamp.status).toBe('updated');

    const newerTimestamp = updateHistoryCacheRecord({
      existing: cached(),
      identity,
      fetchedAt: '2026-12-11T10:01:00.000Z',
      incoming: [
        { date: '2026-12-10', close: 4.2 },
        { date: '2026-12-11', close: 4.3 },
      ],
    });
    expect(newerTimestamp.status).toBe('updated');
  });
});
