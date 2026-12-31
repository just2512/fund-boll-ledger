/**
 * Batch33 股票复权日线的纯校验/规范化函数（无网络、无副作用）。
 *
 * 校验边界：
 * - 代码必须为 6 位数字，且代码段必须属于请求交易所（SSE: 60/68，SZSE: 00/30）。
 * - 复权口径仅允许 none / qfq / hfq。
 * - 每根日线必须包含完整 OHLCV（open/high/low/close/volume/amount），价格有限正数，
 *   成交量/成交额非负，high/low 边界自洽；缺失或非法字段一律拒绝，不伪造零值。
 * - 日期必须为有效 YYYY-MM-DD，严格升序、无重复、不得晚于当前交易日（未来日期）。
 * - 历史不足 STOCK_HISTORY_MIN_BARS 根、空序列、坏数据均返回明确错误。
 * - 输出 bar 只保留 DailyBar 字段（date/close/open/high/low/volume/amount）。
 */

import { copyDailyBar, type DailyBar } from '../etf-screener/history';
import { isIsoDate } from '../iso-date';
import type {
  StockAdjustment,
  StockAdjustmentVerification,
  StockExchange,
  StockHistorySeries,
} from './stock-history-contract';

export const STOCK_HISTORY_MIN_BARS = 120;

export const STOCK_ADJUSTMENTS: readonly StockAdjustment[] = Object.freeze(['none', 'qfq', 'hfq']);

export const STOCK_EXCHANGE_CODE_PATTERNS: Readonly<Record<StockExchange, RegExp>> = Object.freeze({
  SSE: /^(?:60|68)\d{4}$/,
  SZSE: /^(?:00|30)\d{4}$/,
});

export type StockHistoryErrorCode =
  | 'INVALID_REQUEST'
  | 'INVALID_CODE'
  | 'EXCHANGE_MISMATCH'
  | 'INVALID_ADJUSTMENT'
  | 'INSUFFICIENT_HISTORY'
  | 'INVALID_BAR'
  | 'INVALID_DATE'
  | 'NON_ASCENDING_DATES'
  | 'FUTURE_DATE'
  | 'INVALID_OHLCV'
  | 'ADJUSTMENT_MISMATCH'
  | 'CODE_MISMATCH'
  | 'INVALID_PROVIDER_PAYLOAD'
  | 'PROVIDER_HTTP_ERROR'
  | 'PROVIDER_TIMEOUT'
  | 'ABORTED'
  | 'ALL_PROVIDERS_FAILED';

export class StockHistoryError extends Error {
  readonly code: StockHistoryErrorCode;

  constructor(code: StockHistoryErrorCode, message: string) {
    super(message);
    this.name = 'StockHistoryError';
    this.code = code;
  }
}

export interface NormalizedStockHistoryRequest {
  readonly code: string;
  readonly exchange: StockExchange;
  readonly adjustment: StockAdjustment;
}

export function normalizeStockCode(value: unknown): string {
  if (typeof value !== 'string') {
    throw new StockHistoryError('INVALID_CODE', `股票代码必须为 6 位数字：${String(value)}`);
  }
  const code = value.trim();
  if (!/^\d{6}$/.test(code)) {
    throw new StockHistoryError('INVALID_CODE', `股票代码必须为 6 位数字：${code || '(empty)'}`);
  }
  return code;
}

export function assertStockExchangeCode(code: string, exchange: StockExchange): void {
  if (exchange !== 'SSE' && exchange !== 'SZSE') {
    throw new StockHistoryError('INVALID_REQUEST', `不支持的交易所：${String(exchange)}`);
  }
  if (!STOCK_EXCHANGE_CODE_PATTERNS[exchange].test(code)) {
    throw new StockHistoryError('EXCHANGE_MISMATCH', `${exchange} 股票代码不属于该交易所代码段：${code}`);
  }
}

export function normalizeStockAdjustment(value: unknown): StockAdjustment {
  if (value !== 'none' && value !== 'qfq' && value !== 'hfq') {
    throw new StockHistoryError('INVALID_ADJUSTMENT', `非法股票复权口径：${String(value)}（仅允许 none/qfq/hfq）`);
  }
  return value;
}

export function normalizeStockHistoryRequest(request: unknown): NormalizedStockHistoryRequest {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new StockHistoryError('INVALID_REQUEST', '股票历史请求无效');
  }
  const record = request as Record<string, unknown>;
  const code = normalizeStockCode(record.code);
  const exchange = record.exchange;
  if (exchange !== 'SSE' && exchange !== 'SZSE') {
    throw new StockHistoryError('INVALID_REQUEST', `不支持的交易所：${String(exchange)}`);
  }
  assertStockExchangeCode(code, exchange);
  const adjustment = normalizeStockAdjustment(record.adjustment);
  return Object.freeze({ code, exchange, adjustment });
}

