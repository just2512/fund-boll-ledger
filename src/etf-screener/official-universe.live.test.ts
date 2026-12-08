declare const process: { env: Record<string, string | undefined> };

import { describe, expect, it } from 'vitest';
import { fetchOfficialEtfUniverse } from './official-universe-fetch';

describe.skipIf(!process.env.ETF_OFFICIAL_UNIVERSE_LIVE)('P1 official SSE/SZSE ETF universe live audit', () => {
  it('retrieves every official page without promoting UNKNOWN listing status', async () => {
    const result = await fetchOfficialEtfUniverse(new AbortController().signal);
    expect(result.sse.rows.length).toBe(result.sse.total);
    expect(result.szse.rows.length).toBe(result.szse.total);
    expect(result.rows.length).toBe(result.sse.total + result.szse.total);
    expect(result.sse.total).toBeGreaterThan(0);
    expect(result.szse.total).toBeGreaterThan(0);
    expect(result.rows.every((row) => row.listingStatus === 'unknown')).toBe(true);
    expect(result.crossExchangeDuplicateCodes).toEqual([]);

    console.log(JSON.stringify({
      fetchedAt: result.fetchedAt,
      sse: {
        endpoint: result.sse.endpoint,
        requestedAt: result.sse.requestedAt,
        snapshotDate: result.sse.snapshotDate,
        pageCount: result.sse.pageCount,
        pageSize: result.sse.pageSize,
        total: result.sse.total,
        uniqueCodes: new Set(result.sse.rows.map((row) => row.code)).size,
      },
      szse: {
        endpoint: result.szse.endpoint,
        requestedAt: result.szse.requestedAt,
        snapshotDate: result.szse.snapshotDate,
        pageCount: result.szse.pageCount,
        pageSize: result.szse.pageSize,
        total: result.szse.total,
        uniqueCodes: new Set(result.szse.rows.map((row) => row.code)).size,
      },
      crossExchangeDuplicateCodes: result.crossExchangeDuplicateCodes,
      listingStatus: 'UNKNOWN (not inferred from list membership)',
    }, null, 2));
  }, 240_000);
});
