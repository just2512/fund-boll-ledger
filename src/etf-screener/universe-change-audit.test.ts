import { describe, expect, it } from 'vitest';
import { auditOfficialUniverseChanges, type OfficialUniverseAuditRecord } from './universe-change-audit';

const row = (overrides: Partial<OfficialUniverseAuditRecord> = {}): OfficialUniverseAuditRecord => ({
  code: '510300',
  exchange: 'SSE',
  shortName: '沪深300ETF',
  fullName: '沪深300交易型开放式指数证券投资基金',
  categoryCode: '01',
  categoryLabel: null,
  listingDate: '2012-05-28',
  ...overrides,
});

const snapshot = (snapshotDate: string, rows: OfficialUniverseAuditRecord[]) => ({
  sourceKey: 'SSE:FUND_LIST',
  snapshotDate,
  rows,
});

describe('auditOfficialUniverseChanges', () => {
  it('tracks additions, missing rows, renames, reclassification and listing-date corrections', () => {
    const result = auditOfficialUniverseChanges(
      snapshot('2026-12-05', [
        row(),
        row({ code: '510500', shortName: '中证500ETF' }),
        row({ code: '510050', shortName: '上证50ETF' }),
      ]),
      snapshot('2026-12-06', [
        row({ shortName: '沪深300ETF华泰柏瑞', categoryCode: '33', categoryLabel: '跨境ETF', listingDate: '2012-05-29' }),
        row({ code: '510500', shortName: '中证500ETF' }),
        row({ code: '159915', exchange: 'SZSE', shortName: '创业板ETF', fullName: null, categoryCode: null, categoryLabel: '股票基金', listingDate: '2011-12-09' }),
      ]),
    );

    expect(result.added.map((item) => item.code)).toEqual(['159915']);
    expect(result.missingFromLatest.map((item) => item.code)).toEqual(['510050']);
    expect(result.renamed.map((item) => item.code)).toEqual(['510300']);
    expect(result.reclassified.map((item) => item.code)).toEqual(['510300']);
    expect(result.listingDateChanged).toEqual([{
      code: '510300',
      exchange: 'SSE',
      before: '2012-05-28',
      after: '2012-05-29',
    }]);
    expect(result).not.toHaveProperty('delisted');
  });

  it('does not infer delisting from absence in the latest list', () => {
    const result = auditOfficialUniverseChanges(
      snapshot('2026-12-05', [row()]),
      snapshot('2026-12-06', []),
    );
    expect(result.missingFromLatest).toEqual([row()]);
    expect(result.missingFromLatest[0]).not.toHaveProperty('instrumentStatus');
  });

  it('preserves unknown category values as metadata changes without guessing a normalized class', () => {
    const before = row({ categoryCode: '33', categoryLabel: null });
    const after = row({ categoryCode: '33', categoryLabel: '待核验分类' });
    const result = auditOfficialUniverseChanges(
      snapshot('2026-12-05', [before]),
      snapshot('2026-12-06', [after]),
    );
    expect(result.reclassified[0]).toMatchObject({
      before: { categoryCode: '33', categoryLabel: null },
      after: { categoryCode: '33', categoryLabel: '待核验分类' },
    });
  });

  it('rejects cross-source, non-increasing-date and duplicate-code comparisons', () => {
    expect(() => auditOfficialUniverseChanges(
      snapshot('2026-12-05', [row()]),
      { ...snapshot('2026-12-06', [row()]), sourceKey: 'SZSE:1000_lf' },
    )).toThrow('same sourceKey');
    expect(() => auditOfficialUniverseChanges(
      snapshot('2026-12-06', [row()]),
      snapshot('2026-12-06', [row()]),
    )).toThrow('must be newer');
    expect(() => auditOfficialUniverseChanges(
      snapshot('2026-12-05', [row(), row()]),
      snapshot('2026-12-06', [row()]),
    )).toThrow('Duplicate previous ETF code');
  });

  it('rejects malformed dates and codes', () => {
    expect(() => auditOfficialUniverseChanges(
      snapshot('2026-02-30', [row()]),
      snapshot('2026-03-01', [row()]),
    )).toThrow('snapshotDate');
    expect(() => auditOfficialUniverseChanges(
      snapshot('2026-12-05', [row({ code: 'bad' })]),
      snapshot('2026-12-06', []),
    )).toThrow('Invalid previous ETF code');
  });
});
