import type {
  EastmoneyReconciliationRow,
  ReconciliationSnapshot,
} from './official-eastmoney-reconciliation';

export interface EastmoneyUniverseSnapshotInput {
  source: 'eastmoney-clist';
  fetchedAt: string;
  rows: readonly {
    code: string;
    name: string;
    exchange: 'SH' | 'SZ';
  }[];
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * Adapt the existing Eastmoney clist universe to the official-reconciliation
 * contract. snapshotDate is deliberately caller-supplied: fetchedAt is a client
 * retrieval timestamp and must never be presented as the source's snapshot date.
 */
export function toEastmoneyReconciliationSnapshot(
  input: EastmoneyUniverseSnapshotInput,
  snapshotDate: string,
): ReconciliationSnapshot<EastmoneyReconciliationRow> {
  if (input.source !== 'eastmoney-clist') {
    throw new Error('Unsupported Eastmoney universe source');
  }
  if (!isCalendarDate(snapshotDate)) {
    throw new Error('snapshotDate must be a valid YYYY-MM-DD date');
  }
  if (!Number.isFinite(Date.parse(input.fetchedAt))) {
    throw new Error('fetchedAt must be a valid timestamp');
  }

  const seen = new Set<string>();
  const rows = input.rows.map((row) => {
    if (!/^\d{6}$/.test(row.code)) throw new Error(`Invalid Eastmoney ETF code: ${row.code}`);
    if (seen.has(row.code)) throw new Error(`Duplicate Eastmoney ETF code: ${row.code}`);
    if (!row.name.trim()) throw new Error(`Eastmoney ETF ${row.code} is missing a name`);
    seen.add(row.code);
    const exchange: EastmoneyReconciliationRow['exchange'] = row.exchange === 'SH' ? 'SSE' : row.exchange === 'SZ' ? 'SZSE' : invalidExchange(row.exchange);
    return {
      code: row.code,
      exchange,
      displayName: row.name.trim(),
    };
  });

  return {
    sourceKey: 'EASTMONEY:clist',
    snapshotDate,
    rows,
  };
}

function invalidExchange(value: never): never {
  throw new Error(`Invalid Eastmoney exchange: ${String(value)}`);
}
