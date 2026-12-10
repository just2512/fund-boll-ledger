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
    const eastmoney = await fetchEastmoneyEtfUniverse(controller.signal, { allowDelayMirrorFallback: true });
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
    expect(report.eastmoney.requestedAt).toMatch(/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$/);
    expect(report.eastmoney.snapshotDate).toBeNull();

    console.log('P1 source reconciliation report:');
    console.log(JSON.stringify(report, null, 2));
    console.log('P1 boundary: read-only evidence; no scan-pool mutation; listingStatus remains UNKNOWN.');
  }, 180_000);
});
