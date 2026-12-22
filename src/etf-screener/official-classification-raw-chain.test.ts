import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  SSE_ETF_QUERY,
  SZSE_ETF_QUERY,
  normalizeSseEtfRow,
  normalizeSzseEtfRow,
  parseSseEtfPage,
  parseSzseEtfPage,
  type OfficialEtfListing,
} from './official-universe';
import { classifyOfficialEtfListing, resolveOfficialEtfClassification } from './official-classification';
import { mapOfficialEtfListingsToScanUniverse } from './official-scan-universe';

const EVIDENCE_DIR = new URL('../../docs/evidence/p1-classification-chain-20261222/', import.meta.url);

interface ManifestEntry {
  file: string;
  url: string;
  params: Record<string, string>;
  requestedAt: string | null;
  receivedAt: string | null;
  httpStatus: string | null;
  headers: { statusLine?: string; date?: string | null; contentType?: string | null };
  bytes: number;
  sha256: string | null;
  parsed?: Record<string, unknown>;
}

interface Manifest {
  capturedDate: string;
  sse: ManifestEntry[];
  szse: ManifestEntry[];
  sseScript: { file: string; url: string; httpStatus: string; bytes: number; sha256: string };
  sseOriginal20261217: {
    file: string;
    claimedSha256: string;
    actualSha256: string;
    match: boolean;
    bytes: number;
    parsed: { callback: string; total: number; pageCount: number; rowCount: number; subClassCounts: Record<string, number> };
  };
  szseOriginal20261217: {
    snapshotDate: string;
    totalRows: number;
    pageCount: number;
    tzlbCounts: Record<string, number>;
    pages: Array<{
      file: string;
      bytes: number;
      sha256: string;
      fixtureAttestedSha256: string | null;
      fixtureAttestationMatch: boolean | null;
      parsed: { pageno: number; pagesize: number; pagecount: number; recordcount: number; subname: string; rowCount: number };
    }>;
  };
  liveCaptureGaps: Array<{ pages: number[]; status: string; reason: string }>;
  original20261217Verification: Array<{ file: string; claimedSha256: string; actualSha256: string | null; match: boolean }>;
}

