import { describe, expect, it } from 'vitest';
import { normalizeSseEtfRow, normalizeSzseEtfRow, type OfficialEtfListing } from './official-universe';
import type { OfficialEtfUniverseSnapshot } from './official-universe-fetch';
import type { EtfUniverseSnapshot } from './eastmoney-universe';
import { reconcileOfficialAndEastmoney } from './official-universe-reconciliation';

function sse(code: string, name: string): OfficialEtfListing {
  return normalizeSseEtfRow({
    fundCode: code, fundType: '00', fundAbbr: name, etfApType: '0', subClass: '01',
  });
}

function szse(code: string, name: string): OfficialEtfListing {
  return normalizeSzseEtfRow({
    sys_key: `<a><u>${code}</u></a>`,
    jjjcurl: `<a><u>${name}</u></a>`,
    jjlb: 'ETF', tzlb: '股票基金', ssrq: '2011-05-25',
  });
}

describe('reconcileOfficialAndEastmoney', () => {
  it('returns complete code differences and preserves each source snapshot timestamp', () => {
    const officialRows = [sse('510300', '沪深300ETF'), szse('159915', '创业板ETF'), szse('510300', '重复代码')];
    const official = {
      schemaVersion: 1,
      fetchedAt: '2026-12-09T08:00:00.000Z',
      sse: {
        exchange: 'SSE', endpoint: 'sse', requestedAt: '2026-12-09T07:59:00.000Z',
        snapshotDate: null, pageSize: 25, pageCount: 1, total: 2, rows: [officialRows[0], officialRows[0]],
      },
      szse: {
        exchange: 'SZSE', endpoint: 'szse', requestedAt: '2026-12-09T07:59:30.000Z',
        snapshotDate: '2026-12-08', pageSize: 20, pageCount: 1, total: 1, rows: [officialRows[1]],
      },
      rows: officialRows,
      crossExchangeDuplicateCodes: ['510300'],
    } as unknown as OfficialEtfUniverseSnapshot;
    const eastmoney = {
      schemaVersion: 1,
      source: 'eastmoney-clist',
      requestedAt: '2026-12-09T08:00:30.000Z',
      fetchedAt: '2026-12-09T08:01:00.000Z',
      snapshotDate: null,
      total: 2,
      endpoint: 'https://push2delay.eastmoney.com/api/qt/clist/get',
      pageSize: 100,
      pageCount: 1,
      count: 2,
      rows: [
        { code: '510300', name: '沪深300ETF', exchange: 'SH', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown', classificationSource: 'eastmoney-clist' },
        { code: '513100', name: '纳指ETF', exchange: 'SH', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown', classificationSource: 'eastmoney-clist' },
      ],
    } as unknown as EtfUniverseSnapshot;

    const result = reconcileOfficialAndEastmoney(official, eastmoney);

    expect(result).toMatchObject({
      official: {
        fetchedAt: '2026-12-09T08:00:00.000Z',
        sse: { total: 2, pageSize: 25, pageCount: 1, requestedAt: '2026-12-09T07:59:00.000Z', snapshotDate: null },
        szse: { total: 1, pageSize: 20, pageCount: 1, requestedAt: '2026-12-09T07:59:30.000Z', snapshotDate: '2026-12-08' },
      },
      eastmoney: {
        requestedAt: '2026-12-09T08:00:30.000Z',
        fetchedAt: '2026-12-09T08:01:00.000Z',
        snapshotDate: null,
        total: 2,
        pageSize: 100,
        pageCount: 1,
        endpoint: 'https://push2delay.eastmoney.com/api/qt/clist/get',
      },
      commonCount: 1,
      officialOnly: [{ code: '159915', name: '创业板ETF', exchange: 'SZSE' }],
      eastmoneyOnly: [{ code: '513100', name: '纳指ETF', exchange: 'SH' }],
      duplicateOfficialCodes: ['510300'],
      duplicateEastmoneyCodes: [],
      crossExchangeDuplicateCodes: ['510300'],
    });
  });

  it('does not infer listing status or alter either source row', () => {
    const listing = sse('510300', '沪深300ETF');
    const official = {
      schemaVersion: 1, fetchedAt: '2026-12-09T08:00:00.000Z',
      sse: { exchange: 'SSE', endpoint: 'sse', requestedAt: '2026-12-09T08:00:00.000Z', snapshotDate: null, pageSize: 25, pageCount: 1, total: 1, rows: [listing] },
      szse: { exchange: 'SZSE', endpoint: 'szse', requestedAt: '2026-12-09T08:00:00.000Z', snapshotDate: '2026-12-08', pageSize: 20, pageCount: 1, total: 1, rows: [] },
      rows: [listing], crossExchangeDuplicateCodes: [],
    } as unknown as OfficialEtfUniverseSnapshot;
    const eastmoney = {
      schemaVersion: 1, source: 'eastmoney-clist',
      requestedAt: '2026-12-09T08:00:30.000Z', fetchedAt: '2026-12-09T08:01:00.000Z',
      snapshotDate: null, total: 1, count: 1,
      pageSize: 100, pageCount: 1, endpoint: 'https://push2.eastmoney.com/api/qt/clist/get',
      rows: [{ code: '510300', name: '沪深300ETF', exchange: 'SH', assetClass: 'unknown', marketScope: 'unknown', listingDate: 'unknown', instrumentStatus: 'unknown', classificationSource: 'eastmoney-clist' }],
    } as unknown as EtfUniverseSnapshot;

    const before = listing.listingStatus;
    const result = reconcileOfficialAndEastmoney(official, eastmoney);
    expect(result.commonCount).toBe(1);
    expect(listing.listingStatus).toBe(before);
    expect(listing.listingStatus).toBe('unknown');
  });
});