/** 单根日线的字段级校验；返回只含 DailyBar 字段的新对象（丢弃未知字段）。 */
export function normalizeStockBar(value: unknown, index: number): DailyBar {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new StockHistoryError('INVALID_BAR', `股票历史第 ${index + 1} 根不是对象`);
  }
  const row = value as Record<string, unknown>;
  const date = row.date;
  if (typeof date !== 'string' || !isIsoDate(date)) {
    throw new StockHistoryError('INVALID_DATE', `股票历史第 ${index + 1} 根日期无效：${String(date)}`);
  }

  const fields = ['open', 'high', 'low', 'close', 'volume', 'amount'] as const;
  const numbers: Partial<Record<(typeof fields)[number], number>> = {};
  for (const field of fields) {
    const raw = row[field];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw new StockHistoryError('INVALID_OHLCV', `股票历史 ${date} ${field} 无效或缺失`);
    }
    numbers[field] = raw;
  }
  const open = numbers.open as number;
  const high = numbers.high as number;
  const low = numbers.low as number;
  const close = numbers.close as number;
  const volume = numbers.volume as number;
  const amount = numbers.amount as number;

  if (close <= 0 || open <= 0 || high <= 0 || low <= 0) {
    throw new StockHistoryError('INVALID_OHLCV', `股票历史 ${date} 价格必须为有限正数`);
  }
  if (volume < 0 || amount < 0) {
    throw new StockHistoryError('INVALID_OHLCV', `股票历史 ${date} 成交量或成交额为负`);
  }
  if (high < Math.max(open, low, close) || low > Math.min(open, high, close)) {
    throw new StockHistoryError('INVALID_OHLCV', `股票历史 ${date} 高低价边界无效`);
  }
  return { date, close, open, high, low, volume, amount };
}

export interface StockHistoryBarValidationContext {
  /** 当前交易日（Asia/Shanghai，YYYY-MM-DD）；任何晚于该日的 K 线都视为未来数据。 */
  readonly today: string;
}

export function validateStockHistoryBars(
  input: unknown,
  context: StockHistoryBarValidationContext,
): readonly DailyBar[] {
  if (!isIsoDate(context.today)) {
    throw new StockHistoryError('INVALID_DATE', `当前交易日无效：${String(context.today)}`);
  }
  if (!Array.isArray(input)) {
    throw new StockHistoryError('INVALID_PROVIDER_PAYLOAD', '股票历史日线列表无效');
  }
  if (input.length === 0) {
    throw new StockHistoryError('INSUFFICIENT_HISTORY', '股票历史为空');
  }
  if (input.length < STOCK_HISTORY_MIN_BARS) {
    throw new StockHistoryError(
      'INSUFFICIENT_HISTORY',
      `股票历史不足 ${STOCK_HISTORY_MIN_BARS} 根：实际 ${input.length} 根`,
    );
  }

  const bars: DailyBar[] = [];
  let previousDate = '';
  for (let index = 0; index < input.length; index += 1) {
    const bar = normalizeStockBar(input[index], index);
    if (bar.date > context.today) {
      throw new StockHistoryError(
        'FUTURE_DATE',
        `股票历史 ${bar.date} 晚于当前交易日 ${context.today}`,
      );
    }
    if (previousDate !== '') {
      if (bar.date === previousDate) {
        throw new StockHistoryError('NON_ASCENDING_DATES', `股票历史日期重复：${bar.date}`);
      }
      if (bar.date < previousDate) {
        throw new StockHistoryError('NON_ASCENDING_DATES', `股票历史日期非严格升序：${previousDate} → ${bar.date}`);
      }
    }
    previousDate = bar.date;
    bars.push(Object.freeze(bar));
  }
  return Object.freeze(bars);
}

export interface StockHistorySeriesInput {
  readonly code: string;
  readonly exchange: StockExchange;
  readonly adjustment: StockAdjustment;
  readonly provider: string;
  readonly parserVersion: string;
  readonly sourceUrl: string;
  readonly fetchedAt: string;
  readonly bars: readonly DailyBar[];
  readonly adjustmentVerification: StockAdjustmentVerification;
}

/**
 * 组装 StockHistorySeries：单一 provider/sourceUrl（同一序列不得跨源拼接），
 * bars 仅保留 DailyBar 字段并冻结，first/last/barCount 与 bars 严格一致。
 */
export function buildStockHistorySeries(input: StockHistorySeriesInput): StockHistorySeries {
  if (input.provider.trim() === '') {
    throw new StockHistoryError('INVALID_PROVIDER_PAYLOAD', '股票历史缺少 provider');
  }
  if (input.parserVersion.trim() === '') {
    throw new StockHistoryError('INVALID_PROVIDER_PAYLOAD', '股票历史缺少 parserVersion');
  }
  if (input.sourceUrl.trim() === '') {
    throw new StockHistoryError('INVALID_PROVIDER_PAYLOAD', '股票历史缺少 sourceUrl');
  }
  if (!Number.isFinite(Date.parse(input.fetchedAt))) {
    throw new StockHistoryError('INVALID_PROVIDER_PAYLOAD', `股票历史 fetchedAt 无效：${input.fetchedAt}`);
  }
  if (input.bars.length === 0) {
    throw new StockHistoryError('INSUFFICIENT_HISTORY', '股票历史为空');
  }
  const bars = Object.freeze(input.bars.map((bar) => Object.freeze(copyDailyBar(bar))));
  const firstBarDate = bars[0].date;
  const lastBarDate = bars[bars.length - 1].date;
  return Object.freeze({
    code: input.code,
    exchange: input.exchange,
    adjustment: input.adjustment,
    provider: input.provider,
    parserVersion: input.parserVersion,
    bars,
    fetchedAt: input.fetchedAt,
    sourceUrl: input.sourceUrl,
    barCount: bars.length,
    firstBarDate,
    lastBarDate,
    adjustmentVerification: input.adjustmentVerification,
  });
}
