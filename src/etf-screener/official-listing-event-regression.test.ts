import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { OfficialEtfListing } from './official-universe';
import {
  extractSzseEtfCode,
  normalizeSseEtfRow,
  normalizeSzseEtfRow,
  parseSseEtfPage,
  parseSzseEtfPage,
} from './official-universe';
import { mapOfficialEtfListingsToScanUniverse } from './official-scan-universe';

/**
 * P1 gate 5: listing / delisting real-sample regression.
 *
 * Fixtures are derived from real exchange responses captured on 2026-12-17.
 * Source URL, capture date and raw-response SHA-256 are recorded in
 * `__fixtures__/p1-listing-events/provenance.json`. Row objects are kept
 * verbatim; only the SSE page counts were reduced to form a valid subset.
 *
 * The production contract is that official list membership never proves
 * active / suspended / delisted status: `listingStatus` / `instrumentStatus`
 * must stay `unknown`. Announcement evidence is provenance only and must not
 * leak into the normalized row.
 */
const FIXTURE_DIR = new URL('./__fixtures__/p1-listing-events/', import.meta.url);
const SSE_REQUESTED_AT = '2026-12-17T01:01:14.610Z';
const SZSE_REQUESTED_AT = '2026-12-17T01:01:21.115Z';
const SZSE_TARGET_CODES = new Set(['158091', '158110', '159895']);

function readFixture(name: string): string {
  return readFileSync(new URL(name, FIXTURE_DIR), 'utf8');
}

function sseListings(): OfficialEtfListing[] {
  const page = parseSseEtfPage(readFixture('sse-fund-list-20261217.jsonp'), 'jsonpCB');
  return page.rows.map((row) => normalizeSseEtfRow(row, SSE_REQUESTED_AT));
}

function szseListings(): OfficialEtfListing[] {
  const pages = [
    parseSzseEtfPage(JSON.parse(readFixture('szse-1000lf-p3-20261217.json'))),
    parseSzseEtfPage(JSON.parse(readFixture('szse-1000lf-p36-20261217.json'))),
  ];
  return pages.flatMap((page) => page.rows
    .filter((row) => SZSE_TARGET_CODES.has(extractSzseEtfCode(row)))
    .map((row) => normalizeSzseEtfRow(row, SZSE_REQUESTED_AT, page.snapshotDate)));
}

function byCode(rows: readonly OfficialEtfListing[], code: string): OfficialEtfListing {
  const row = rows.find((candidate) => candidate.code === code);
  if (!row) throw new Error(`fixture row not found: ${code}`);
  return row;
}

describe('P1 listing-event regression: SSE new listings', () => {
  it('parses the 562210 2026-12-17 listing row without inferring listing status', () => {
    const row = byCode(sseListings(), '562210');
    expect(row).toMatchObject({
      exchange: 'SSE',
      code: '562210',
      shortName: '光伏华宝',
      fullName: '光伏ETF华宝',
      listingDate: '2026-12-17',
      categoryCode: '03',
      etfStyle: 'passive',
      assetClass: 'stock',
      marketScope: 'domestic',
      currencyCategory: 'unknown',
      listingStatus: 'unknown',
    });
    expect(row.benchmark).toMatchObject({ indexCode: '931151', indexName: '中证光伏产业指数' });
    expect(row.sourceEvidence).toMatchObject({
      queryId: 'FUND_LIST',
      requestedAt: SSE_REQUESTED_AT,
      responseSnapshotDate: null,
    });
  });
});

