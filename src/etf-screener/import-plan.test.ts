import { describe, it, expect } from 'vitest';
import type { Fund } from '../types';
import { EMPTY_PRICES } from '../types';
import type { EtfScanRow } from './types';
import { mapCategory, mapMarket, dedupKey, knownMarketFundKeys, planFundImports } from './import-plan';

function row(overrides: Partial<EtfScanRow>): EtfScanRow {
  return {
    code: '510300',
    name: '沪深300ETF',
    exchange: 'SH',
    assetClass: 'stock',
    marketScope: 'domestic',
    instrumentStatus: 'active',
    periods: {
      monthly: { period: 'monthly', status: 'ready', barCount: 120, provisional: false, close: 4.0, historyTail: [] },
      weekly: { period: 'weekly', status: 'ready', barCount: 160, provisional: false, close: 4.0, historyTail: [] },
      daily: { period: 'daily', status: 'ready', barCount: 200, provisional: false, close: 4.0, historyTail: [] },
    },
    fetchedAt: '2026-12-06T00:00:00Z',
    issues: [],
    ...overrides,
  };
}

function fund(overrides: Partial<Fund>): Fund {
  return {
    id: 'f1',
    name: '沪深300ETF',
    code: '510300',
    market: '沪市',
    category: 'ETF',
    tickSize: '0.001',
    prices: { ...EMPTY_PRICES },
    ladderBasis: 'lastTradePrice',
    ladderDirection: 'up',
    notes: '',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('交易所与类别映射（§10.3）', () => {
  it('SH→沪市，SZ→深市', () => {
    expect(mapMarket('SH')).toBe('沪市');
    expect(mapMarket('SZ')).toBe('深市');
  });

  it('类别映射：股票/商品→ETF，债券→债券ETF，货币→货币ETF', () => {
    expect(mapCategory('stock')).toBe('ETF');
    expect(mapCategory('commodity')).toBe('ETF');
    expect(mapCategory('bond')).toBe('债券ETF');
    expect(mapCategory('money')).toBe('货币ETF');
    expect(mapCategory('other')).toBeNull();
  });

  it('去重主键为交易所+代码', () => {
    expect(dedupKey('SH', '510300')).toBe('SH:510300');
    expect(dedupKey('SZ', '159915')).toBe('SZ:159915');
  });

  it('未知市场不被假定为沪市，保留 ImportPlan 的需确认路径', () => {
    const unknownMarketFund = fund({ market: '其他/未确认' });
    const keys = knownMarketFundKeys([unknownMarketFund]);
    expect(keys.has('SH:510300')).toBe(false);
    expect(keys.has('SZ:510300')).toBe(false);

    const plan = planFundImports([row({ exchange: 'SH' })], [unknownMarketFund]);
    expect(plan.needConfirmCount).toBe(1);
    expect(plan.candidates[0].disposition).toBe('needConfirm');
  });
});

describe('planFundImports（§10.2）', () => {
  it('新基金 → toAdd，字段按映射填写、价格全空', () => {
    const plan = planFundImports([row({})], []);
    expect(plan.toAddCount).toBe(1);
    const c = plan.candidates[0];
    expect(c.disposition).toBe('toAdd');
    expect(c.fund).toEqual({
      name: '沪深300ETF',
      code: '510300',
      market: '沪市',
      category: 'ETF',
      tickSize: '0.001',
      prices: EMPTY_PRICES,
      ladderBasis: 'lastTradePrice',
      ladderDirection: 'up',
      notes: '',
    });
  });

  it('同市场同代码已存在 → alreadyAdded，不写字段', () => {
    const plan = planFundImports([row({})], [fund({})]);
    expect(plan.alreadyAddedCount).toBe(1);
    expect(plan.candidates[0].disposition).toBe('alreadyAdded');
    expect(plan.candidates[0].fund).toBeUndefined();
  });

  it('同代码但 market 为其他/未确认 → needConfirm', () => {
    const plan = planFundImports([row({})], [fund({ market: '其他/未确认' })]);
    expect(plan.needConfirmCount).toBe(1);
    expect(plan.candidates[0].disposition).toBe('needConfirm');
  });

  it('同代码但交易所不一致（已有深市，候选沪市）→ needConfirm', () => {
    const plan = planFundImports([row({ code: '510300', exchange: 'SH' })], [fund({ code: '510300', market: '深市' })]);
    expect(plan.needConfirmCount).toBe(1);
    expect(plan.candidates[0].disposition).toBe('needConfirm');
  });

  it('无法映射类别（other）→ needConfirm', () => {
    const plan = planFundImports([row({ assetClass: 'other' })], []);
    expect(plan.needConfirmCount).toBe(1);
    expect(plan.candidates[0].reason).toContain('类别');
  });

  it('同批重复代码只创建一次', () => {
    const plan = planFundImports([row({}), row({}), row({})], []);
    expect(plan.toAddCount).toBe(1);
    expect(plan.candidates).toHaveLength(1);
  });

  it('重复执行幂等（同一输入两次结果一致）', () => {
    const first = planFundImports([row({})], []);
    const second = planFundImports([row({})], []);
    expect(second).toEqual(first);
  });

  it('只按代码+交易所去重，不按名称', () => {
    // 同一代码不同名称视为同一只；不同代码相同名称视为两只不同 ETF
    const a = planFundImports([row({ code: '510300', name: '别名300' })], []);
    const b = planFundImports([row({ code: '159915', name: '沪深300ETF' })], []);
    expect(a.toAddCount).toBe(1);
    expect(b.toAddCount).toBe(1); // 名称相同但交易代码不同，去重不误判
  });
});