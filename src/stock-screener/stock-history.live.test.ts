/**
 * Batch33 股票复权行情 live 验证（真实网络，默认跳过）。
 *
 * 仅在 STOCK_HISTORY_LIVE=1 时运行：调用生产入口 fetchStockDailyHistory（默认
 * fetchWithTransientRetry → fetchWithTauriTransport/global fetch）抓取真实数据，
 * 与 qt.gtimg.cn 实时行情核对 qfq 最新收盘价，并验证连续性、无未来 K 线、无零值、
 * 复权口径标记和 qfq/none 除权关系。单元测试不依赖本文件；本文件不参与默认 CI。
 *
 * 运行：STOCK_HISTORY_LIVE=1 npx vitest run src/stock-screener/stock-history.live.test.ts
 */

import { describe, expect, it } from 'vitest';
import type { StockAdjustment } from './stock-history-contract';
import { STOCK_QFQ_ADJUSTMENT_VERIFICATION, fetchStockDailyHistory } from './stock-history';

const LIVE = process.env.STOCK_HISTORY_LIVE === '1';

const SAMPLES: ReadonlyArray<{
  readonly code: string;
  readonly exchange: 'SSE' | 'SZSE';
  readonly symbol: string;
  readonly board: string;
}> = [
  { code: '600000', exchange: 'SSE', symbol: 'sh600000', board: 'main' },
  { code: '000001', exchange: 'SZSE', symbol: 'sz000001', board: 'main' },
  { code: '600519', exchange: 'SSE', symbol: 'sh600519', board: 'main' },
  { code: '300750', exchange: 'SZSE', symbol: 'sz300750', board: 'chinext' },
];

async function fetchQuote(symbol: string): Promise<{ price: number; time: string; code: string }> {
  const response = await fetch(`https://qt.gtimg.cn/q=${symbol}`, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`quote HTTP ${response.status}`);
  const text = new TextDecoder('gbk').decode(await response.arrayBuffer());
  const match = text.match(/="([^"]*)"/);
  if (!match) throw new Error(`quote payload invalid: ${symbol}`);
  const parts = match[1].split('~');
  return { price: Number(parts[3]), time: String(parts[30]), code: String(parts[2]) };
}

function maxAbsReturn(bars: ReadonlyArray<{ date: string; close: number }>): { pct: number; date: string } {
  let max = 0;
  let date = '';
  for (let index = 1; index < bars.length; index += 1) {
    const value = Math.abs(bars[index].close / bars[index - 1].close - 1);
    if (value > max) {
      max = value;
      date = bars[index].date;
    }
  }
  return { pct: max * 100, date };
}

