import { describe, expect, it } from 'vitest';
import { normalizeSseEtfRow, normalizeSzseEtfRow } from './official-universe';
import { classifyOfficialEtfListing } from './official-classification';

const sse = (categoryCode: string) => normalizeSseEtfRow({
  fundCode: '510300',
  secNameFull: '测试ETF全称',
  fundAbbr: '测试ETF',
  subClass: categoryCode,
  etfApType: '0',
  fundType: '00',
  listingDate: '20120528',
});

const szse = (categoryLabel: string) => normalizeSzseEtfRow({
  sys_key: "<a><u>159915</u></a>",
  jjjcurl: "<a><u>创业板ETF</u></a>",
  jjlb: 'ETF',
  tzlb: categoryLabel,
  ssrq: '2011-12-09',
});

describe('official ETF classification evidence', () => {
  it('maps SSE source categories while keeping cross-market distinct from cross-border', () => {
    expect(classifyOfficialEtfListing(sse('01'))).toMatchObject({ assetClass: 'stock', marketScope: 'domestic' });
    expect(classifyOfficialEtfListing(sse('03'))).toMatchObject({ assetClass: 'stock', marketScope: 'domestic' });
    expect(classifyOfficialEtfListing(sse('08'))).toMatchObject({ assetClass: 'stock', marketScope: 'cross_border' });
    expect(classifyOfficialEtfListing(sse('32'))).toMatchObject({ assetClass: 'bond', marketScope: 'domestic' });
    expect(classifyOfficialEtfListing(sse('36'))).toMatchObject({ assetClass: 'bond', marketScope: 'domestic' });
  });

  it('keeps broad cross-border categories unknown for asset class', () => {
    for (const code of ['33', '34', '35']) {
      expect(classifyOfficialEtfListing(sse(code))).toMatchObject({
        assetClass: 'unknown',
        marketScope: 'cross_border',
      });
    }
  });

  it('maps SSE bond, commodity and money categories only where source labels support them', () => {
    expect(classifyOfficialEtfListing(sse('04')).assetClass).toBe('bond');
    expect(classifyOfficialEtfListing(sse('05')).assetClass).toBe('money');
    expect(classifyOfficialEtfListing(sse('07')).assetClass).toBe('money');
    expect(classifyOfficialEtfListing(sse('06')).assetClass).toBe('commodity');
    expect(classifyOfficialEtfListing(sse('38')).assetClass).toBe('commodity');
    expect(classifyOfficialEtfListing(sse('05')).marketScope).toBe('unknown');
  });

  it('maps only the observed SZSE tzlb labels and leaves market scope unknown', () => {
    expect(classifyOfficialEtfListing(szse('股票基金'))).toMatchObject({ assetClass: 'stock', marketScope: 'unknown' });
    expect(classifyOfficialEtfListing(szse('债券基金')).assetClass).toBe('bond');
    expect(classifyOfficialEtfListing(szse('货币市场基金')).assetClass).toBe('money');
    expect(szse('货币市场基金').currencyCategory).toBe('money_market');
    expect(classifyOfficialEtfListing(szse('其它基金')).assetClass).toBe('other');
  });

  it('preserves unrecognized categories as UNKNOWN with field-level provenance', () => {
    expect(classifyOfficialEtfListing(sse('99'))).toMatchObject({
      assetClass: 'unknown',
      marketScope: 'unknown',
      classificationSource: { exchange: 'SSE', field: 'subClass', value: '99' },
    });
    expect(classifyOfficialEtfListing(szse('未识别类别'))).toMatchObject({
      assetClass: 'unknown',
      marketScope: 'unknown',
      classificationSource: { exchange: 'SZSE', field: 'tzlb', value: '未识别类别' },
    });
  });
});
