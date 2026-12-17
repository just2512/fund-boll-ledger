import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeSzseEtfRow } from './official-universe';

interface OfficialNameEvidence {
  shortName: string;
  rowSampleKind: string;
  fullName: string;
  date: string;
  title: string;
  url: string;
  sourceField: string;
  sourceQuote: string;
}

interface OfficialNameChangeFixture {
  code: string;
  exchange: 'SZSE';
  changeType: string;
  before: OfficialNameEvidence;
  after: OfficialNameEvidence;
  currentOfficialRow: Record<string, unknown>;
  currentOfficialRowSource: {
    endpoint: string;
    requestParams: Record<string, string>;
    snapshotDate: string;
    page: number;
    recordCount: number;
  };
}

const fixture: OfficialNameChangeFixture = JSON.parse(readFileSync(
  new URL('./__fixtures__/p1-name-change/159193-szse-name-change.json', import.meta.url),
  'utf8',
));

// The row shell is the real 2026-12-17 SZSE official row. Only the name-bearing
// anchor text (and its name= query parameter) is replaced with the real
// pre-change short name documented by the 2026-05-06 official announcement.
function withOfficialShortName(row: Record<string, unknown>, shortName: string): Record<string, unknown> {
  const jjjcurl = String(row.jjjcurl);
  return {
    ...row,
    jjjcurl: jjjcurl
      .replace(/name=[^'&>]*/, `name=${shortName}`)
      .replace(/<u>[\s\S]*?<\/u>/, `<u>${shortName}</u>`),
  };
}

function normalize(row: Record<string, unknown>, responseSnapshotDate: string | null) {
  return normalizeSzseEtfRow(
    row,
    '2026-12-17T00:00:00.000Z',
    responseSnapshotDate,
    fixture.currentOfficialRowSource.requestParams,
  );
}

describe('official ETF name-change regression (P1 gate 5)', () => {
  it('uses a real same-code fund rename, not an abbreviation or encoding artifact', () => {
    expect(fixture.code).toBe('159193');
    expect(fixture.exchange).toBe('SZSE');
    expect(fixture.changeType).toBe('fund_name_change');
    expect(fixture.before.shortName).not.toBe(fixture.after.shortName);
    expect(fixture.before.fullName).not.toBe(fixture.after.fullName);
    expect(fixture.before.rowSampleKind).toContain('announcement');
    expect(fixture.after.rowSampleKind).toContain('official');

    for (const side of [fixture.before, fixture.after]) {
      expect(side.fullName.endsWith('交易型开放式指数证券投资基金')).toBe(true);
      expect(side.url).toMatch(/^https?:\/\//);
      expect(side.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(side.shortName).not.toMatch(/[<>&]|�/);
      expect(side.fullName).not.toMatch(/[<>&]|�/);
    }

    // The announcement changes the legal fund name, so this pair is not a
    // short-name vs expanded-name alias comparison within one point in time.
    expect(fixture.after.sourceQuote).toContain('变更为');
  });

  it('parses the post-change name from the real 2026-12-17 SZSE official row without fabricating status', () => {
    const listing = normalize(fixture.currentOfficialRow, fixture.currentOfficialRowSource.snapshotDate);

    expect(listing.code).toBe(fixture.code);
    expect(listing.exchange).toBe('SZSE');
    expect(listing.shortName).toBe(fixture.after.shortName);
    // The SZSE list carries no legal full name; normalize must not invent one.
    expect(listing.fullName).toBeNull();
    expect(listing.listingStatus).toBe('unknown');
    expect(listing.sourceEvidence.responseSnapshotDate).toBe('2026-12-17');
  });

  it('parses the documented pre-change name for the same code without fabricating status', () => {
    const listing = normalize(
      withOfficialShortName(fixture.currentOfficialRow, fixture.before.shortName),
      null,
    );

    expect(listing.code).toBe(fixture.code);
    expect(listing.shortName).toBe(fixture.before.shortName);
    expect(listing.fullName).toBeNull();
    expect(listing.listingStatus).toBe('unknown');
    // No list snapshot exists for the announcement date, so it must stay null.
    expect(listing.sourceEvidence.responseSnapshotDate).toBeNull();
  });

  it('keeps instrument identity stable across the rename while only names change', () => {
    const before = normalize(
      withOfficialShortName(fixture.currentOfficialRow, fixture.before.shortName),
      null,
    );
    const after = normalize(fixture.currentOfficialRow, fixture.currentOfficialRowSource.snapshotDate);

    expect(before.code).toBe(after.code);
    expect(before.exchange).toBe(after.exchange);
    expect(before.listingDate).toBe(after.listingDate);
    expect(before.categoryLabel).toBe(after.categoryLabel);
    expect(before.listingStatus).toBe(after.listingStatus);
    expect(before.shortName).not.toBe(after.shortName);
  });
});
