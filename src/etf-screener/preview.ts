/** P7 盘中预览 —— 临时日线纯函数核心（§12）。
 *
 * 只负责把同源、可信的盘中报价构造成一根 provisional 日线，且绝不覆盖已确认历史。
 * 网络轮询、限流 / 退避、交易日历可信时间判定属于运行时能力，不在此模块。
 */

import type { DailyBar } from './history';

export interface IntradayQuote {
  /** 报价对应交易日 YYYY-MM-DD。 */
  date: string;
  price: number;
  /** 报价时间（ISO 或含时区 YYYY-MM-DDTHH:mm:ssZ），仅用于留痕。 */
  quoteTime?: string;
}

/**
 * 构造盘中临时日线。仅当报价日期晚于已确认最后一根时才生成；否则返回 undefined
 * （已有该日确认 K 线，不得用盘中价覆盖）。价格非法（NaN / <=0）同样返回 undefined。
 */
export function buildProvisionalBar(confirmedDaily: readonly DailyBar[], quote: IntradayQuote): DailyBar | undefined {
  if (!quote || typeof quote.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(quote.date)) return undefined;
  if (!Number.isFinite(quote.price) || quote.price <= 0) return undefined;

  const last = confirmedDaily[confirmedDaily.length - 1];
  if (last && quote.date <= last.date) return undefined;

  return { date: quote.date, close: quote.price };
}

/** 判断某盘中报价日期是否对当前已确认历史是「更新、待确认」的（用于轮询与预览门控）。 */
export function isProvisionalNewer(lastConfirmedDate: string | undefined, quoteDate: string): boolean {
  if (!lastConfirmedDate) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(quoteDate)) return false;
  return quoteDate > lastConfirmedDate;
}