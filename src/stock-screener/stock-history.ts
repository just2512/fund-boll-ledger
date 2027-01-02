/**
 * Batch33 股票复权日线获取入口（共享契约 StockHistoryLoader 实现）。
 *
 * 多源回退：东方财富 kline（fqt=0/1/2）→ 腾讯 newfqkline（bfq/qfq/hfq）。
 * 单一证券序列始终来自单一 Provider 的单一响应，不跨源逐根拼接；某源网络/超时/
 * HTTP/解析/校验失败时记录该源错误并回退下一已核实源，全部失败返回明确失败。
 *
 * 复权口径验证结论（真实证据见 docs/evidence/stock-screener/history-adjustment-20261231/）：
 * - qfq：已验证（4 只沪深股票最新交易日 qfq 收盘价与腾讯实时行情一致、无未来 K 线、
 *   无零值/异常跳变；除权日 qfq 平滑、不复权同日跳空，关系可解释）。
 * - none：本批仅作对照样本，不作为筛选口径（返回 unknown）。
 * - hfq：未验证（腾讯旧 fqkline/get hfq 最新行异常，newfqkline/get 虽连续但无独立
 *   行情锚点，本批不采纳为已验证筛选口径；返回 unknown）。
 */

import { isIsoDate } from '../iso-date';
import {
  STOCK_SCREENING_ADJUSTMENT,
  type StockAdjustment,
  type StockAdjustmentVerification,
  type StockHistoryRequest,
  type StockHistoryResult,
  type StockHistorySeries,
  type StockExchange,
} from './stock-history-contract';
import {
  fetchStockHistoryPayload,
  resolveStockProviderCooldown,
  STOCK_HISTORY_PROVIDERS,
  type StockHistoryFetchImpl,
  type StockProviderCooldown,
} from './stock-history-providers';
import {
  buildStockHistorySeries,
  normalizeStockHistoryRequest,
  StockHistoryError,
  validateStockHistoryBars,
  type StockHistoryErrorCode,
} from './stock-history-validation';
import type { HistoryCacheRecord } from '../etf-screener/history';
import type { HistoryCacheRepository } from '../etf-screener/history-cache-storage';
import {
  getDefaultStockHistoryCacheRepository,
  persistStockHistoryCache,
  readStockHistoryCache,
  stockHistoryCacheIdentity,
} from './stock-history-cache';

export {
  STOCK_HISTORY_MIN_BARS,
  StockHistoryError,
  buildStockHistorySeries,
  normalizeStockBar,
  normalizeStockHistoryRequest,
  validateStockHistoryBars,
  type StockHistoryErrorCode,
} from './stock-history-validation';
export {
  EASTMONEY_STOCK_KLINE_URL,
  STOCK_HISTORY_PROVIDERS,
  STOCK_HISTORY_PROVIDER_COOLDOWN_MS,
  STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD,
  StockProviderCooldown,
  TENCENT_STOCK_KLINE_URL,
  createStockProviderCooldown,
  eastmoneyStockKlineUrl,
  getDefaultStockProviderCooldown,
  parseEastmoneyStockKlinePayload,
  parseTencentStockKlinePayload,
  resetStockProviderCooldown,
  tencentStockKlineUrl,
  type StockHistoryProvider,
  type StockProviderCooldownOptions,
  type StockProviderCooldownSkip,
} from './stock-history-providers';

export const STOCK_HISTORY_EVIDENCE_DIR = 'docs/evidence/stock-screener/history-adjustment-20261231';

/**
 * qfq 复权口径独立验证结论。evidenceRefsByAdjustment 指向真实证据文件/章节：
 * - none：不复权对照样本与实时行情核对；
 * - qfq：4 只股票 qfq 真实原始响应 + 最新价/连续性/除权关系验证；
 * - hfq：审计文档中的 hfq 质量结论与排除理由（未声称 hfq 已验证通过）。
 */
