declare const process: { env: Record<string, string | undefined> };

import { describe, expect, it } from 'vitest';
import { fetchEastmoneyEtfUniverse } from './eastmoney-universe';
import { compareOfficialAndEastmoney, type OfficialEtfExchange } from './official-universe';
import { fetchOfficialEtfUniverse } from './official-universe-fetch';

describe.skipIf(!process.env.ETF_OFFICIAL_UNIVERSE_LIVE)('P1 official SSE/SZSE ETF universe live audit', () => {
  it('fetches every official page and compares both exchanges with the current Eastmoney pool', async () => {
    const controller = new AbortController();
    try {
      const [official, eastmoney] = await Promise.all([
        fetchOfficialEtfUniverse(controller.signal),
        fetchEastmoneyEtfUniverse(controller.signal),
      ]);
      expect(official.sse.rows.length).toBe(official.sse.total);
      expect(official.szse.rows.length).toBe(official.szse.total);
      expect(official.rows.length).toBe(official.sse.total + official.szse.total);
      expect(official.sse.total).toBeGreaterThan(0);
      expect(official.szse.total).toBeGreaterThan(0);
      expect(official.rows.every((row) => row.listingStatus === 'unknown')).toBe(true);
      expect(official.crossExchangeDuplicateCodes).toEqual([]);
      expect(eastmoney.rows.length).toBe(eastmoney.total);

      const comparisons = (['SSE', 'SZSE'] as const).map((exchange: OfficialEtfExchange) => {
        const market = exchange === 'SSE' ? 'SH' : 'SZ';
        const officialRows = official.rows
          .filter((row) => row.exchange === exchange)
          .map((row) => ({ code: row.code, name: row.shortName }));
        const eastmoneyRows = eastmoney.rows
          .filter((row) => row.exchange === market)
          .map((row) => ({ code: row.code, name: row.name }));
        const diff = compareOfficialAndEastmoney(officialRows, eastmoneyRows);
        return {
          exchange,
          officialCount: officialRows.length,
          eastmoneyCount: eastmoneyRows.length,
          commonCount: diff.common.length,
          officialOnlyCodes: diff.officialOnly.map((row) => row.code),
          eastmoneyOnlyCodes: diff.eastmoneyOnly.map((row) => row.code),
          duplicateOfficialCodes: diff.duplicateOfficialCodes,
          duplicateEastmoneyCodes: diff.duplicateEastmoneyCodes,
        };
      });

      console.log(JSON.stringify({
        fetchedAt: new Date().toISOString(),
        official: {
          sse: {
            endpoint: official.sse.endpoint,
            requestedAt: official.sse.requestedAt,
            sourceSnapshotDate: official.sse.snapshotDate,
            pageCount: official.sse.pageCount,
            pageSize: official.sse.pageSize,
            total: official.sse.total,
            uniqueCodes: new Set(official.sse.rows.map((row) => row.code)).size,
          },
          szse: {
            endpoint: official.szse.endpoint,
            requestedAt: official.szse.requestedAt,
            sourceSnapshotDate: official.szse.snapshotDate,
            pageCount: official.szse.pageCount,
            pageSize: official.szse.pageSize,
            total: official.szse.total,
            uniqueCodes: new Set(official.szse.rows.map((row) => row.code)).size,
          },
          crossExchangeDuplicateCodes: official.crossExchangeDuplicateCodes,
        },
        eastmoney: {
          source: eastmoney.source,
          fetchedAt: eastmoney.fetchedAt,
          total: eastmoney.total,
          uniqueCodes: new Set(eastmoney.rows.map((row) => row.code)).size,
        },
        comparisons,
        temporalBoundary: 'SSE snapshot date is not supplied by the endpoint; compare requestedAt/fetchedAt and do not claim synchronized source snapshots.',
        listingStatus: 'UNKNOWN (not inferred from list membership)',
      }, null, 2));
      expect(comparisons.every((item) =>
        item.duplicateOfficialCodes.length === 0 && item.duplicateEastmoneyCodes.length === 0,
      )).toBe(true);
    } catch (error) {
      controller.abort();
      throw error;
    }
  }, 240_000);
});
