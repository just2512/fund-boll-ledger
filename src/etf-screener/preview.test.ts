import { describe, it, expect } from 'vitest';
import type { DailyBar } from './history';
import { buildProvisionalBar, isProvisionalNewer, type IntradayQuote } from './preview';

const confirmed: DailyBar[] = [
  { date: '2026-12-03', close: 4.0 },
  { date: '2026-12-04', close: 4.1 },
];

function quote(date: string, price: number): IntradayQuote {
  return { date, price, quoteTime: `${date}T09:31:00Z` };
}

describe('P7 盘中预览临时日线（§12）', () => {
  it('报价日期晚于已确认最后一根 → 生成 provisional bar', () => {
    expect(buildProvisionalBar(confirmed, quote('2026-12-05', 4.15))).toEqual({ date: '2026-12-05', close: 4.15 });
  });

  it('报价日期不晚于确认最后一根 → undefined（不得覆盖确认 K 线）', () => {
    expect(buildProvisionalBar(confirmed, quote('2026-12-04', 4.2))).toBeUndefined();
    expect(buildProvisionalBar(confirmed, quote('2026-12-03', 4.2))).toBeUndefined();
  });

  it('价格非法（NaN / <=0）→ undefined', () => {
    expect(buildProvisionalBar(confirmed, { date: '2026-12-05', price: Number.NaN })).toBeUndefined();
    expect(buildProvisionalBar(confirmed, { date: '2026-12-05', price: 0 })).toBeUndefined();
  });

  it('isProvisionalNewer：无历史为 true，更晚为 true，非更晚为 false', () => {
    expect(isProvisionalNewer(undefined, '2026-12-05')).toBe(true);
    expect(isProvisionalNewer('2026-12-04', '2026-12-05')).toBe(true);
    expect(isProvisionalNewer('2026-12-05', '2026-12-04')).toBe(false);
  });
});