export const STOCK_QFQ_ADJUSTMENT_VERIFICATION: StockAdjustmentVerification = Object.freeze({
  status: 'verified' as const,
  adjustment: STOCK_SCREENING_ADJUSTMENT,
  evidenceRefsByAdjustment: Object.freeze({
    none: Object.freeze([
      `${STOCK_HISTORY_EVIDENCE_DIR}/README.md#3-不复权口径对照`,
      `${STOCK_HISTORY_EVIDENCE_DIR}/audit.json#noneCheck`,
      `${STOCK_HISTORY_EVIDENCE_DIR}/raw/tencent-quote-sh600000.txt`,
      `${STOCK_HISTORY_EVIDENCE_DIR}/raw/tencent-newfqkline-sh600000-bfq.json`,
    ]),
    qfq: Object.freeze([
      `${STOCK_HISTORY_EVIDENCE_DIR}/README.md#2-qfq-口径独立验证`,
      `${STOCK_HISTORY_EVIDENCE_DIR}/audit.json#qfqVerification`,
      `${STOCK_HISTORY_EVIDENCE_DIR}/raw/tencent-newfqkline-sh600000-qfq.json`,
      `${STOCK_HISTORY_EVIDENCE_DIR}/raw/tencent-newfqkline-sz000001-qfq.json`,
      `${STOCK_HISTORY_EVIDENCE_DIR}/raw/tencent-newfqkline-sh600519-qfq.json`,
      `${STOCK_HISTORY_EVIDENCE_DIR}/raw/tencent-newfqkline-sz300750-qfq.json`,
    ]),
    hfq: Object.freeze([
      `${STOCK_HISTORY_EVIDENCE_DIR}/README.md#4-hfq-真实数据质量检查未采纳为已验证口径`,
      `${STOCK_HISTORY_EVIDENCE_DIR}/audit.json#hfqAudit`,
      `${STOCK_HISTORY_EVIDENCE_DIR}/raw/tencent-fqkline-sh600000-hfq.json`,
      `${STOCK_HISTORY_EVIDENCE_DIR}/raw/tencent-newfqkline-sh600000-hfq.json`,
    ]),
  }),
});

/** 每个请求口径的验证状态：只有 qfq（STOCK_SCREENING_ADJUSTMENT）已验证。 */
export function stockAdjustmentVerificationFor(adjustment: StockAdjustment): StockAdjustmentVerification {
  if (adjustment === STOCK_SCREENING_ADJUSTMENT) {
    return STOCK_QFQ_ADJUSTMENT_VERIFICATION;
  }
  if (adjustment === 'hfq') {
    return Object.freeze({
      status: 'unknown' as const,
      reason: 'HFQ_NOT_VERIFIED: 腾讯旧 fqkline/get hfq 最新行实测异常（sh600000 2026-12-31 由 151.596 跳至 109.77，-27.59%）；newfqkline/get hfq 与旧接口前 640 行一致但无独立行情锚点，本批不采纳为已验证筛选口径',
    });
  }
  return Object.freeze({
    status: 'unknown' as const,
    reason: 'NONE_NOT_ADOPTED: 本批仅以真实证据验证 qfq 为股票筛选口径；none 仅作对照样本，不作为筛选复权口径',
  });
}

export interface StockHistoryFetchOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** 测试注入；默认 fetchWithTransientRetry（内部走 fetchWithTauriTransport）。 */
  readonly fetchImpl?: StockHistoryFetchImpl;
  readonly now?: () => Date;
  /**
   * 历史缓存仓库；缺省复用与 ETF 扫描共享同一 IndexedDB 的默认单例
   * （环境不支持 IndexedDB 时自动关闭缓存），`null` 显式关闭缓存。
   */
  readonly cacheRepository?: HistoryCacheRepository | null;
  /**
   * Provider 级传输故障退避；缺省使用进程内单例，`null` 显式关闭。
   * 仅对连续/明确的 Provider 级传输或账户故障生效，不改变 Provider 优先级与回退语义。
   */
  readonly providerCooldown?: StockProviderCooldown | null;
}

