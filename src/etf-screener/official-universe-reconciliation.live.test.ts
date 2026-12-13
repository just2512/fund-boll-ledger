/** P1 live source reconciliation. Opt in with ETF_UNIVERSE_LIVE=1. */
declare const process: { env: Record<string, string | undefined> };

import { describe, expect, it } from 'vitest';
import { fetchOfficialEtfUniverse } from './official-universe-fetch';
import { fetchEastmoneyEtfUniverse } from './eastmoney-universe';
import { reconcileOfficialAndEastmoney } from './official-universe-reconciliation';

describe.skipIf(!process.env.ETF_UNIVERSE_LIVE)('P1 official SSE/SZSE vs Eastmoney live reconciliation', () => {
  it('fetches both complete source snapshots and prints the full discrepancy report without changing the scan pool', async () => {
    const controller = new AbortController();
    const official = await fetchOfficialEtfUniverse(controller.signal);

    // Persist official exchange evidence before attempting the independent Eastmoney comparison.
    // A transport failure at Eastmoney must not erase already acquired SSE/SZSE snapshots.
    console.log('P1 official SSE/SZSE source snapshots (captured before Eastmoney comparison):');
    console.log(JSON.stringify({
      fetchedAt: official.fetchedAt,
      sse: {
        endpoint: official.sse.endpoint,
        requestedAt: official.sse.requestedAt,
        snapshotDate: official.sse.snapshotDate,
        pageSize: official.sse.pageSize,
        pageCount: official.sse.pageCount,
        total: official.sse.total,
        uniqueCodes: new Set(official.sse.rows.map((row) => row.code)).size,
      },
      szse: {
        endpoint: official.szse.endpoint,
        requestedAt: official.szse.requestedAt,
        snapshotDate: official.szse.snapshotDate,
        pageSize: official.szse.pageSize,
        pageCount: official.szse.pageCount,
        total: official.szse.total,
        uniqueCodes: new Set(official.szse.rows.map((row) => row.code)).size,
      },
      crossExchangeDuplicateCodes: official.crossExchangeDuplicateCodes,
      boundary: 'Official snapshots acquired successfully; no scan-pool mutation; listingStatus remains UNKNOWN.',
    }, null, 2));

    let eastmoney: Awaited<ReturnType<typeof fetchEastmoneyEtfUniverse>>;
    try {
      eastmoney = await fetchEastmoneyEtfUniverse(controller.signal, { allowDelayMirrorFallback: true });
    } catch (error) {
      const failure = error instanceof Error
        ? { name: error.name, message: error.message, stack: error.stack }
        : { message: String(error) };
      console.error('P1 Eastmoney acquisition failed; official SSE/SZSE evidence above remains independently valid:');
      console.error(JSON.stringify(failure, null, 2));
      throw error;
    }
    const report = reconcileOfficialAndEastmoney(official, eastmoney);

    expect(report.official.sse.total).toBeGreaterThan(0);
    expect(report.official.szse.total).toBeGreaterThan(0);
    expect(report.eastmoney.total).toBeGreaterThan(0);
    expect(report.commonCount + report.officialOnly.length).toBeGreaterThan(0);
    expect(report.official.sse.pageSize).toBeGreaterThan(0);
    expect(report.official.sse.pageCount).toBeGreaterThan(0);
    expect(report.official.szse.pageSize).toBeGreaterThan(0);
    expect(report.official.szse.pageCount).toBeGreaterThan(0);
    expect(report.eastmoney.pageSize).toBeGreaterThan(0);
    expect(report.eastmoney.pageCount).toBeGreaterThan(0);
    expect(report.eastmoney.requestedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(report.eastmoney.snapshotDate).toBeNull();

    console.log('P1 source reconciliation report:');
    console.log(JSON.stringify(report, null, 2));
    console.log('P1 boundary: read-only evidence; no scan-pool mutation; listingStatus remains UNKNOWN.');
  }, 180_000);
});
