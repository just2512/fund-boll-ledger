/**
 * Batch38 股票复权日线的历史缓存适配（复用既有 ETF 历史缓存框架与同一 IndexedDB）。
 *
 * 只做三件事：
 * - 构造完整缓存身份（assetType=stock、6 位 code、SH/SZ exchange、Provider 稳定 id、
 *   adjustment、timeframe=1d、schemaVersion、各 Provider parserVersion）。
 * - 读取并校验缓存：完整有效 + 本交易日（Asia/Shanghai）已成功探测 → hit；
 *   完整有效但探测日不是今天 → stale（必须向同源 Provider 真实探测，不得冒充新鲜）；
 *   缺失/损坏/身份不匹配/条数或日期异常 → miss。
 * - 持久化成功结果：冷启动写完整记录并记录本交易日成功探测；新交易日用同源
 *   `updateHistoryCacheRecord` 做重叠校验更新，重叠冲突或无法验证时整只重取覆盖，
 *   不静默拼接冲突数据；任何缓存读写失败只记录日志，不影响已取得的历史结果。
 *
 * 不新建数据库、不新增第二套缓存系统：驱动与仓库来自 `../etf-screener/history-cache-storage`
 * （数据库 `fund-boll-ledger-etf-history` v2），与 manual-scan 的默认仓库共享同一 DB。
 */

import type { DailyBar } from '../etf-screener/history';
import {
  createHistoryCacheRecord,
  withSuccessfulHistoryProbe,
  type HistoryCacheIdentity,
  type HistoryCacheRecord,
  type HistoryCacheValidation,
} from '../etf-screener/history';
import { updateHistoryCacheRecord } from '../etf-screener/history-cache-update';
import {
  createHistoryCacheRepository,
  createIndexedDbHistoryCacheDriver,
  type HistoryCacheRepository,
} from '../etf-screener/history-cache-storage';
import type { StockAdjustment, StockExchange } from './stock-history-contract';
import type { StockHistoryProvider } from './stock-history-providers';
import { validateStockHistoryBars } from './stock-history-validation';

/** 股票历史缓存记录结构版本；字段/校验语义变化时递增，旧记录自然 miss。 */
export const STOCK_HISTORY_CACHE_SCHEMA_VERSION = 1;
export const STOCK_HISTORY_CACHE_TIMEFRAME = '1d' as const;

export interface StockHistoryCacheRequestKey {
  readonly code: string;
  readonly exchange: StockExchange;
  readonly adjustment: StockAdjustment;
}

/** SSE → SH / SZSE → SZ，与既有 HistoryCacheIdentity exchange 枚举一致。 */
export function stockHistoryCacheExchange(exchange: StockExchange): 'SH' | 'SZ' {
  return exchange === 'SSE' ? 'SH' : 'SZ';
}

/**
 * 完整缓存身份：Provider 使用稳定 id（eastmoney/tencent）而非展示名，
 * parserVersion 取该 Provider 的稳定标识，Provider/parser 变化天然分键。
 */
export function stockHistoryCacheIdentity(
  request: StockHistoryCacheRequestKey,
  provider: Pick<StockHistoryProvider, 'id' | 'parserVersion'>,
): HistoryCacheIdentity {
  return Object.freeze({
    assetType: 'stock' as const,
    code: request.code,
    exchange: stockHistoryCacheExchange(request.exchange),
    provider: provider.id,
    adjustment: request.adjustment,
    timeframe: STOCK_HISTORY_CACHE_TIMEFRAME,
    schemaVersion: STOCK_HISTORY_CACHE_SCHEMA_VERSION,
    parserVersion: provider.parserVersion,
  });
}

let defaultStockHistoryCacheRepository: HistoryCacheRepository | undefined;

/**
 * 默认历史缓存仓库：与 ETF 扫描复用同一 `fund-boll-ledger-etf-history` 数据库
 * （同一 IndexedDB 驱动/仓库工厂，不新建 DB）。运行环境没有 IndexedDB（Node 测试/SSR）
 * 或初始化失败时返回 undefined，调用方视为关闭缓存。
 */
