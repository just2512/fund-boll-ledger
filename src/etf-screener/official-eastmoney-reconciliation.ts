export type ReconciliationExchange = 'SSE' | 'SZSE';

export interface OfficialReconciliationRow {
  code: string;
  exchange: ReconciliationExchange;
  shortName: string;
  fullName: string | null;
  categoryCode: string | null;
  categoryLabel: string | null;
  listingDate: string | null;
  classificationSource: {
    field: 'subClass' | 'tzlb';
    value: string;
    referenceUrl: string;
  };
}

export interface EastmoneyReconciliationRow {
  code: string;
  exchange: ReconciliationExchange;
  displayName: string;
}

export interface ReconciliationSnapshot<T> {
  sourceKey: string;
  snapshotDate: string;
  rows: readonly T[];
}

export interface OfficialEastmoneyReconciliation {
  exchange: ReconciliationExchange;
  officialSourceKey: string;
  officialSnapshotDate: string;
  eastmoneySourceKey: string;
  eastmoneySnapshotDate: string;
  officialOnly: Array<OfficialReconciliationRow & { listingStatus: 'unknown' }>;
  eastmoneyOnly: Array<EastmoneyReconciliationRow & { listingStatus: 'unknown' }>;
  common: Array<{
    code: string;
    officialShortName: string;
    officialFullName: string | null;
    eastmoneyDisplayName: string;
    shortNameEqualsDisplayName: boolean;
    fullNameEqualsDisplayName: boolean | null;
    categoryCode: string | null;
    categoryLabel: string | null;
    listingDate: string | null;
    classificationSource: OfficialReconciliationRow['classificationSource'];
    listingStatus: 'unknown';
  }>;
}

/**
 * Reconcile one exchange's official ETF snapshot against the Eastmoney snapshot.
 * Name comparisons remain field-labelled observations: a short-name/display-name
 * difference is not promoted to a name conflict. Missing rows never imply delisting.
 */
export function reconcileOfficialWithEastmoney(
  official: ReconciliationSnapshot<OfficialReconciliationRow>,
  eastmoney: ReconciliationSnapshot<EastmoneyReconciliationRow>,
  exchange: ReconciliationExchange,
): OfficialEastmoneyReconciliation {
  validateSnapshot(official, 'official');
  validateSnapshot(eastmoney, 'Eastmoney');
  if (!official.sourceKey.startsWith(exchange + ':')) {
    throw new Error(`Official sourceKey must identify ${exchange}`);
  }

  const officialRows = indexRows(official.rows, exchange, 'official');
  const eastmoneyRows = indexRows(eastmoney.rows, exchange, 'Eastmoney');
  const officialOnly: OfficialEastmoneyReconciliation['officialOnly'] = [];
  const eastmoneyOnly: OfficialEastmoneyReconciliation['eastmoneyOnly'] = [];
  const common: OfficialEastmoneyReconciliation['common'] = [];

  for (const [code, row] of officialRows) {
    const peer = eastmoneyRows.get(code);
    if (!peer) {
      officialOnly.push({ ...row, listingStatus: 'unknown' });
      continue;
    }
    common.push({
      code,
      officialShortName: row.shortName,
      officialFullName: row.fullName,
      eastmoneyDisplayName: peer.displayName,
      shortNameEqualsDisplayName: row.shortName === peer.displayName,
      fullNameEqualsDisplayName: row.fullName === null ? null : row.fullName === peer.displayName,
      categoryCode: row.categoryCode,
      categoryLabel: row.categoryLabel,
      listingDate: row.listingDate,
      classificationSource: row.classificationSource,
      listingStatus: 'unknown',
    });
  }

  for (const [code, row] of eastmoneyRows) {
    if (!officialRows.has(code)) eastmoneyOnly.push({ ...row, listingStatus: 'unknown' });
  }

  const byCode = <T extends { code: string }>(a: T, b: T) => a.code.localeCompare(b.code);
  return {
    exchange,
    officialSourceKey: official.sourceKey,
    officialSnapshotDate: official.snapshotDate,
    eastmoneySourceKey: eastmoney.sourceKey,
    eastmoneySnapshotDate: eastmoney.snapshotDate,
    officialOnly: officialOnly.sort(byCode),
    eastmoneyOnly: eastmoneyOnly.sort(byCode),
    common: common.sort(byCode),
  };
}

function validateSnapshot<T>(snapshot: ReconciliationSnapshot<T>, label: string): void {
  if (!snapshot.sourceKey) throw new Error(`${label} sourceKey is required`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(snapshot.snapshotDate)
    || !Number.isFinite(Date.parse(`${snapshot.snapshotDate}T00:00:00Z`))
    || new Date(`${snapshot.snapshotDate}T00:00:00Z`).toISOString().slice(0, 10) !== snapshot.snapshotDate) {
    throw new Error(`${label} snapshotDate must be a valid YYYY-MM-DD date`);
  }
}

function indexRows<T extends { code: string; exchange: ReconciliationExchange }>(
  rows: readonly T[],
  exchange: ReconciliationExchange,
  label: string,
): Map<string, T> {
  const indexed = new Map<string, T>();
  for (const row of rows) {
    if (row.exchange !== exchange) throw new Error(`${label} row exchange does not match ${exchange}`);
    if (!/^\d{6}$/.test(row.code)) throw new Error(`Invalid ${label} ETF code: ${row.code}`);
    if (indexed.has(row.code)) throw new Error(`Duplicate ${label} ETF code: ${row.code}`);
    indexed.set(row.code, row);
  }
  return indexed;
}

import type { OfficialEtfListing } from './official-universe';

export interface EastmoneyUniverseRow {
  code: string;
  name: string;
  exchange: 'SH' | 'SZ';
}

/** 适配官方规范化名单与东方财富 clist；来源日期必须由调用方独立提供。 */
export function reconcileOfficialAndEastmoneySnapshots(input: {
  officialRows: readonly OfficialEtfListing[];
  eastmoneyRows: readonly EastmoneyUniverseRow[];
  exchange: ReconciliationExchange;
  officialSnapshotDate: string;
  eastmoneySnapshotDate: string;
}): OfficialEastmoneyReconciliation {
  const officialRows: OfficialReconciliationRow[] = input.officialRows
    .filter((row) => row.exchange === input.exchange)
    .map((row) => ({
      code: row.code,
      exchange: row.exchange,
      shortName: row.shortName,
      fullName: row.fullName,
      categoryCode: row.categoryCode,
      categoryLabel: row.categoryLabel,
      listingDate: row.listingDate,
      classificationSource: {
        field: row.classificationSource.field,
        value: row.classificationSource.value,
        referenceUrl: row.classificationSource.referenceUrl,
      },
    }));
  const eastmoneyRows: EastmoneyReconciliationRow[] = input.eastmoneyRows
    .filter((row) => (row.exchange === 'SH' ? 'SSE' : 'SZSE') === input.exchange)
    .map((row) => ({
      code: row.code,
      exchange: row.exchange === 'SH' ? 'SSE' : 'SZSE',
      displayName: row.name,
    }));
  return reconcileOfficialWithEastmoney(
    { sourceKey: `${input.exchange}:FUND_LIST`, snapshotDate: input.officialSnapshotDate, rows: officialRows },
    { sourceKey: 'EASTMONEY:clist', snapshotDate: input.eastmoneySnapshotDate, rows: eastmoneyRows },
    input.exchange,
  );
}
