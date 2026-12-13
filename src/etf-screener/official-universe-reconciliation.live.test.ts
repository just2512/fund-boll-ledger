/** P1 live source reconciliation. Opt in with ETF_UNIVERSE_LIVE=1. */
declare const process: { env: Record<string, string | undefined> };

import { describe, expect, it } from 'vitest';
import { fetchOfficialEtfUniverse } from './official-universe-fetch';
import { fetchEastmoneyEtfUniverse } from './eastmoney-universe';
import { reconcileOfficialAndEastmoney } from './official-universe-reconciliation';

describe.skipIf(!process.env.ETF_UNIVERSE_LIVE)('P1 official SSE/SZSE vs Eastmoney live reconciliation', () => {
  it('fetches both complete source snapshots and prints the full discrepancy report without changing the scan pool', async () => {
    const controller = new AbortController();
    const [officialResult, eastmoneyResult] = await Promise.allSettled([
      fetchOfficialEtfUniverse(controller.signal),
      fetchEastmoneyEtfUniverse(controller.signal, { allowDelayMirrorFallback: true }),
    ]);

    const serializeFailure = (error: unknown, depth = 0): unknown => {
      if (!(error instanceof Error)) return { message: String(error) };
      if (depth >= 4) return { name: error.name, message: error.message };
      const details: Record<string, unknown> = {
        name: error.name,
        message: error.message,
        stack: error.stack,
      };
      const cause = (error as Error & { cause?: unknown }).cause;
      if (cause !== undefined) details.cause = serializeFailure(cause, depth + 1);
      const nested = (error as Error & { errors?: unknown[] }).errors;
      if (Array.isArray(nested)) details.errors = nested.map((item) => serializeFailure(item, depth + 1));
      return details;
    };

    const officialEvidence = officialResult.status === 'fulfilled'
      ? {
          status: 'fulfilled',
          fetchedAt: officialResult.value.fetchedAt,
          sse: {
            endpoint: officialResult.value.sse.endpoint,
            requestedAt: officialResult.value.sse.requestedAt,
            snapshotDate: officialResult.value.sse.snapshotDate,
            pageSize: officialResult.value.sse.pageSize,
            pageCount: officialResult.value.sse.pageCount,
            total: officialResult.value.sse.total,
            uniqueCodes: new Set(officialResult.value.sse.rows.map((row) => row.code)).size,
            rows: officialResult.value.sse.rows.map((row) => ({
              code: row.code, name: row.shortName, exchange: row.exchange,
              assetClass: row.assetClass, marketScope: row.marketScope,
              listingDate: row.listingDate, instrumentStatus: row.instrumentStatus,
              classificationSource: row.classificationSource,
            })),
          },
          szse: {
            endpoint: officialResult.value.szse.endpoint,
            requestedAt: officialResult.value.szse.requestedAt,
            snapshotDate: officialResult.value.szse.snapshotDate,
            pageSize: officialResult.value.szse.pageSize,
            pageCount: officialResult.value.szse.pageCount,
            total: officialResult.value.szse.total,
            uniqueCodes: new Set(officialResult.value.szse.rows.map((row) => row.code)).size,
            rows: officialResult.value.szse.rows.map((row) => ({
              code: row.code, name: row.shortName, exchange: row.exchange,
              assetClass: row.assetClass, marketScope: row.marketScope,
              listingDate: row.listingDate, instrumentStatus: row.instrumentStatus,
              classificationSource: row.classificationSource,
            })),
          },
          crossExchangeDuplicateCodes: officialResult.value.crossExchangeDuplicateCodes,
        }
      : { status: 'rejected', error: serializeFailure(officialResult.reason) };

    const eastmoneyEvidence = eastmoneyResult.status === 'fulfilled'
      ? {
          status: 'fulfilled',
          requestedAt: eastmoneyResult.value.requestedAt,
          fetchedAt: eastmoneyResult.value.fetchedAt,
          snapshotDate: eastmoneyResult.value.snapshotDate,
          endpoint: eastmoneyResult.value.endpoint,
          pageSize: eastmoneyResult.value.pageSize,
          pageCount: eastmoneyResult.value.pageCount,
          total: eastmoneyResult.value.total,
          uniqueCodes: new Set(eastmoneyResult.value.rows.map((row) => row.code)).size,
          rows: eastmoneyResult.value.rows.map((row) => ({
            code: row.code, name: row.name, exchange: row.exchange,
          })),
        }
      : { status: 'rejected', error: serializeFailure(eastmoneyResult.reason) };

    console.log('P1 independent live source acquisition results (official SSE/SZSE and Eastmoney):');
    console.log(JSON.stringify({
      official: officialEvidence,
      eastmoney: eastmoneyEvidence,
      boundary: 'Independent read-only source acquisition; no scan-pool mutation; listingStatus remains UNKNOWN.',
    }, null, 2));

    if (officialResult.status === 'rejected' || eastmoneyResult.status === 'rejected') {
      const failures = [
        ...(officialResult.status === 'rejected' ? ['official SSE/SZSE source failed'] : []),
        ...(eastmoneyResult.status === 'rejected' ? ['Eastmoney source failed'] : []),
      ];
      throw new Error(`P1 live source acquisition incomplete: ${failures.join('; ')}`);
    }

    const official = officialResult.value;
    const eastmoney = eastmoneyResult.value;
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
