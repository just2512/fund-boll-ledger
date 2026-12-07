import { describe, expect, it } from 'vitest';
import { parseEastmoneyEtfUniversePage } from './eastmoney-universe';

describe('Eastmoney ETF universe parser', () => {
  it('maps six-digit codes and exchange while keeping unsupported classification unknown', () => {
    const result = parseEastmoneyEtfUniversePage({
      data: {
        total: 2,
        diff: [
          { f12: '510300', f13: 1, f14: '沪深300ETF' },
          { f12: '159915', f13: 0, f14: '创业板ETF' },
        ],
      },
    });
    expect(result.total).toBe(2);
    expect(result.rows.map((row) => [row.code, row.exchange])).toEqual([
      ['510300', 'SH'], ['159915', 'SZ'],
    ]);
    expect(result.rows[0].assetClass).toBe('unknown');
    expect(result.rows[0].marketScope).toBe('unknown');
    expect(result.rows[0].instrumentStatus).toBe('unknown');
  });

  it('rejects unknown exchange codes rather than guessing', () => {
    expect(() => parseEastmoneyEtfUniversePage({
      data: { total: 1, diff: [{ f12: '510300', f13: 2, f14: 'ETF' }] },
    })).toThrow('未知市场代码');
  });

  it('rejects malformed records and invalid total counts', () => {
    expect(() => parseEastmoneyEtfUniversePage({
      data: { total: 1, diff: [{ f12: 'ABC', f13: 1, f14: 'ETF' }] },
    })).toThrow('非法代码');
    expect(() => parseEastmoneyEtfUniversePage({
      data: { total: 0, diff: [] },
    })).toThrow('总数无效');
  });
});
