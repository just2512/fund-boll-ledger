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
  snapshotCaveat: string;
}

function loadFixture(name: string): OfficialNameChangeFixture {
  return JSON.parse(readFileSync(
    new URL(`./__fixtures__/p1-name-change/${name}`, import.meta.url),
    'utf8',
  ));
}

const fixtures: OfficialNameChangeFixture[] = [
  loadFixture('159193-szse-name-change.json'),
  loadFixture('159638-szse-name-change.json'),
];

// The row shell is the real current SZSE official row. Only the name-bearing
// anchor text (and its name= query parameter) is replaced with the real
// pre-change short name documented by the official announcement.
function withOfficialShortName(row: Record<string, unknown>, shortName: string): Record<string, unknown> {
  const jjjcurl = String(row.jjjcurl);
  return {
    ...row,
    jjjcurl: jjjcurl
      .replace(/name=[^'&>]*/, `name=${shortName}`)
      .replace(/<u>[\s\S]*?<\/u>/, `<u>${shortName}</u>`),
  };
}

function normalize(
  fixture: OfficialNameChangeFixture,
  row: Record<string, unknown>,
  responseSnapshotDate: string | null,
) {
  return normalizeSzseEtfRow(
    row,
    `${fixture.currentOfficialRowSource.snapshotDate}T00:00:00.000Z`,
    responseSnapshotDate,
    fixture.currentOfficialRowSource.requestParams,
  );
}

const squashWhitespace = (value: string) => value.replace(/\s+/g, '');

describe.each(fixtures.map((fixture) => [fixture.code, fixture] as const))(
  'official ETF name-change regression (P1 gate 5) [%s]',
  (_code, fixture) => {
    it('uses a real same-code fund rename, not an abbreviation or encoding artifact', () => {
      expect(fixture.code).toBe(_code);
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
      const squashedQuote = squashWhitespace(fixture.after.sourceQuote);
      expect(squashedQuote).toContain(squashWhitespace(fixture.before.shortName));
      expect(squashedQuote).toContain(squashWhitespace(fixture.after.shortName));
      expect(fixture.after.sourceQuote).toMatch(/变更为|变更后/);
    });

    it('parses the post-change name from the real current SZSE official row without fabricating status', () => {
      const listing = normalize(
        fixture,
        fixture.currentOfficialRow,
        fixture.currentOfficialRowSource.snapshotDate,
      );

      expect(listing.code).toBe(fixture.code);
      expect(listing.exchange).toBe('SZSE');
      expect(listing.shortName).toBe(fixture.after.shortName);
      // The SZSE list carries no legal full name; normalize must not invent one.
      expect(listing.fullName).toBeNull();
      expect(listing.listingStatus).toBe('unknown');
      expect(listing.sourceEvidence.responseSnapshotDate).toBe(fixture.currentOfficialRowSource.snapshotDate);
    });

    it('parses the documented pre-change name for the same code without fabricating status', () => {
      const listing = normalize(
        fixture,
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
        fixture,
        withOfficialShortName(fixture.currentOfficialRow, fixture.before.shortName),
        null,
      );
      const after = normalize(
        fixture,
        fixture.currentOfficialRow,
        fixture.currentOfficialRowSource.snapshotDate,
      );

      expect(before.code).toBe(after.code);
      expect(before.exchange).toBe(after.exchange);
      expect(before.listingDate).toBe(after.listingDate);
      expect(before.categoryLabel).toBe(after.categoryLabel);
      expect(before.listingStatus).toBe(after.listingStatus);
      expect(before.shortName).not.toBe(after.shortName);
    });
  },
);
