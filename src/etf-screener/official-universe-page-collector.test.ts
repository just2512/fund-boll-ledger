import { describe, expect, it } from 'vitest';
import {
  collectOfficialEtfUniverse,
  type OfficialEtfPageLoader,
} from './official-universe-page-collector';
import type { OfficialEtfListing, OfficialEtfPage } from './official-universe';

function page(
  pageNo: number,
  rows: Array<Record<string, unknown>>,
  overrides: Partial<OfficialEtfPage<Record<string, unknown>>> = {},
): OfficialEtfPage<Record<string, unknown>> {
  return {
    pageNo, pageSize: 2, pageCount: 2, total: 3, snapshotDate: '2026-12-07', rows,
    ...overrides,
  };
}

function normalized(code: string, exchange: 'SSE' | 'SZSE' = 'SSE'): OfficialEtfListing {
  return {
    assetType: 'etf', exchange, code, shortName: code, fullName: null, listingDate: null,
    managerCompany: null, fundManager: null, trusteeName: null, categoryCode: null,
    categoryLabel: null, etfStyle: 'unknown',
    benchmark: { indexCode: null, indexName: null, provider: null, methodologyVersion: null, returnType: null, currency: null, fxHedged: null },
    currencyCategory: 'unknown', assetClass: 'unknown', marketScope: 'unknown',
    classificationSource: { exchange, field: exchange === 'SSE' ? 'subClass' : 'tzlb', value: '', referenceUrl: 'https://example.invalid/source' },
    listingStatus: 'unknown', strategyType: null, replicationMethod: null, currentScaleText: null, navDetailParameter: null,
    sourceEvidence: { endpoint: 'https://example.invalid', queryId: 'test', requestParams: {}, requestedAt: null, responseSnapshotDate: null },
    raw: {},
  };
}

