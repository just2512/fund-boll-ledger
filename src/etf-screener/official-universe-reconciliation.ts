import { compareOfficialAndEastmoney, findCrossExchangeDuplicates } from './official-universe';
import type { OfficialEtfUniverseSnapshot } from './official-universe-fetch';
import type { EtfUniverseSnapshot } from './eastmoney-universe';

export interface UniverseCodeDifference {
  code: string;
  name: string;
  exchange: 'SSE' | 'SZSE' | 'SH' | 'SZ';
}

export interface OfficialUniverseReconciliation {
  official: {
    fetchedAt: string;
    sse: { total: number; pageSize: number; pageCount: number; requestedAt: string; snapshotDate: string | null };
    szse: { total: number; pageSize: number; pageCount: number; requestedAt: string; snapshotDate: string | null };
  };
  eastmoney: {
    requestedAt: string;
    fetchedAt: string;
    snapshotDate: null;
    total: number;
    pageSize: number;
    pageCount: number;
    endpoint: string;
  };
  commonCount: number;
  officialOnly: UniverseCodeDifference[];
  eastmoneyOnly: UniverseCodeDifference[];
  duplicateOfficialCodes: string[];
  duplicateEastmoneyCodes: string[];
  crossExchangeDuplicateCodes: string[];
}

/**
 * Compare the two complete source snapshots by six-digit code.
 * This is an evidence-only reconciliation: it never changes the runtime scan pool
 * and does not infer listing status from official-list membership.
 */
export function reconcileOfficialAndEastmoney(
  official: OfficialEtfUniverseSnapshot,
  eastmoney: EtfUniverseSnapshot,
): OfficialUniverseReconciliation {
  const officialRows = official.rows.map((row) => ({
    code: row.code,
    name: row.shortName,
    exchange: row.exchange,
  }));
  const eastmoneyRows = eastmoney.rows.map((row) => ({
    code: row.code,
    name: row.name,
    exchange: row.exchange,
  }));
  const diff = compareOfficialAndEastmoney(officialRows, eastmoneyRows);

  return {
    official: {
      fetchedAt: official.fetchedAt,
      sse: {
        total: official.sse.total,
        pageSize: official.sse.pageSize,
        pageCount: official.sse.pageCount,
        requestedAt: official.sse.requestedAt,
        snapshotDate: official.sse.snapshotDate,
      },
      szse: {
        total: official.szse.total,
        pageSize: official.szse.pageSize,
        pageCount: official.szse.pageCount,
        requestedAt: official.szse.requestedAt,
        snapshotDate: official.szse.snapshotDate,
      },
    },
    eastmoney: {
      requestedAt: eastmoney.requestedAt,
      fetchedAt: eastmoney.fetchedAt,
      snapshotDate: eastmoney.snapshotDate,
      total: eastmoney.total,
      pageSize: eastmoney.pageSize,
      pageCount: eastmoney.pageCount,
      endpoint: eastmoney.endpoint,
    },
    commonCount: diff.common.length,
    officialOnly: diff.officialOnly.map((row) => ({
      code: row.code, name: row.name ?? '', exchange: row.exchange,
    })),
    eastmoneyOnly: diff.eastmoneyOnly.map((row) => ({
      code: row.code, name: row.name ?? '', exchange: row.exchange,
    })),
    duplicateOfficialCodes: diff.duplicateOfficialCodes,
    duplicateEastmoneyCodes: diff.duplicateEastmoneyCodes,
    crossExchangeDuplicateCodes: findCrossExchangeDuplicates(official.rows),
  };
}
