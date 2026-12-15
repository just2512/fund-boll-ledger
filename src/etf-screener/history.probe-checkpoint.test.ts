import { describe, expect, it } from 'vitest';
import {
  createHistoryCacheRecord,
  validateHistoryCacheRecord,
  withSuccessfulHistoryProbe,
  type HistoryCacheIdentity,
} from './history';

const IDENTITY: HistoryCacheIdentity = {
  assetType: 'etf', code: '510300', exchange: 'SH', provider: 'eastmoney',
  adjustment: 'none', timeframe: '1d', schemaVersion: 1, parserVersion: 'eastmoney-kline-v1',
};

const BARS = [
  { date: '2026-12-10', close: 4.0 },
  { date: '2026-12-11', close: 4.1 },
];

describe('history cache successful-probe checkpoint fields', () => {
  it('keeps old cache records valid without probe fields', () => {
    const record = createHistoryCacheRecord({
      identity: IDENTITY, fetchedAt: '2026-12-11T08:00:00.000Z', bars: BARS,
    });
    expect(record.lastSuccessfulProbeAt).toBeUndefined();
    expect(record.lastSuccessfulProbeTradingDate).toBeUndefined();
    expect(validateHistoryCacheRecord(record, IDENTITY).valid).toBe(true);
  });

  it('accepts and preserves a complete probe pair', () => {
    const record = createHistoryCacheRecord({
      identity: IDENTITY, fetchedAt: '2026-12-11T08:00:00.000Z', bars: BARS,
      lastSuccessfulProbeAt: '2026-12-14T08:00:00.000Z',
      lastSuccessfulProbeTradingDate: '2026-12-14',
    });
    expect(record.lastSuccessfulProbeAt).toBe('2026-12-14T08:00:00.000Z');
    expect(record.lastSuccessfulProbeTradingDate).toBe('2026-12-14');
    expect(validateHistoryCacheRecord(record, IDENTITY).valid).toBe(true);
  });

  it('persists a probe without changing bars, fetchedAt, cacheKey or lastBarDate', () => {
    const record = createHistoryCacheRecord({
      identity: IDENTITY, fetchedAt: '2026-12-11T08:00:00.000Z', bars: BARS,
    });
    const probed = withSuccessfulHistoryProbe(record, '2026-12-14T08:05:00.000Z', '2026-12-14');
    expect(probed.bars).toEqual(record.bars);
    expect(probed.fetchedAt).toBe(record.fetchedAt);
    expect(probed.cacheKey).toBe(record.cacheKey);
    expect(probed.lastBarDate).toBe(record.lastBarDate);
    expect(probed.lastSuccessfulProbeAt).toBe('2026-12-14T08:05:00.000Z');
    expect(probed.lastSuccessfulProbeTradingDate).toBe('2026-12-14');
  });

  it('does not regress a newer successful probe with an older write', () => {
    const record = createHistoryCacheRecord({
      identity: IDENTITY, fetchedAt: '2026-12-11T08:00:00.000Z', bars: BARS,
      lastSuccessfulProbeAt: '2026-12-14T08:10:00.000Z',
      lastSuccessfulProbeTradingDate: '2026-12-14',
    });
    const same = withSuccessfulHistoryProbe(record, '2026-12-14T08:00:00.000Z', '2026-12-14');
    expect(same.lastSuccessfulProbeAt).toBe('2026-12-14T08:10:00.000Z');
  });

  it('rejects a probe pair that is incomplete or malformed', () => {
    expect(() => createHistoryCacheRecord({
      identity: IDENTITY, fetchedAt: '2026-12-11T08:00:00.000Z', bars: BARS,
      lastSuccessfulProbeAt: '2026-12-14T08:00:00.000Z',
    })).toThrow('必须同时存在');
    expect(() => createHistoryCacheRecord({
      identity: IDENTITY, fetchedAt: '2026-12-11T08:00:00.000Z', bars: BARS,
      lastSuccessfulProbeAt: 'not-iso',
      lastSuccessfulProbeTradingDate: '2026-12-14',
    })).toThrow('ISO 8601');
    expect(() => createHistoryCacheRecord({
      identity: IDENTITY, fetchedAt: '2026-12-11T08:00:00.000Z', bars: BARS,
      lastSuccessfulProbeAt: '2026-12-14T08:00:00.000Z',
      lastSuccessfulProbeTradingDate: '2026-12-09',
    })).toThrow('不得早于最新 K 线日期');
  });

  it('rejects malformed probe fields in a legacy-shaped record', () => {
    const record = createHistoryCacheRecord({
      identity: IDENTITY, fetchedAt: '2026-12-11T08:00:00.000Z', bars: BARS,
    });
    expect(validateHistoryCacheRecord({
      ...record,
      lastSuccessfulProbeAt: '2026-12-14T08:00:00.000Z',
    }, IDENTITY)).toEqual({ valid: false, reason: 'probe_fields_incomplete' });
    expect(validateHistoryCacheRecord({
      ...record,
      lastSuccessfulProbeAt: 'bad',
      lastSuccessfulProbeTradingDate: '2026-12-14',
    }, IDENTITY)).toEqual({ valid: false, reason: 'probe_at_invalid' });
  });

  it('does not let another provider inherit the probe state', () => {
    const record = createHistoryCacheRecord({
      identity: IDENTITY, fetchedAt: '2026-12-11T08:00:00.000Z', bars: BARS,
      lastSuccessfulProbeAt: '2026-12-14T08:00:00.000Z',
      lastSuccessfulProbeTradingDate: '2026-12-14',
    });
    const other = { ...IDENTITY, provider: 'BaoStock', parserVersion: 'baostock-rust-v1' };
    expect(validateHistoryCacheRecord(record, other)).toEqual({
      valid: false,
      reason: 'identity_mismatch:provider',
    });
  });
});
