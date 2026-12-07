import {
  reconcileOfficialWithEastmoney,
  type EastmoneyReconciliationRow,
  type OfficialReconciliationRow,
  type OfficialEastmoneyReconciliation,
  type ReconciliationExchange,
} from './official-eastmoney-reconciliation';
import type { OfficialEtfListing } from './official-universe';

/** Shape emitted by scripts/etf-screener/fetch-universe.mjs. */
export interface EastmoneyUniverseRow {
  code: string;
  name: string;
  exchange: 'SH' | 'SZ';
}

export interface OfficialEastmoneyAdapterInput {
  officialRows: readonly OfficialEtfListing[];
  eastmoneyRows: readonly EastmoneyUniverseRow[];
  exchange: ReconciliationExchange;
  /** Explicit source snapshot dates; never infer a source date from the local clock. */
  officialSnapshotDate: string;
  eastmoneySnapshotDate: string;
}

/**
 * Adapt the existing normalized official listings and Eastmoney clist rows into
 * the field-labelled reconciliation contract. The caller must supply the
 * independently observed snapshot dates for both sources.
 */
export function reconcileOfficialAndEastmoneySnapshots(
  input: OfficialEastmoneyAdapterInput,
): OfficialEastmoneyReconciliation {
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
    {
      sourceKey: `${input.exchange}:FUND_LIST`,
      snapshotDate: input.officialSnapshotDate,
      rows: officialRows,
    },
    {
      sourceKey: 'EASTMONEY:clist',
      snapshotDate: input.eastmoneySnapshotDate,
      rows: eastmoneyRows,
    },
    input.exchange,
  );
}
