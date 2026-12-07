import type {
  OfficialEtfListing,
  OfficialEtfPage,
  OfficialEtfExchange,
} from './official-universe';

export type OfficialEtfPageLoader = (
  pageNo: number,
  pageSize: number,
) => Promise<OfficialEtfPage<Record<string, unknown>>>;

export type OfficialEtfRowNormalizer = (
  row: Record<string, unknown>,
  requestedAt: string | null,
  responseSnapshotDate: string | null,
) => OfficialEtfListing;

export interface OfficialEtfUniverseSnapshot {
  exchange: OfficialEtfExchange;
  requestedAt: string | null;
  responseSnapshotDate: string | null;
  pageSize: number;
  pageCount: number;
  total: number;
  rows: OfficialEtfListing[];
}

function assertPageEnvelope(page: OfficialEtfPage<Record<string, unknown>>, exchange: OfficialEtfExchange): void {
  for (const [value, label] of [
    [page.pageNo, 'pageNo'],
    [page.pageSize, 'pageSize'],
    [page.pageCount, 'pageCount'],
    [page.total, 'total'],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new Error(`${exchange} invalid ${label} in page metadata`);
    }
  }
  if (page.pageNo > page.pageCount) {
    throw new Error(`${exchange} pageNo exceeds pageCount`);
  }
  if (page.rows.length > page.pageSize) {
    throw new Error(`${exchange} page rows exceed pageSize`);
  }
  if (page.rows.length > page.total) {
    throw new Error(`${exchange} page rows exceed reported total`);
  }
}

function assertSnapshotDate(value: string | null, exchange: OfficialEtfExchange): void {
  if (value === null) return;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)
    || !Number.isFinite(date.getTime())
    || date.toISOString().slice(0, 10) !== value) {
    throw new Error(`${exchange} returned an invalid response snapshot date`);
  }
}

/**
 * Collect every page from one exchange response snapshot.
 *
 * The caller owns HTTP transport and must return parsed page metadata. This
 * helper rejects a moving page count/total/date, repeated page responses,
 * duplicate ETF codes, and incomplete page sets before exposing any rows.
 */
export async function collectOfficialEtfUniverse(input: {
  exchange: OfficialEtfExchange;
  pageSize: number;
  requestedAt?: string | null;
  loadPage: OfficialEtfPageLoader;
  normalizeRow: OfficialEtfRowNormalizer;
}): Promise<OfficialEtfUniverseSnapshot> {
  if (!Number.isInteger(input.pageSize) || input.pageSize < 1) {
    throw new Error('pageSize must be a positive integer');
  }

  const requestedAt = input.requestedAt ?? null;
  const first = await input.loadPage(1, input.pageSize);
  assertPageEnvelope(first, input.exchange);
  if (first.pageNo !== 1) throw new Error(`${input.exchange} expected page 1 but received page ${first.pageNo}`);
  if (first.pageSize !== input.pageSize) throw new Error(`${input.exchange} pageSize changed from request`);
  assertSnapshotDate(first.snapshotDate, input.exchange);

  const rows: OfficialEtfListing[] = [];
  const seen = new Set<string>();
  const appendPage = (page: OfficialEtfPage<Record<string, unknown>>, expectedPageNo: number) => {
    assertPageEnvelope(page, input.exchange);
    if (page.pageNo !== expectedPageNo) {
      throw new Error(`${input.exchange} expected page ${expectedPageNo} but received page ${page.pageNo}`);
    }
    if (page.pageSize !== first.pageSize
      || page.pageCount !== first.pageCount
      || page.total !== first.total) {
      throw new Error(`${input.exchange} pagination metadata changed at page ${expectedPageNo}`);
    }
    if (page.snapshotDate !== first.snapshotDate) {
      throw new Error(`${input.exchange} response snapshot date changed at page ${expectedPageNo}`);
    }
    if (page.rows.length === 0) {
      throw new Error(`${input.exchange} returned an empty page before reaching total ${first.total}`);
    }

    for (const raw of page.rows) {
      const normalized = input.normalizeRow(raw, requestedAt, page.snapshotDate);
      if (!/^\\d{6}$/.test(normalized.code)) {
        throw new Error(`${input.exchange} normalizer returned an invalid ETF code: ${normalized.code}`);
      }
      if (normalized.exchange !== input.exchange) {
        throw new Error(`${input.exchange} normalizer returned row for ${normalized.exchange}`);
      }
      if (seen.has(normalized.code)) {
        throw new Error(`${input.exchange} duplicate ETF code across pages: ${normalized.code}`);
      }
      seen.add(normalized.code);
      rows.push(normalized);
    }
  };

  appendPage(first, 1);
  for (let pageNo = 2; pageNo <= first.pageCount; pageNo += 1) {
    const page = await input.loadPage(pageNo, input.pageSize);
    appendPage(page, pageNo);
  }

  if (rows.length !== first.total) {
    throw new Error(`${input.exchange} incomplete ETF universe: received=${rows.length}, expected=${first.total}`);
  }

  return {
    exchange: input.exchange,
    requestedAt,
    responseSnapshotDate: first.snapshotDate,
    pageSize: first.pageSize,
    pageCount: first.pageCount,
    total: first.total,
    rows,
  };
}
