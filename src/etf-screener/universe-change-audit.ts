export type OfficialUniverseExchange = 'SSE' | 'SZSE';

export interface OfficialUniverseAuditRecord {
  code: string;
  exchange: OfficialUniverseExchange;
  shortName: string;
  fullName: string | null;
  categoryCode: string | null;
  categoryLabel: string | null;
  listingDate: string | null;
}

export interface OfficialUniverseAuditSnapshot {
  sourceKey: string;
  snapshotDate: string;
  rows: readonly OfficialUniverseAuditRecord[];
}

export interface OfficialUniverseFieldChange<T> {
  code: string;
  exchange: OfficialUniverseExchange;
  before: T;
  after: T;
}

export interface OfficialUniverseChangeAudit {
  sourceKey: string;
  previousSnapshotDate: string;
  currentSnapshotDate: string;
  added: OfficialUniverseAuditRecord[];
  missingFromLatest: OfficialUniverseAuditRecord[];
  renamed: Array<OfficialUniverseFieldChange<Pick<OfficialUniverseAuditRecord, 'shortName' | 'fullName'>>>;
  reclassified: Array<OfficialUniverseFieldChange<Pick<OfficialUniverseAuditRecord, 'categoryCode' | 'categoryLabel'>>>;
  listingDateChanged: Array<OfficialUniverseFieldChange<string | null>>;
}

/**
 * Compare two snapshots from the same official endpoint.
 *
 * Absence from the latest response is deliberately named missingFromLatest;
 * it is not evidence that an ETF has been delisted.
 */
export function auditOfficialUniverseChanges(
  previous: OfficialUniverseAuditSnapshot,
  current: OfficialUniverseAuditSnapshot,
): OfficialUniverseChangeAudit {
  if (!previous.sourceKey || previous.sourceKey !== current.sourceKey) {
    throw new Error('Official universe snapshots must use the same sourceKey');
  }
  if (!isIsoDate(previous.snapshotDate) || !isIsoDate(current.snapshotDate)) {
    throw new Error('Official universe snapshotDate must be YYYY-MM-DD');
  }
  if (current.snapshotDate <= previous.snapshotDate) {
    throw new Error('Current official universe snapshot must be newer');
  }

  const before = indexRows(previous.rows, 'previous');
  const after = indexRows(current.rows, 'current');
  const added: OfficialUniverseAuditRecord[] = [];
  const missingFromLatest: OfficialUniverseAuditRecord[] = [];
  const renamed: OfficialUniverseChangeAudit['renamed'] = [];
  const reclassified: OfficialUniverseChangeAudit['reclassified'] = [];
  const listingDateChanged: OfficialUniverseChangeAudit['listingDateChanged'] = [];

  for (const [code, row] of after) {
    const old = before.get(code);
    if (!old) {
      added.push(row);
      continue;
    }
    if (old.shortName !== row.shortName || old.fullName !== row.fullName) {
      renamed.push({
        code,
        exchange: row.exchange,
        before: { shortName: old.shortName, fullName: old.fullName },
        after: { shortName: row.shortName, fullName: row.fullName },
      });
    }
    if (old.categoryCode !== row.categoryCode || old.categoryLabel !== row.categoryLabel) {
      reclassified.push({
        code,
        exchange: row.exchange,
        before: { categoryCode: old.categoryCode, categoryLabel: old.categoryLabel },
        after: { categoryCode: row.categoryCode, categoryLabel: row.categoryLabel },
      });
    }
    if (old.listingDate !== row.listingDate) {
      listingDateChanged.push({
        code,
        exchange: row.exchange,
        before: old.listingDate,
        after: row.listingDate,
      });
    }
  }

  for (const [code, row] of before) {
    if (!after.has(code)) missingFromLatest.push(row);
  }

  const byCode = <T extends { code: string }>(a: T, b: T) => a.code.localeCompare(b.code);
  return {
    sourceKey: current.sourceKey,
    previousSnapshotDate: previous.snapshotDate,
    currentSnapshotDate: current.snapshotDate,
    added: added.sort(byCode),
    missingFromLatest: missingFromLatest.sort(byCode),
    renamed: renamed.sort(byCode),
    reclassified: reclassified.sort(byCode),
    listingDateChanged: listingDateChanged.sort(byCode),
  };
}

function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

function indexRows(
  rows: readonly OfficialUniverseAuditRecord[],
  label: string,
): Map<string, OfficialUniverseAuditRecord> {
  const indexed = new Map<string, OfficialUniverseAuditRecord>();
  for (const row of rows) {
    if (!/^\d{6}$/.test(row.code)) throw new Error(`Invalid ${label} ETF code: ${row.code}`);
    if (indexed.has(row.code)) throw new Error(`Duplicate ${label} ETF code: ${row.code}`);
    indexed.set(row.code, row);
  }
  return indexed;
}
