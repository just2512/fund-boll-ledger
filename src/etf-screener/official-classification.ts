import type { OfficialEtfListing, OfficialEtfExchange } from './official-universe';

export type OfficialEtfAssetClass = 'stock' | 'bond' | 'commodity' | 'money' | 'other' | 'unknown';
export type OfficialEtfMarketScope = 'domestic' | 'cross_border' | 'unknown';

export interface OfficialEtfClassification {
  assetClass: OfficialEtfAssetClass;
  marketScope: OfficialEtfMarketScope;
  classificationSource: {
    exchange: OfficialEtfExchange;
    field: 'subClass' | 'tzlb';
    value: string;
    referenceUrl: string;
  };
}

const SSE_SUBCLASS_CLASSIFICATION: Readonly<Record<string, Pick<OfficialEtfClassification, 'assetClass' | 'marketScope'>>> = {
  '01': { assetClass: 'stock', marketScope: 'domestic' },
  '02': { assetClass: 'bond', marketScope: 'domestic' },
  '03': { assetClass: 'stock', marketScope: 'domestic' },
  '04': { assetClass: 'bond', marketScope: 'unknown' },
  '05': { assetClass: 'money', marketScope: 'unknown' },
  '06': { assetClass: 'commodity', marketScope: 'unknown' },
  '07': { assetClass: 'money', marketScope: 'unknown' },
  '08': { assetClass: 'stock', marketScope: 'cross_border' },
  '09': { assetClass: 'stock', marketScope: 'domestic' },
  '31': { assetClass: 'stock', marketScope: 'domestic' },
  '32': { assetClass: 'bond', marketScope: 'domestic' },
  '33': { assetClass: 'unknown', marketScope: 'cross_border' },
  '34': { assetClass: 'unknown', marketScope: 'cross_border' },
  '35': { assetClass: 'unknown', marketScope: 'cross_border' },
  '36': { assetClass: 'bond', marketScope: 'domestic' },
  '37': { assetClass: 'bond', marketScope: 'unknown' },
  '38': { assetClass: 'commodity', marketScope: 'unknown' },
};

const SZSE_CATEGORY_CLASSIFICATION: Readonly<Record<string, OfficialEtfAssetClass>> = {
  '股票基金': 'stock',
  '债券基金': 'bond',
  '货币市场基金': 'money',
  '其它基金': 'other',
};

/**
 * Normalize only dimensions explicitly evidenced by the exchange's own
 * classification fields. "Cross-market" (沪深/银行间) is not "cross-border".
 * Broad cross-border SSE categories do not reveal the underlying asset class.
 */
export function resolveOfficialEtfClassification(
  exchange: OfficialEtfExchange,
  categoryCode: string | null,
  categoryLabel: string | null,
): OfficialEtfClassification {
  if (exchange === 'SSE') {
    const value = categoryCode ?? '';
    const mapped = SSE_SUBCLASS_CLASSIFICATION[value] ?? {
      assetClass: 'unknown' as const,
      marketScope: 'unknown' as const,
    };
    return {
      ...mapped,
      classificationSource: {
        exchange: 'SSE',
        field: 'subClass',
        value,
        referenceUrl: 'https://www.sse.com.cn/xhtml/home/2021public/querySearch/search_fund_2021.js?v=ssesite_V3.8.5',
      },
    };
  }

  const value = categoryLabel ?? '';
  return {
    assetClass: SZSE_CATEGORY_CLASSIFICATION[value] ?? 'unknown',
    // SZSE's ETF list tzlb field does not independently identify domestic vs cross-border scope.
    marketScope: 'unknown',
    classificationSource: {
      exchange: 'SZSE',
      field: 'tzlb',
      value,
      referenceUrl: 'https://fund.szse.cn/api/report/ShowReport/data',
    },
  };
}

export function classifyOfficialEtfListing(row: OfficialEtfListing): OfficialEtfClassification {
  return resolveOfficialEtfClassification(row.exchange, row.categoryCode, row.categoryLabel);
}