describe('collectOfficialEtfUniverse', () => {
  it('collects all pages and passes the explicit request and response dates to normalization', async () => {
    const requests: number[] = [];
    const seenEvidence: Array<[string | null, string | null]> = [];
    const loadPage: OfficialEtfPageLoader = async (pageNo, pageSize) => {
      requests.push(pageNo);
      expect(pageSize).toBe(2);
      return pageNo === 1
        ? page(1, [{ code: '510300' }, { code: '510050' }])
        : page(2, [{ code: '159915' }]);
    };

    const snapshot = await collectOfficialEtfUniverse({
      exchange: 'SSE', pageSize: 2, requestedAt: '2026-12-07T05:30:00.000Z',
      loadPage,
      normalizeRow: (row, requestedAt, responseDate) => {
        seenEvidence.push([requestedAt, responseDate]);
        return normalized(String(row.code));
      },
    });

    expect(requests).toEqual([1, 2]);
    expect(snapshot).toMatchObject({
      exchange: 'SSE', requestedAt: '2026-12-07T05:30:00.000Z',
      responseSnapshotDate: '2026-12-07', pageSize: 2, pageCount: 2, total: 3,
    });
    expect(snapshot.rows.map((row) => row.code)).toEqual(['510300', '510050', '159915']);
    expect(seenEvidence).toEqual(Array.from({ length: 3 }, () => ['2026-12-07T05:30:00.000Z', '2026-12-07']));
  });

  it('does not manufacture a source snapshot date when the source does not provide one', async () => {
    const result = await collectOfficialEtfUniverse({
      exchange: 'SSE', pageSize: 2, requestedAt: '2026-12-07T05:30:00.000Z',
      loadPage: async () => page(1, [{ code: '510300' }], { pageCount: 1, total: 1, snapshotDate: null }),
      normalizeRow: (row) => normalized(String(row.code)),
    });
    expect(result.responseSnapshotDate).toBeNull();
  });

  it('rejects a changed total, page count, page size, or response snapshot date', async () => {
    const make = (second: OfficialEtfPage<Record<string, unknown>>) => collectOfficialEtfUniverse({
      exchange: 'SZSE', pageSize: 2,
      loadPage: async (pageNo) => pageNo === 1
        ? page(1, [{ code: '510300' }, { code: '510050' }])
        : second,
      normalizeRow: (row) => normalized(String(row.code), 'SZSE'),
    });
    await expect(make(page(2, [{ code: '159915' }], { total: 4 }))).rejects.toThrow('pagination metadata changed');
    await expect(make(page(2, [{ code: '159915' }], { pageCount: 3 }))).rejects.toThrow('pagination metadata changed');
    await expect(make(page(2, [{ code: '159915' }], { pageSize: 1 }))).rejects.toThrow('pagination metadata changed');
    await expect(make(page(2, [{ code: '159915' }], { snapshotDate: '2026-12-06' }))).rejects.toThrow('snapshot date changed');
  });

  it('rejects duplicate codes across pages, unexpected page numbers, and incomplete totals', async () => {
    await expect(collectOfficialEtfUniverse({
      exchange: 'SSE', pageSize: 2,
      loadPage: async (pageNo) => pageNo === 1
        ? page(1, [{ code: '510300' }, { code: '510050' }])
        : page(2, [{ code: '510300' }]),
      normalizeRow: (row) => normalized(String(row.code)),
    })).rejects.toThrow('duplicate ETF code across pages: 510300');

    await expect(collectOfficialEtfUniverse({
      exchange: 'SSE', pageSize: 2,
      loadPage: async () => page(2, [{ code: '159915' }]),
      normalizeRow: (row) => normalized(String(row.code)),
    })).rejects.toThrow('expected page 1 but received page 2');

    await expect(collectOfficialEtfUniverse({
      exchange: 'SSE', pageSize: 2,
      loadPage: async (pageNo) => pageNo === 1
        ? page(1, [{ code: '510300' }])
        : page(2, [{ code: '159915' }]),
      normalizeRow: (row) => normalized(String(row.code)),
    })).rejects.toThrow('incomplete ETF universe: received=2, expected=3');
  });

  it('rejects an empty middle page and normalizers that cross exchange boundaries', async () => {
    await expect(collectOfficialEtfUniverse({
      exchange: 'SZSE', pageSize: 2,
      loadPage: async (pageNo) => pageNo === 1
        ? page(1, [{ code: '510300' }, { code: '510050' }])
        : page(2, []),
      normalizeRow: (row) => normalized(String(row.code), 'SZSE'),
    })).rejects.toThrow('empty page before reaching total');

    await expect(collectOfficialEtfUniverse({
      exchange: 'SZSE', pageSize: 2,
      loadPage: async () => page(1, [{ code: '510300' }], { pageCount: 1, total: 1 }),
      normalizeRow: (row) => normalized(String(row.code), 'SSE'),
    })).rejects.toThrow('normalizer returned row for SSE');
  });

  it('rejects invalid page size and invalid exchange snapshot dates', async () => {
    await expect(collectOfficialEtfUniverse({
      exchange: 'SSE', pageSize: 0,
      loadPage: async () => page(1, []),
      normalizeRow: (row) => normalized(String(row.code)),
    })).rejects.toThrow('pageSize must be a positive integer');

    await expect(collectOfficialEtfUniverse({
      exchange: 'SZSE', pageSize: 2,
      loadPage: async () => page(1, [{ code: '510300' }], { pageCount: 1, total: 1, snapshotDate: '2026-02-30' }),
      normalizeRow: (row) => normalized(String(row.code), 'SZSE'),
    })).rejects.toThrow('invalid response snapshot date');
  });
  it('rejects malformed page metadata, over-capacity pages, and empty declared pages', async () => {
    await expect(collectOfficialEtfUniverse({
      exchange: 'SSE', pageSize: 2,
      loadPage: async () => page(1, [{ code: '510300' }], { total: 0, pageCount: 1 }),
      normalizeRow: (row) => normalized(String(row.code)),
    })).rejects.toThrow('invalid total in page metadata');

    await expect(collectOfficialEtfUniverse({
      exchange: 'SSE', pageSize: 2,
      loadPage: async () => page(1, [{ code: '510300' }, { code: '510050' }, { code: '159915' }], { pageCount: 1, total: 3 }),
      normalizeRow: (row) => normalized(String(row.code)),
    })).rejects.toThrow('page rows exceed pageSize');

    await expect(collectOfficialEtfUniverse({
      exchange: 'SSE', pageSize: 2,
      loadPage: async (pageNo) => pageNo === 1
        ? page(1, [{ code: '510300' }, { code: '510050' }], { pageCount: 2, total: 2 })
        : page(2, [] , { pageCount: 2, total: 2 }),
      normalizeRow: (row) => normalized(String(row.code)),
    })).rejects.toThrow('returned an empty page');
  });

  it('rejects a normalizer that returns a malformed ETF code', async () => {
    await expect(collectOfficialEtfUniverse({
      exchange: 'SSE', pageSize: 2,
      loadPage: async () => page(1, [{ code: 'bad' }], { pageCount: 1, total: 1 }),
      normalizeRow: () => normalized('bad'),
    })).rejects.toThrow('normalizer returned an invalid ETF code');
  });

});