function readEvidence(rel: string): Buffer {
  return readFileSync(new URL(rel, EVIDENCE_DIR));
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

const manifest = JSON.parse(readEvidence('manifest.json').toString('utf8')) as Manifest;

function sseEntry(name: string): ManifestEntry {
  const entry = manifest.sse.find((item) => item.file === `sse/${name}`);
  if (!entry) throw new Error(`Missing SSE evidence entry: ${name}`);
  return entry;
}

function sseRaw(name: string): { entry: ManifestEntry; text: string } {
  const entry = sseEntry(name);
  expect(entry.httpStatus).toBe('200');
  const bytes = readEvidence(entry.file);
  expect(sha256(bytes)).toBe(entry.sha256);
  return { entry, text: bytes.toString('utf8') };
}

function szseCapturedPages(): Array<{ entry: ManifestEntry; payload: unknown }> {
  return manifest.szse
    .filter((entry) => entry.httpStatus === '200' && entry.bytes > 0)
    .map((entry) => {
      const bytes = readEvidence(entry.file);
      expect(sha256(bytes)).toBe(entry.sha256);
      return { entry, payload: JSON.parse(bytes.toString('utf8')) as unknown };
    });
}

function rawEnvelopeSse(rows: readonly Record<string, unknown>[]): string {
  return `jsonpCallback(${JSON.stringify({
    pageHelp: { pageNo: 1, pageSize: rows.length, pageCount: 1, total: rows.length, data: rows },
  })})`;
}

function rawEnvelopeSzse(rows: readonly Record<string, unknown>[]): unknown {
  return [{
    metadata: {
      pageno: 1,
      pagesize: rows.length,
      pagecount: 1,
      recordcount: rows.length,
      subname: '2026-12-22',
    },
    data: rows,
  }];
}

function runSseRawChain(
  rows: readonly Record<string, unknown>[],
  requestParams: Readonly<Record<string, string>> = SSE_ETF_QUERY,
): OfficialEtfListing[] {
  const page = parseSseEtfPage(rawEnvelopeSse(rows), 'jsonpCallback');
  return page.rows.map((raw, index) => {
    const listing = normalizeSseEtfRow(raw, '2026-12-22T00:00:00.000Z', requestParams);
    // The listing must retain the parsed raw row, not a hand-built replacement.
    expect(listing.raw).toBe(page.rows[index]);
    return listing;
  });
}

function runSzseRawChain(rows: readonly Record<string, unknown>[]): OfficialEtfListing[] {
  const page = parseSzseEtfPage(rawEnvelopeSzse(rows));
  return page.rows.map((raw, index) => {
    const listing = normalizeSzseEtfRow(raw, '2026-12-22T00:00:00.000Z', page.snapshotDate, SZSE_ETF_QUERY);
    expect(listing.raw).toBe(page.rows[index]);
    return listing;
  });
}

describe('P1 classification chain: sealed raw exchange evidence', () => {
  it('verifies the 2026-12-22 live capture provenance and hashes', () => {
    expect(manifest.capturedDate).toBe('2026-12-22');
    expect(manifest.sse.map((entry) => entry.file).sort()).toEqual([
      'sse/fund_list_currency_05.json',
      'sse/fund_list_default.json',
    ]);
    for (const entry of [...manifest.sse, ...manifest.szse]) {
      expect(entry.url).toMatch(/^https:\/\/(query\.sse\.com\.cn|fund\.szse\.cn)\//);
      expect(entry.requestedAt).toMatch(/^2026-12-22T/);
      expect(entry.receivedAt).toMatch(/^2026-12-22T/);
    }
    for (const entry of [...manifest.sse, ...szseCapturedPages().map((page) => page.entry)]) {
      expect(entry.httpStatus).toBe('200');
      expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(entry.bytes).toBeGreaterThan(0);
      expect(entry.headers.statusLine).toMatch(/^HTTP\/1\.1 200/);
      expect(entry.headers.date).toMatch(/^Tue, 22 Dec 2026/);
    }
    // The earlier 2026-12-17 raw files referenced by p1-classification fixtures are still on disk and match.
    expect(manifest.original20261217Verification).toHaveLength(5);
    expect(manifest.original20261217Verification.every((item) => item.match)).toBe(true);
    expect(manifest.sseOriginal20261217.match).toBe(true);
    expect(manifest.sseOriginal20261217.actualSha256).toBe(manifest.sseOriginal20261217.claimedSha256);
    expect(sha256(readEvidence(manifest.sseOriginal20261217.file))).toBe(manifest.sseOriginal20261217.actualSha256);
    expect(manifest.szseOriginal20261217.pages).toHaveLength(40);
    for (const page of manifest.szseOriginal20261217.pages) {
      expect(sha256(readEvidence(page.file))).toBe(page.sha256);
      if (page.fixtureAttestedSha256) {
        expect(page.fixtureAttestationMatch).toBe(true);
        expect(page.sha256).toBe(page.fixtureAttestedSha256);
      }
    }
    // Live 2026-12-22 SZSE capture is honestly marked incomplete for pages 36-40 (source rate limit).
    expect(manifest.liveCaptureGaps).toHaveLength(1);
    expect(manifest.liveCaptureGaps[0]).toMatchObject({ pages: [36, 37, 38, 39, 40], status: 'MISSING' });
  });

  it('pins the official SSE classification script labels used by the mapping', () => {
    const scriptEntry = manifest.sseScript;
    expect(scriptEntry.httpStatus).toBe('200');
    expect(scriptEntry.url).toBe('https://www.sse.com.cn/xhtml/home/2021public/querySearch/search_fund_2021.js');
    const bytes = readEvidence(scriptEntry.file);
    expect(bytes.length).toBe(scriptEntry.bytes);
    expect(sha256(bytes)).toBe(scriptEntry.sha256);
    const text = bytes.toString('utf8');
    for (const label of [
      '单市场股票（沪）ETF',
      '单市场债券（沪）ETF',
      '跨市场股票（沪深京）ETF',
      '跨境ETF',
      '交易型货币基金',
      '黄金ETF',
      '跨市场股票（沪深港京）ETF',
      '跨市场债券（沪深）ETF',
      '多市场跨境ETF（日内回转）',
      '多市场跨境ETF（非日内回转）',
      '跨市场债券（银行间）ETF',
      '现金申赎类债券ETF',
      '商品期货ETF',
    ]) {
      expect(text).toContain(label);
    }
  });

  it('runs the full SSE chain over the complete 2026-12-17 945-row raw snapshot', () => {
    const rawText = readEvidence(manifest.sseOriginal20261217.file).toString('utf8');
    const page = parseSseEtfPage(rawText, 'jsonpCB');
    expect(page.total).toBe(945);
    expect(page.pageCount).toBe(1);
    expect(page.rows).toHaveLength(945);
    const counts: Record<string, number> = {};
    for (const raw of page.rows) {
      const listing = normalizeSseEtfRow(raw, null, SSE_ETF_QUERY);
      expect(listing.raw).toBe(raw);
      expect(listing.classificationSource.value).toBe(String(raw.subClass));
      const resolved = resolveOfficialEtfClassification('SSE', String(raw.subClass), null);
      expect(classifyOfficialEtfListing(listing)).toEqual(resolved);
      counts[String(raw.subClass)] = (counts[String(raw.subClass)] ?? 0) + 1;
    }
    expect(counts).toEqual(manifest.sseOriginal20261217.parsed.subClassCounts);
    expect(counts).toMatchObject({ '01': 53, '03': 535, '08': 32, '33': 130, '37': 4 });
    // 2026-12-17 contains no 04/05/07 rows, so those remain covered by field-level evidence.
    expect((counts['04'] ?? 0) + (counts['05'] ?? 0) + (counts['07'] ?? 0)).toBe(0);
  });

  it('runs the full SZSE chain over the complete 2026-12-17 40-page raw snapshot', () => {
    const listings: OfficialEtfListing[] = [];
    const labels: Record<string, number> = {};
    const seenCodes = new Set<string>();
    for (const entry of manifest.szseOriginal20261217.pages) {
      const payload = JSON.parse(readEvidence(entry.file).toString('utf8')) as unknown;
      const page = parseSzseEtfPage(payload);
      expect(page.pageNo).toBe(entry.parsed.pageno);
      expect(page.pageSize).toBe(20);
      expect(page.pageCount).toBe(40);
      expect(page.total).toBe(784);
      expect(page.snapshotDate).toBe('2026-12-17');
      expect(page.rows).toHaveLength(entry.parsed.rowCount);
      for (const raw of page.rows) {
        const listing = normalizeSzseEtfRow(
          raw,
          '2026-12-17T00:00:00.000Z',
          page.snapshotDate,
          { ...SZSE_ETF_QUERY, PAGENO: String(entry.parsed.pageno) },
        );
        expect(listing.raw).toBe(raw);
        expect(seenCodes.has(listing.code)).toBe(false);
        seenCodes.add(listing.code);
        expect(listing.classificationSource.value).toBe(String(raw.tzlb));
        expect(classifyOfficialEtfListing(listing)).toEqual(
          resolveOfficialEtfClassification('SZSE', null, String(raw.tzlb)),
        );
        labels[String(raw.tzlb)] = (labels[String(raw.tzlb)] ?? 0) + 1;
        listings.push(listing);
      }
    }
    expect(listings).toHaveLength(784);
    expect(seenCodes.size).toBe(784);
    expect(labels).toEqual(manifest.szseOriginal20261217.tzlbCounts);
    expect(new Set(Object.keys(labels))).toEqual(new Set(['其它基金', '债券基金', '股票基金', '货币市场基金']));
    const mappedDefault = mapOfficialEtfListingsToScanUniverse(listings, {}, { index: {}, fund: {} });
    expect(mappedDefault).toHaveLength(781); // 784 minus the 3 money-market rows
    expect(mappedDefault.every((item) => item.exchange === 'SZ')).toBe(true);
    const mappedAll = mapOfficialEtfListingsToScanUniverse(listings, { includeCurrencyEtfs: true }, { index: {}, fund: {} });
    expect(mappedAll).toHaveLength(784);
  });

  it('runs the full SSE chain over the real 2026-12-22 default FUND_LIST response', () => {
    const { entry, text } = sseRaw('fund_list_default.json');
    expect(entry.params).toEqual({
      sqlId: 'FUND_LIST',
      fundType: '00',
      subClass: '01,02,03,04,06,08,09,31,32,33,34,35,36,37,38',
      jsonCallBack: 'jsonpCallback',
      'pageHelp.pageSize': '25',
      'pageHelp.pageNo': '1',
    });

    const page = parseSseEtfPage(text, 'jsonpCallback');
    expect(page.total).toBe(948);
    expect(page.pageCount).toBe(1);
    expect(page.rows).toHaveLength(948);
    expect(page.snapshotDate).toBeNull();

    const subClassCounts: Record<string, number> = {};
    const listings: OfficialEtfListing[] = [];
    for (const raw of page.rows) {
      const listing = normalizeSseEtfRow(raw, entry.requestedAt, entry.params);
      expect(listing.raw).toBe(raw);
      expect(listing.exchange).toBe('SSE');
      expect(listing.categoryCode).toBe(raw.subClass);
      expect(listing.categoryLabel).toBeNull();
      expect(listing.classificationSource).toEqual({
        exchange: 'SSE',
        field: 'subClass',
        value: String(raw.subClass),
        referenceUrl: 'https://www.sse.com.cn/xhtml/home/2021public/querySearch/search_fund_2021.js',
      });
      const resolved = resolveOfficialEtfClassification('SSE', String(raw.subClass), null);
      expect(classifyOfficialEtfListing(listing)).toEqual(resolved);
      expect({ assetClass: listing.assetClass, marketScope: listing.marketScope }).toEqual({
        assetClass: resolved.assetClass,
        marketScope: resolved.marketScope,
      });
      expect(listing.listingStatus).toBe('unknown');
      expect(listing.currencyCategory).toBe('unknown');
      expect(listing.sourceEvidence).toEqual({
        endpoint: 'https://query.sse.com.cn/commonSoaQuery.do',
        queryId: 'FUND_LIST',
        requestParams: entry.params,
        requestedAt: entry.requestedAt,
        responseSnapshotDate: null,
      });
      const subClass = String(raw.subClass);
      subClassCounts[subClass] = (subClassCounts[subClass] ?? 0) + 1;
      listings.push(listing);
    }
    expect(subClassCounts).toEqual({
      '01': 53, '02': 22, '03': 535, '06': 8, '08': 32,
      '09': 128, '31': 28, '32': 8, '33': 130, '37': 4,
    });

    // Confirmed live categories: classification comes from subClass, then flows into the scan universe.
    const expectedBySubClass: Record<string, { assetClass: string; marketScope: string }> = {
      '01': { assetClass: 'stock', marketScope: 'domestic' },
      '02': { assetClass: 'bond', marketScope: 'domestic' },
      '03': { assetClass: 'stock', marketScope: 'domestic' },
      '06': { assetClass: 'commodity', marketScope: 'unknown' },
      '08': { assetClass: 'stock', marketScope: 'cross_border' },
      '09': { assetClass: 'stock', marketScope: 'domestic' },
      '31': { assetClass: 'stock', marketScope: 'domestic' },
      '32': { assetClass: 'bond', marketScope: 'domestic' },
      '33': { assetClass: 'unknown', marketScope: 'cross_border' },
      '37': { assetClass: 'bond', marketScope: 'unknown' },
    };
    const mapped = mapOfficialEtfListingsToScanUniverse(listings, {}, { index: {}, fund: {} });
    expect(mapped).toHaveLength(948);
    for (const [subClass, expected] of Object.entries(expectedBySubClass)) {
      const sample = listings.find((listing) => listing.categoryCode === subClass);
      expect(sample, `live row for subClass ${subClass}`).toBeDefined();
      expect(sample).toMatchObject(expected);
      const mappedSample = mapped.find((item) => item.code === sample?.code);
      expect(mappedSample).toMatchObject({
        code: sample?.code,
        exchange: 'SH',
        ...expected,
        instrumentStatus: 'unknown',
        classificationSource: {
          exchange: 'SSE',
          field: 'subClass',
          value: subClass,
        },
      });
    }
    expect(mapped.find((item) => item.code === '581000')).toBeDefined();
    expect(listings.find((listing) => listing.code === '581000')?.etfStyle).toBe('active');
    expect(listings.find((listing) => listing.code === '510300')?.etfStyle).toBe('passive');
  });

  it('runs the full SSE chain over the real 2026-12-22 currency opt-in (subClass=05) response', () => {
    const { entry, text } = sseRaw('fund_list_currency_05.json');
    expect(entry.params).toEqual({
      sqlId: 'FUND_LIST',
      fundType: '00',
      subClass: '05',
      jsonCallBack: 'jsonpCallback',
      'pageHelp.pageSize': '25',
      'pageHelp.pageNo': '1',
    });
    const page = parseSseEtfPage(text, 'jsonpCallback');
    expect(page.total).toBe(24);
    expect(page.rows).toHaveLength(24);
    expect(page.rows.every((row) => row.subClass === '05')).toBe(true);

    const listings = page.rows.map((raw) => normalizeSseEtfRow(raw, entry.requestedAt, entry.params));
    for (const listing of listings) {
      expect(listing).toMatchObject({
        exchange: 'SSE',
        categoryCode: '05',
        assetClass: 'money',
        marketScope: 'unknown',
        currencyCategory: 'money_market',
        classificationSource: { exchange: 'SSE', field: 'subClass', value: '05' },
      });
      expect(classifyOfficialEtfListing(listing)).toEqual(resolveOfficialEtfClassification('SSE', '05', null));
    }
    // Money-market rows are excluded from the default scan universe and included only on explicit opt-in.
    expect(mapOfficialEtfListingsToScanUniverse(listings, {}, { index: {}, fund: {} })).toHaveLength(0);
    const included = mapOfficialEtfListingsToScanUniverse(listings, { includeCurrencyEtfs: true }, { index: {}, fund: {} });
    expect(included).toHaveLength(24);
    expect(included.every((item) => item.exchange === 'SH' && item.assetClass === 'money')).toBe(true);
  });

  it('runs the full SSE chain over field-level raw rows for subClass 04/05/07 (0 live rows on 2026-12-22)', () => {
    const fieldLevel = JSON.parse(
      readFileSync(new URL('./__fixtures__/p1-classification/field-level-rows.json', import.meta.url), 'utf8'),
    ) as {
      officialSource: { scriptUrl: string };
      rows: Array<{ officialFieldValue: string; officialLabel: string; rowSampleKind: string; raw: Record<string, unknown> }>;
    };
    expect(fieldLevel.officialSource.scriptUrl).toBe(
      'https://www.sse.com.cn/xhtml/home/2021public/querySearch/search_fund_2021.js',
    );
    expect(fieldLevel.rows.map((row) => row.officialFieldValue)).toEqual(['04', '05', '07']);
    expect(fieldLevel.rows.map((row) => row.officialLabel)).toEqual(['跨境ETF', '交易型货币基金', '交易型货币基金']);
    expect(fieldLevel.rows.every((row) => row.rowSampleKind === 'field-level-constructed')).toBe(true);

    const [sub04, sub05, sub07] = fieldLevel.rows.map(({ raw }) => runSseRawChain([raw])[0]);
    expect(sub04).toMatchObject({
      code: '000004',
      categoryCode: '04',
      assetClass: 'unknown',
      marketScope: 'cross_border',
      currencyCategory: 'unknown',
      classificationSource: { exchange: 'SSE', field: 'subClass', value: '04' },
    });
    expect(sub05).toMatchObject({
      code: '000005',
      categoryCode: '05',
      assetClass: 'money',
      marketScope: 'unknown',
      currencyCategory: 'money_market',
      classificationSource: { exchange: 'SSE', field: 'subClass', value: '05' },
    });
    expect(sub07).toMatchObject({
      code: '000007',
      categoryCode: '07',
      assetClass: 'money',
      marketScope: 'unknown',
      currencyCategory: 'money_market',
      classificationSource: { exchange: 'SSE', field: 'subClass', value: '07' },
    });
    for (const listing of [sub04, sub05, sub07]) {
      expect(classifyOfficialEtfListing(listing)).toEqual(
        resolveOfficialEtfClassification('SSE', String(listing.categoryCode), null),
      );
      expect(listing.listingStatus).toBe('unknown');
    }
    expect(mapOfficialEtfListingsToScanUniverse([sub04], {}, { index: {}, fund: {} })).toHaveLength(1);
    expect(mapOfficialEtfListingsToScanUniverse([sub04], {}, { index: {}, fund: {} })[0]).toMatchObject({
      code: '000004',
      exchange: 'SH',
      assetClass: 'unknown',
      marketScope: 'cross_border',
    });
    expect(mapOfficialEtfListingsToScanUniverse([sub05, sub07], {}, { index: {}, fund: {} })).toHaveLength(0);
    expect(
      mapOfficialEtfListingsToScanUniverse([sub05, sub07], { includeCurrencyEtfs: true }, { index: {}, fund: {} })
        .map((item) => item.code),
    ).toEqual(['000005', '000007']);
  });

  it('runs the full SSE chain over real rows mutated to unmapped subClass and missing subClass', () => {
    const { text } = sseRaw('fund_list_default.json');
    const basePage = parseSseEtfPage(text, 'jsonpCallback');
    const carrier = basePage.rows.find((row) => row.fundCode === '510300');
    if (!carrier) throw new Error('Missing 510300 carrier row');

    const unmappedRaw = { ...carrier, fundCode: '519999', subClass: '99' };
    const [unmapped] = runSseRawChain([unmappedRaw]);
    expect(unmapped).toMatchObject({
      exchange: 'SSE',
      code: '519999',
      categoryCode: '99',
      assetClass: 'unknown',
      marketScope: 'unknown',
      currencyCategory: 'unknown',
      classificationSource: { exchange: 'SSE', field: 'subClass', value: '99' },
    });
    expect(classifyOfficialEtfListing(unmapped)).toEqual(resolveOfficialEtfClassification('SSE', '99', null));
    const unmappedMapped = mapOfficialEtfListingsToScanUniverse([unmapped], {}, { index: {}, fund: {} });
    expect(unmappedMapped).toHaveLength(1);
    expect(unmappedMapped[0]).toMatchObject({
      code: '519999',
      exchange: 'SH',
      assetClass: 'unknown',
      marketScope: 'unknown',
      classificationSource: { exchange: 'SSE', field: 'subClass', value: '99' },
    });

    const missingRaw: Record<string, unknown> = { ...carrier, fundCode: '519998' };
    delete missingRaw.subClass;
    const [missing] = runSseRawChain([missingRaw]);
    expect(missing).toMatchObject({
      code: '519998',
      categoryCode: null,
      assetClass: 'unknown',
      marketScope: 'unknown',
      currencyCategory: 'unknown',
      classificationSource: { exchange: 'SSE', field: 'subClass', value: '' },
    });
    expect(mapOfficialEtfListingsToScanUniverse([missing], {}, { index: {}, fund: {} })).toHaveLength(1);
  });

  it('runs the full SZSE chain over the real 2026-12-22 1000_lf pages', () => {
    const pages = szseCapturedPages();
    expect(pages.length).toBeGreaterThanOrEqual(35);
    const allListings: OfficialEtfListing[] = [];
    const labelsSeen = new Set<string>();

    for (const { entry, payload } of pages) {
      const page = parseSzseEtfPage(payload);
      const expectedPageNo = Number(entry.params.PAGENO);
      expect(page.pageNo).toBe(expectedPageNo);
      expect(page.pageSize).toBe(20);
      expect(page.pageCount).toBe(40);
      expect(page.total).toBe(783);
      expect(page.snapshotDate).toBe('2026-12-22');
      expect(page.rows).toHaveLength(expectedPageNo === 40 ? 3 : 20);
      for (const raw of page.rows) {
        const listing = normalizeSzseEtfRow(raw, entry.requestedAt, page.snapshotDate, entry.params);
        expect(listing.raw).toBe(raw);
        expect(listing.sourceEvidence).toEqual({
          endpoint: 'https://fund.szse.cn/api/report/ShowReport/data',
          queryId: 'CATALOGID=1000_lf',
          requestParams: entry.params,
          requestedAt: entry.requestedAt,
          responseSnapshotDate: '2026-12-22',
        });
        expect(listing.exchange).toBe('SZSE');
        expect(listing.categoryCode).toBeNull();
        expect(listing.categoryLabel).toBe(raw.tzlb);
        expect(listing.marketScope).toBe('unknown');
        expect(listing.etfStyle).toBe('unknown');
        expect(listing.classificationSource).toEqual({
          exchange: 'SZSE',
          field: 'tzlb',
          value: String(raw.tzlb),
          referenceUrl: 'https://fund.szse.cn/api/report/ShowReport/data',
        });
        expect(classifyOfficialEtfListing(listing)).toEqual(
          resolveOfficialEtfClassification('SZSE', null, String(raw.tzlb)),
        );
        expect(listing.listingStatus).toBe('unknown');
        expect(listing.currencyCategory).toBe(raw.tzlb === '货币市场基金' ? 'money_market' : 'unknown');
        labelsSeen.add(String(raw.tzlb));
        allListings.push(listing);
      }
    }

    expect(labelsSeen).toEqual(new Set(['股票基金', '债券基金', '货币市场基金', '其它基金']));
    const expectedByLabel: Record<string, string> = {
      股票基金: 'stock',
      债券基金: 'bond',
      货币市场基金: 'money',
      其它基金: 'other',
    };
    for (const [label, assetClass] of Object.entries(expectedByLabel)) {
      const sample = allListings.find((listing) => listing.categoryLabel === label);
      expect(sample, `live row for tzlb ${label}`).toBeDefined();
      expect(sample?.assetClass).toBe(assetClass);
      expect(sample?.marketScope).toBe('unknown');
    }

    const defaultMapped = mapOfficialEtfListingsToScanUniverse(allListings, {}, { index: {}, fund: {} });
    const moneyListings = allListings.filter((listing) => listing.currencyCategory === 'money_market');
    expect(moneyListings.length).toBeGreaterThan(0);
    expect(defaultMapped).toHaveLength(allListings.length - moneyListings.length);
    expect(defaultMapped.every((item) => item.exchange === 'SZ' && item.instrumentStatus === 'unknown')).toBe(true);
    expect(defaultMapped.some((item) => item.assetClass === 'money')).toBe(false);
    const included = mapOfficialEtfListingsToScanUniverse(
      allListings,
      { includeCurrencyEtfs: true },
      { index: {}, fund: {} },
    );
    expect(included).toHaveLength(allListings.length);
    expect(included.filter((item) => item.assetClass === 'money')).toHaveLength(moneyListings.length);
  });

  it('runs the full SZSE chain over official unmapped tzlb option and missing tzlb', () => {
    const fieldLevel = JSON.parse(
      readFileSync(new URL('./__fixtures__/p1-classification/field-level-rows.json', import.meta.url), 'utf8'),
    ) as { szseOfficialFieldOption: { carrierRow: Record<string, unknown> } };
    const carrier = fieldLevel.szseOfficialFieldOption.carrierRow;

    const unmappedRaw = { ...carrier, tzlb: '混合基金' };
    const [unmapped] = runSzseRawChain([unmappedRaw]);
    expect(unmapped).toMatchObject({
      exchange: 'SZSE',
      code: '158000',
      categoryCode: null,
      categoryLabel: '混合基金',
      assetClass: 'unknown',
      marketScope: 'unknown',
      currencyCategory: 'unknown',
      classificationSource: { exchange: 'SZSE', field: 'tzlb', value: '混合基金' },
    });
    expect(classifyOfficialEtfListing(unmapped)).toEqual(resolveOfficialEtfClassification('SZSE', null, '混合基金'));
    const unmappedMapped = mapOfficialEtfListingsToScanUniverse([unmapped], {}, { index: {}, fund: {} });
    expect(unmappedMapped).toHaveLength(1);
    expect(unmappedMapped[0]).toMatchObject({
      code: '158000',
      exchange: 'SZ',
      assetClass: 'unknown',
      marketScope: 'unknown',
      classificationSource: { exchange: 'SZSE', field: 'tzlb', value: '混合基金' },
    });

    const missingRaw: Record<string, unknown> = { ...carrier };
    delete missingRaw.tzlb;
    const [missing] = runSzseRawChain([missingRaw]);
    expect(missing).toMatchObject({
      code: '158000',
      categoryCode: null,
      categoryLabel: null,
      assetClass: 'unknown',
      marketScope: 'unknown',
      currencyCategory: 'unknown',
      classificationSource: { exchange: 'SZSE', field: 'tzlb', value: '' },
    });
    expect(mapOfficialEtfListingsToScanUniverse([missing], {}, { index: {}, fund: {} })).toHaveLength(1);
  });
});