const SHANGHAI_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** 当前交易日按 Asia/Shanghai 本地日历日；未来 K 线以该日期为界。 */
export function shanghaiTradingDate(now: Date): string {
  const valid = Number.isFinite(now.getTime()) ? now : new Date();
  const formatted = SHANGHAI_DATE_FORMATTER.format(valid);
  return isIsoDate(formatted) ? formatted : new Date().toISOString().slice(0, 10);
}

function failureResult(
  code: string,
  exchange: StockExchange,
  adjustment: StockAdjustment,
  reason: StockHistoryErrorCode,
  error: string,
): StockHistoryResult {
  return Object.freeze({
    ok: false as const,
    code,
    exchange,
    adjustment,
    error,
    reason,
  });
}

function failureReason(failures: ReadonlyArray<{ readonly code: StockHistoryErrorCode }>): StockHistoryErrorCode {
  if (failures.length === 0) return 'ALL_PROVIDERS_FAILED';
  const first = failures[0].code;
  return failures.every((failure) => failure.code === first) ? first : 'ALL_PROVIDERS_FAILED';
}

/**
 * 获取股票复权日线历史（符合共享契约 StockHistoryLoader）。不抛网络/解析异常，
 * 失败返回明确 ok:false（含 reason 错误码与逐 Provider 错误说明）。
 */