describe.skipIf(!LIVE)('Batch33 股票复权真实行情 live 验证', () => {
  it('4 只沪深股票 qfq 最新价/连续性/除权关系与无未来数据；none/hfq 结论如实', async () => {
    const failures: string[] = [];
    const summary: Array<Record<string, unknown>> = [];

    for (const sample of SAMPLES) {
      const quote = await fetchQuote(sample.symbol);
      expect(quote.code).toBe(sample.code);
      const histories: Partial<Record<StockAdjustment, Awaited<ReturnType<typeof fetchStockDailyHistory>>>> = {};
      for (const adjustment of ['qfq', 'none', 'hfq'] as const) {
        const result = await fetchStockDailyHistory({ code: sample.code, exchange: sample.exchange, adjustment });
        if (!result.ok) {
          failures.push(`${sample.symbol} ${adjustment} 获取失败：${result.reason} ${result.error}`);
          continue;
        }
        histories[adjustment] = result;
      }
      const qfq = histories.qfq;
      const none = histories.none;
      const hfq = histories.hfq;
      if (!qfq?.ok || !none?.ok || !hfq?.ok) {
        failures.push(`${sample.symbol} 缺少 qfq/none/hfq 结果`);
        continue;
      }

      const qfqHistory = qfq.history;
      const noneHistory = none.history;
      const hfqHistory = hfq.history;

      // qfq 基本质量
      expect(qfqHistory.provider).toBe('腾讯行情');
      expect(qfqHistory.adjustment).toBe('qfq');
      expect(qfqHistory.barCount).toBeGreaterThanOrEqual(120);
      expect(qfqHistory.adjustmentVerification).toBe(STOCK_QFQ_ADJUSTMENT_VERIFICATION);
      const lastQfq = qfqHistory.bars[qfqHistory.bars.length - 1];
      const lastNone = noneHistory.bars[noneHistory.bars.length - 1];
      expect(lastQfq.date).toBe(lastNone.date);
      expect(Math.abs(lastQfq.close - quote.price)).toBeLessThan(0.005);
      expect(quote.time.startsWith(lastQfq.date.replace(/-/g, ''))).toBe(true);
      for (const bar of qfqHistory.bars) {
        expect(bar.date <= qfqHistory.lastBarDate).toBe(true);
        expect(bar.close).toBeGreaterThan(0);
        expect(bar.high).toBeGreaterThanOrEqual(Math.max(bar.open!, bar.close, bar.low!));
        expect(bar.low).toBeLessThanOrEqual(Math.min(bar.open!, bar.close, bar.high!));
      }
      for (let index = 1; index < qfqHistory.bars.length; index += 1) {
        expect(qfqHistory.bars[index].date > qfqHistory.bars[index - 1].date).toBe(true);
      }
      const qfqReturn = maxAbsReturn(qfqHistory.bars);
      // A 股涨跌停/创业板 20% 以内；qfq 除权日应平滑，不应出现 25%+ 异常跳变。
      expect(qfqReturn.pct).toBeLessThan(25);

      // qfq vs none：最新交易日 ratio=1（无后续除权），历史存在向下调整
      const noneByDate = new Map(noneHistory.bars.map((bar) => [bar.date, bar.close]));
      let differs = 0;
      let minRatio = 1;
      for (const bar of qfqHistory.bars) {
        const noneClose = noneByDate.get(bar.date);
        expect(noneClose).toBeDefined();
        const ratio = bar.close / (noneClose as number);
        if (ratio < 0.999) differs += 1;
        if (ratio < minRatio) minRatio = ratio;
      }
      expect(differs).toBeGreaterThan(0);
      expect(minRatio).toBeLessThan(0.99);
      expect(Math.abs(lastQfq.close / lastNone.close - 1)).toBeLessThan(0.0005);

      // none 最新价与实时行情一致（不复权只是对照样本）
      expect(Math.abs(lastNone.close - quote.price)).toBeLessThan(0.005);
      expect(noneHistory.adjustmentVerification.status).toBe('unknown');

      // hfq：本批未经验证；newfqkline hfq 应连续，但验证状态必须为 unknown
      expect(hfqHistory.adjustmentVerification.status).toBe('unknown');
      if (hfqHistory.adjustmentVerification.status === 'unknown') {
        expect(hfqHistory.adjustmentVerification.reason).toContain('HFQ_NOT_VERIFIED');
      }
      expect(maxAbsReturn(hfqHistory.bars).pct).toBeLessThan(25);

      summary.push({
        symbol: sample.symbol,
        board: sample.board,
        quotePrice: quote.price,
        quoteTime: quote.time,
        qfq: {
          barCount: qfqHistory.barCount,
          firstBarDate: qfqHistory.firstBarDate,
          lastBarDate: qfqHistory.lastBarDate,
          lastClose: lastQfq.close,
          maxAbsReturnPct: Number(qfqReturn.pct.toFixed(4)),
          maxAbsReturnDate: qfqReturn.date,
          differsFromNoneBars: differs,
          minQfqOverNoneRatio: Number(minRatio.toFixed(6)),
          verification: qfqHistory.adjustmentVerification.status,
        },
        none: {
          barCount: noneHistory.barCount,
          lastClose: lastNone.close,
          maxAbsReturnPct: Number(maxAbsReturn(noneHistory.bars).pct.toFixed(4)),
        },
        hfq: {
          barCount: hfqHistory.barCount,
          lastClose: hfqHistory.bars[hfqHistory.bars.length - 1].close,
          maxAbsReturnPct: Number(maxAbsReturn(hfqHistory.bars).pct.toFixed(4)),
          verification: hfqHistory.adjustmentVerification.status,
        },
      });
    }

    console.log('STOCK_HISTORY_LIVE_SUMMARY ' + JSON.stringify(summary, null, 2));
    expect(failures).toEqual([]);
  }, 120_000);
});
