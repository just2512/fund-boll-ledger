/** ETF 扫描器 —— 用户自主加入基金的计划（P5 核心，§10.2 / §10.3）。
 *
 * 纯函数：根据用户选择的扫描行和当前账本已有的基金，生成 ImportPlan
 * （toAdd / alreadyAdded / needConfirm），不直接写 AppData。
 * 去重主键为交易所 + 六位代码，绝不只按名称去重。
 */
import type { Fund, FundCategory, FundPrices, PriceBasisKey, LadderDirection } from '../types';
import { EMPTY_PRICES } from '../types';
import type { EtfAssetClass, EtfScanRow } from './types';

export type ImportDisposition = 'toAdd' | 'alreadyAdded' | 'needConfirm';

/** 可安全写入 Fund 的字段（不含运行时生成的 id / createdAt / updatedAt）。 */
export interface FundImportFields {
  name: string;
  code: string;
  market: '沪市' | '深市';
  category: FundCategory;
  tickSize: string;
  prices: FundPrices;
  ladderBasis: PriceBasisKey;
  ladderDirection: LadderDirection;
  notes: string;
}

export interface ImportCandidate {
  code: string;
  exchange: 'SH' | 'SZ';
  name: string;
  disposition: ImportDisposition;
  /** 仅 disposition === 'toAdd' 时存在。 */
  fund?: FundImportFields;
  reason?: string;
}

export interface ImportPlan {
  candidates: ImportCandidate[];
  toAddCount: number;
  alreadyAddedCount: number;
  needConfirmCount: number;
}

/** 交易所 → 既有 Fund.market。 */
export function mapMarket(exchange: 'SH' | 'SZ'): '沪市' | '深市' {
  return exchange === 'SH' ? '沪市' : '深市';
}

/** assetClass → FundCategory；无法安全映射（other / 未知）返回 null。 */
export function mapCategory(assetClass: EtfAssetClass): FundCategory | null {
  switch (assetClass) {
    case 'bond': return '债券ETF';
    case 'money': return '货币ETF';
    case 'stock':
    case 'commodity': return 'ETF';
    default: return null;
  }
}

/** 去重主键：交易所 + 六位代码。 */
export function dedupKey(exchange: 'SH' | 'SZ', code: string): string {
  return `${exchange}:${code}`;
}

/** Build UI dedup keys only from funds whose exchange is known. Unknown markets must go through ImportPlan's needConfirm path. */
export function knownMarketFundKeys(funds: readonly Fund[]): Set<string> {
  const keys = new Set<string>();
  for (const fund of funds) {
    if (fund.market === '沪市') keys.add(dedupKey('SH', fund.code));
    else if (fund.market === '深市') keys.add(dedupKey('SZ', fund.code));
  }
  return keys;
}

/**
 * 生成基金加入计划（§10.2）。rows 为用户选择的扫描行（通常仅 overall=match）。
 * 批次内按 dedupKey 去重；同市场同代码已存在 → alreadyAdded；
 * 同代码但 market 为其他/未确认或为另一证券交易所 → needConfirm；
 * 无法映射类别 → needConfirm；否则 → toAdd。
 */
export function planFundImports(rows: readonly EtfScanRow[], existingFunds: readonly Fund[]): ImportPlan {
  const existingByCode = new Map<string, Fund[]>();
  for (const fund of existingFunds) {
    const list = existingByCode.get(fund.code) ?? [];
    list.push(fund);
    existingByCode.set(fund.code, list);
  }

  const candidates: ImportCandidate[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    const key = dedupKey(row.exchange, row.code);
    if (seen.has(key)) continue; // 同批重复代码只创建一次
    seen.add(key);

    const sameCode = existingByCode.get(row.code) ?? [];
    const targetMarket = mapMarket(row.exchange);

    if (sameCode.some((fund) => fund.market === targetMarket)) {
      candidates.push({ code: row.code, exchange: row.exchange, name: row.name, disposition: 'alreadyAdded', reason: '同市场同代码已存在' });
      continue;
    }

    if (sameCode.length > 0) {
      candidates.push({ code: row.code, exchange: row.exchange, name: row.name, disposition: 'needConfirm', reason: '同代码市场未确认或不一致' });
      continue;
    }

    const category = mapCategory(row.assetClass);
    if (category === null) {
      candidates.push({ code: row.code, exchange: row.exchange, name: row.name, disposition: 'needConfirm', reason: '无法安全映射基金类别' });
      continue;
    }

    candidates.push({
      code: row.code,
      exchange: row.exchange,
      name: row.name,
      disposition: 'toAdd',
      fund: {
        name: row.name || row.code,
        code: row.code,
        market: targetMarket,
        category,
        tickSize: '0.001',
        prices: { ...EMPTY_PRICES },
        ladderBasis: 'lastTradePrice',
        ladderDirection: 'up',
        notes: '',
      },
    });
  }

  return {
    candidates,
    toAddCount: candidates.filter((c) => c.disposition === 'toAdd').length,
    alreadyAddedCount: candidates.filter((c) => c.disposition === 'alreadyAdded').length,
    needConfirmCount: candidates.filter((c) => c.disposition === 'needConfirm').length,
  };
}