export async function fetchStockDailyHistory(
  request: StockHistoryRequest,
  options: StockHistoryFetchOptions = {},
): Promise<StockHistoryResult> {
  let normalized;
  try {
    normalized = normalizeStockHistoryRequest(request);
  } catch (error) {
    const failure = error instanceof StockHistoryError
      ? error
      : new StockHistoryError('INVALID_REQUEST', error instanceof Error ? error.message : String(error));
    return failureResult(
      typeof request?.code === 'string' ? request.code : '',
      (request?.exchange ?? 'SSE') as StockExchange,
      (request?.adjustment ?? STOCK_SCREENING_ADJUSTMENT) as StockAdjustment,
      failure.code,
      failure.message,
    );
  }
  const { code, exchange, adjustment } = normalized;
  const signal = options.signal ?? request.signal;
  const now = options.now ?? (() => new Date());
  const nowValue = now();
  const fetchedAt = (Number.isFinite(nowValue.getTime()) ? nowValue : new Date()).toISOString();
  const today = shanghaiTradingDate(nowValue);

  if (signal?.aborted) {
    return failureResult(code, exchange, adjustment, 'ABORTED', '请求已取消');
  }

  const cacheRepository = options.cacheRepository === null
    ? undefined
    : options.cacheRepository ?? getDefaultStockHistoryCacheRepository();
  const staleCaches = new Map<string, HistoryCacheRecord>();
  if (cacheRepository) {
    // 同一交易日复用：按 Provider 优先级逐个读取各自身份缓存，任何 Provider 已有本交易日
    // 成功探测的完整有效缓存即直接返回（该缓存自身来源/parser/fetchedAt 如实回填，不发网络）。
    for (const provider of STOCK_HISTORY_PROVIDERS) {
      if (signal?.aborted) {
        return failureResult(code, exchange, adjustment, 'ABORTED', '请求已取消');
      }
      const identity = stockHistoryCacheIdentity(normalized, provider);
      const cached = await readStockHistoryCache(cacheRepository, identity, today);
      if (signal?.aborted) {
        return failureResult(code, exchange, adjustment, 'ABORTED', '请求已取消');
      }
      if (cached.status === 'hit' && cached.record) {
        try {
          const sourceUrl = provider.buildUrl(code, exchange, adjustment);
          provider.assertSourceAdjustment(sourceUrl, adjustment);
          const history: StockHistorySeries = buildStockHistorySeries({
            code,
            exchange,
            adjustment,
            provider: provider.provider,
            parserVersion: provider.parserVersion,
            sourceUrl,
            // 不伪造成当前时间：复用缓存时必须返回该缓存实际抓取时间。
            fetchedAt: cached.record.fetchedAt,
            bars: cached.record.bars,
            adjustmentVerification: stockAdjustmentVerificationFor(adjustment),
          });
          return Object.freeze({ ok: true as const, history });
        } catch {
          // 记录无法组装为契约序列视为不可复用的 miss，继续后续 Provider。
        }
      } else if (cached.status === 'stale' && cached.record) {
        staleCaches.set(provider.id, cached.record);
      }
    }
  }
  const providerCooldown = resolveStockProviderCooldown(options.providerCooldown);
  const failures: Array<{ provider: string; code: StockHistoryErrorCode; message: string }> = [];
  for (const provider of STOCK_HISTORY_PROVIDERS) {
    if (signal?.aborted) {
      return failureResult(code, exchange, adjustment, 'ABORTED', '请求已取消');
    }
    const cooldownSkip = providerCooldown?.activeSkip(provider.id);
    if (cooldownSkip) {
      // 该 Provider 处于短 cooldown：直接按同等传输失败记录并继续下一 Provider 回退。
      failures.push({
        provider: provider.id,
        code: cooldownSkip.code,
        message: `${provider.provider}传输故障冷却中，已跳过重复请求（${cooldownSkip.message}）`,
      });
      continue;
    }
    const identity = stockHistoryCacheIdentity(normalized, provider);
    const staleCache = staleCaches.get(provider.id);
    if (signal?.aborted) {
      return failureResult(code, exchange, adjustment, 'ABORTED', '请求已取消');
    }
    try {
      const sourceUrl = provider.buildUrl(code, exchange, adjustment);
      provider.assertSourceAdjustment(sourceUrl, adjustment);
      const payload = await fetchStockHistoryPayload(provider, sourceUrl, {
        signal,
        timeoutMs: options.timeoutMs,
        fetchImpl: options.fetchImpl,
        providerCooldown: providerCooldown ?? null,
      });
      const parsed = provider.parse(payload, { code, exchange, adjustment });
      const bars = validateStockHistoryBars(parsed, { today });
      if (signal?.aborted) {
        return failureResult(code, exchange, adjustment, 'ABORTED', '请求已取消');
      }
      const seriesBars = cacheRepository
        ? await persistStockHistoryCache({
          repository: cacheRepository,
          identity,
          bars,
          fetchedAt,
          today,
          ...(staleCache ? { cached: staleCache } : {}),
        })
        : bars;
      if (signal?.aborted) {
        return failureResult(code, exchange, adjustment, 'ABORTED', '请求已取消');
      }
      const history: StockHistorySeries = buildStockHistorySeries({
        code,
        exchange,
        adjustment,
        provider: provider.provider,
        parserVersion: provider.parserVersion,
        sourceUrl,
        fetchedAt,
        bars: seriesBars,
        adjustmentVerification: stockAdjustmentVerificationFor(adjustment),
      });
      return Object.freeze({ ok: true as const, history });
    } catch (error) {
      if (signal?.aborted) {
        return failureResult(code, exchange, adjustment, 'ABORTED', '请求已取消');
      }
      const failure = error instanceof StockHistoryError
        ? error
        : new StockHistoryError('PROVIDER_HTTP_ERROR', error instanceof Error ? error.message : String(error));
      if (failure.code === 'ABORTED') {
        return failureResult(code, exchange, adjustment, 'ABORTED', failure.message);
      }
      failures.push({ provider: provider.id, code: failure.code, message: failure.message });
    }
  }

  return failureResult(
    code,
    exchange,
    adjustment,
    failureReason(failures),
    `股票复权历史获取失败（${failures.map((failure) => `${failure.provider}: ${failure.message}`).join('；')}）`,
  );
}