export function getDefaultStockHistoryCacheRepository(): HistoryCacheRepository | undefined {
  if (typeof globalThis.indexedDB === 'undefined') return undefined;
  if (defaultStockHistoryCacheRepository) return defaultStockHistoryCacheRepository;
  try {
    defaultStockHistoryCacheRepository = createHistoryCacheRepository(createIndexedDbHistoryCacheDriver());
  } catch (error) {
    warnCacheFailure('初始化', error);
    return undefined;
  }
  return defaultStockHistoryCacheRepository;
}

export interface StockHistoryCacheLookup {
  readonly status: 'hit' | 'stale' | 'miss';
  readonly record?: HistoryCacheRecord;
}

/**
 * 读取单个 Provider 身份自身的缓存（不跨 Provider 读取/拼接）。
 * - hit：完整有效且本交易日已成功探测，可直接复用；
 * - stale：完整有效但本交易日尚未探测，必须向同源 Provider 真实探测；
 * - miss：缺失、损坏、身份不匹配或股票级校验（min bars/未来日期/OHLCV）失败。
 */
export async function readStockHistoryCache(
  repository: HistoryCacheRepository,
  identity: HistoryCacheIdentity,
  today: string,
): Promise<StockHistoryCacheLookup> {
  let validation: HistoryCacheValidation;
  try {
    validation = await repository.load(identity);
  } catch (error) {
    warnCacheFailure('读取', error);
    return { status: 'miss' };
  }
  if (!validation.valid) return { status: 'miss' };
  const record = validation.record;
  if (record.historyComplete === false) return { status: 'miss' };
  try {
    validateStockHistoryBars(record.bars, { today });
  } catch {
    return { status: 'miss' };
  }
  if (record.lastSuccessfulProbeTradingDate === today) {
    return { status: 'hit', record };
  }
  return { status: 'stale', record };
}

export interface PersistStockHistoryCacheInput {
  readonly repository: HistoryCacheRepository;
  readonly identity: HistoryCacheIdentity;
  /** 本次 Provider 抓取并校验通过的全量日线。 */
  readonly bars: readonly DailyBar[];
  /** 本次抓取时间（canonical ISO 8601），同时作为成功探测时间。 */
  readonly fetchedAt: string;
  readonly today: string;
  /** 同身份完整有效但探测日非今天的旧缓存；存在时先走同源重叠校验更新。 */
  readonly cached?: HistoryCacheRecord;
}

/**
 * 持久化本次成功抓取并返回应对外返回的日线。
 * - 有 stale 旧缓存：先 `updateHistoryCacheRecord`（同源重叠校验）；通过则保存合并结果并推进
 *   本交易日成功探测；重叠冲突/无法验证/游标缺失则用本次全量结果覆盖（整只重取），不拼接冲突数据。
 * - 无旧缓存：写入完整记录 + 本交易日成功探测（probeDate = today，bar 已保证 <= today）。
 * - 任何构造/保存失败只记录日志，返回已校验的本次结果；不写入无效记录，也不返回假数据。
 */
export async function persistStockHistoryCache(
  input: PersistStockHistoryCacheInput,
): Promise<readonly DailyBar[]> {
  const { repository, identity, bars, fetchedAt, today, cached } = input;
  let record: HistoryCacheRecord | undefined;
  let returnedBars: readonly DailyBar[] = bars;

  if (cached) {
    try {
      const update = updateHistoryCacheRecord({ existing: cached, identity, fetchedAt, incoming: bars });
      if (update.status === 'updated') {
        const probed = withSuccessfulHistoryProbe(update.record, fetchedAt, today);
        record = probed;
        returnedBars = probed.bars;
      }
    } catch (error) {
      warnCacheFailure('更新校验', error);
    }
  }

  if (!record) {
    try {
      record = createHistoryCacheRecord({
        identity,
        fetchedAt,
        bars,
        historyComplete: true,
        lastSuccessfulProbeAt: fetchedAt,
        lastSuccessfulProbeTradingDate: today,
      });
    } catch (error) {
      warnCacheFailure('构造', error);
      return bars;
    }
  }

  try {
    await repository.save(record);
  } catch (error) {
    warnCacheFailure('写入', error);
  }
  return returnedBars;
}

function warnCacheFailure(action: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.warn(`[stock-history-cache] ${action}失败：${message}`);
}