describe('P1 listing-event regression: SZSE new listings', () => {
  it('parses the 158091 and 158110 2026-12-17 listing rows with exchange classification', () => {
    const rows = szseListings();
    expect(rows.map((row) => row.code)).toEqual(['158091', '158110', '159895']);

    const battery = byCode(rows, '158091');
    expect(battery).toMatchObject({
      exchange: 'SZSE',
      shortName: '创业板电池ETF汇添富',
      listingDate: '2026-12-17',
      categoryLabel: '股票基金',
      assetClass: 'stock',
      marketScope: 'unknown',
      currencyCategory: 'unknown',
      listingStatus: 'unknown',
    });
    expect(battery.sourceEvidence).toMatchObject({
      queryId: 'CATALOGID=1000_lf',
      requestedAt: SZSE_REQUESTED_AT,
      responseSnapshotDate: '2026-12-17',
    });

    const telecom = byCode(rows, '158110');
    expect(telecom).toMatchObject({
      exchange: 'SZSE',
      shortName: '通信ETF天弘',
      listingDate: '2026-12-17',
      categoryLabel: '股票基金',
      assetClass: 'stock',
      marketScope: 'unknown',
      currencyCategory: 'unknown',
      listingStatus: 'unknown',
    });
  });
});

describe('P1 listing-event regression: SZSE termination sample', () => {
  it('keeps the 159895 official list row and status UNKNOWN, without writing the 2026-12-22 termination date', () => {
    const row = byCode(szseListings(), '159895');
    expect(row).toMatchObject({
      exchange: 'SZSE',
      code: '159895',
      shortName: '物联网ETF易方达',
      listingDate: '2021-10-21',
      categoryLabel: '股票基金',
      assetClass: 'stock',
      marketScope: 'unknown',
      currencyCategory: 'unknown',
      listingStatus: 'unknown',
    });
    // The termination announcement (2026-12-22) is evidence only; production
    // must not promote it into any normalized field.
    expect(JSON.stringify(row)).not.toContain('2026-12-22');
    expect(JSON.stringify(row)).not.toContain('终止上市');

    const [universeRow] = mapOfficialEtfListingsToScanUniverse([row]);
    expect(universeRow).toMatchObject({
      code: '159895',
      exchange: 'SZ',
      instrumentStatus: 'unknown',
    });
  });
});

describe('P1 listing-event regression: suspended / liquidation samples', () => {
  it('still parses 512970, 530080 and 563280 while status stays UNKNOWN', () => {
    const rows = sseListings();
    const expectations: Array<[string, string, string, string]> = [
      ['512970', '湾区ETF', '2019-11-11', '03'],
      ['530080', '180指基', '2025-01-23', '01'],
      ['563280', 'A50增强', '2024-04-12', '03'],
    ];

    for (const [code, shortName, listingDate, categoryCode] of expectations) {
      const row = byCode(rows, code);
      expect(row).toMatchObject({
        exchange: 'SSE',
        code,
        shortName,
        listingDate,
        categoryCode,
        assetClass: 'stock',
        marketScope: 'domestic',
        currencyCategory: 'unknown',
        listingStatus: 'unknown',
      });
      // Suspension / liquidation announcements are evidence only and must not
      // leak into any normalized field.
      expect(JSON.stringify(row)).not.toMatch(/停牌|复牌|清算|终止上市|暂停申购|暂停赎回/);
    }
  });
});

describe('P1 listing-event regression: official scan-universe mapping', () => {
  it('maps every sample into the scan pool with instrumentStatus UNKNOWN', () => {
    const rows = mapOfficialEtfListingsToScanUniverse([...sseListings(), ...szseListings()]);
    expect(rows.map((row) => row.code)).toEqual([
      '530080', '512970', '562210', '563280', '158091', '158110', '159895',
    ]);
    expect(rows.map((row) => row.exchange)).toEqual(['SH', 'SH', 'SH', 'SH', 'SZ', 'SZ', 'SZ']);
    expect(rows.every((row) => row.instrumentStatus === 'unknown')).toBe(true);

    const newListings = rows.filter((row) => ['562210', '158091', '158110'].includes(row.code));
    expect(newListings).toHaveLength(3);
    expect(newListings.every((row) => row.listingDate === '2026-12-17')).toBe(true);
    expect(newListings.every((row) => row.assetClass === 'stock')).toBe(true);
  });
});
