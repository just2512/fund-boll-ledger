/**
 * Batch33 股票行情/复权与股票筛选的共享接口契约。
 *
 * 该文件只声明跨流水线共享的数据形状，不包含 Provider、缓存、策略或 UI 实现。
 * - Worker A 实现真实股票复权历史获取，并据真实证据填写 adjustmentVerification。
 * - Worker B 的股票筛选引擎只消费 StockHistoryResult，不另建第二套行情/复权契约。
 * - 未验证复权时 verification.status 必须为 'unknown'，筛选结果必须为 UNKNOWN。
 */
import type { DailyBar } from '../etf-screener/history';
import type { StockExchange } from './official-stock-universe';

export type { StockExchange } from './official-stock-universe';

/** 股票复权口径；与现有历史缓存/策略就绪契约保持一致。 */
export type StockAdjustment = 'none' | 'qfq' | 'hfq';

/** 本批股票筛选请求的目标复权口径；只有真实证据验证通过后才能 READY。 */
export const STOCK_SCREENING_ADJUSTMENT: StockAdjustment = 'qfq';

export interface StockHistoryRequest {
  code: string;
  exchange: StockExchange;
  adjustment: StockAdjustment;
  signal?: AbortSignal;
}

export interface StockAdjustmentEvidenceRefs {
  readonly none: readonly string[];
  readonly qfq: readonly string[];
  readonly hfq: readonly string[];
}

export type StockAdjustmentVerification =
  | {
    readonly status: 'verified';
    readonly adjustment: StockAdjustment;
    readonly evidenceRefsByAdjustment: StockAdjustmentEvidenceRefs;
  }
  | { readonly status: 'unknown'; readonly reason: string };

export interface StockHistorySeries {
  readonly code: string;
  readonly exchange: StockExchange;
  readonly adjustment: StockAdjustment;
  readonly provider: string;
  readonly parserVersion: string;
  readonly bars: readonly DailyBar[];
  readonly fetchedAt: string;
  readonly sourceUrl: string;
  readonly barCount: number;
  readonly firstBarDate: string;
  readonly lastBarDate: string;
  /** 只有对应 adjustment 经真实数据质量/独立证据验证后才能是 verified。 */
  readonly adjustmentVerification: StockAdjustmentVerification;
}

export type StockHistoryResult =
  | { readonly ok: true; readonly history: StockHistorySeries }
  | {
    readonly ok: false;
    readonly code: string;
    readonly exchange: StockExchange;
    readonly adjustment: StockAdjustment;
    readonly error: string;
    readonly reason?: string;
  };

export type StockHistoryLoader = (request: StockHistoryRequest) => Promise<StockHistoryResult>;
