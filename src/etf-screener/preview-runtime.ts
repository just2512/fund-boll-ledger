/** P7 盘中预览 —— 手动运行时、可信报价与只读已确认历史缓存。
 *
 * 不做定时/轮询、本地时间判断、自动交易、账本写入或缓存覆盖。
 * 预览只读取已确认历史缓存（IndexedDB）与人工触发的可信报价。
 */
import { fetchOfficialEtfScanUniverse, type ScanUniverseItem } from './official-scan-universe';
import {
  eastmoneyEtfScanQuoteKey,
  fetchEastmoneyEtfScanQuotes,
  type EastmoneyEtfScanQuote,
} from './eastmoney-scan-source';
import {
  FALLBACK_PARSER_VERSION,
  cacheIdentity,
  getDefaultHistoryCacheRepository,
} from './manual-scan';
import {
  historyCacheIdentityKey,
  type HistoryCacheRepository,
} from './history-cache-storage';
import type { HistoryCacheRecord, HistoryCacheValidation } from './history';
import { mapLimit } from './batch';
import { isIsoDate } from '../iso-date';
import {
  fetchTencentQuoteBatch,
  marketQuoteRequestKey,
  type MarketQuote,
  type MarketQuoteRequest,
} from '../market-data';
import {
  buildPreviewScanRow,
  buildPreviewSnapshotFromRows,
  buildUnavailablePreviewRow,
} from './preview-scan';
import type { ScanInputRow } from './scan-engine';
import type { EtfScanRow, EtfScanSnapshot } from './types';

export const PREVIEW_CANCELLED_MESSAGE = 'ETF 盘中预览已取消';

export interface PreviewRuntimeDependencies {
  loadUniverse: (signal: AbortSignal) => Promise<{ rows: ScanUniverseItem[] }>;
  loadQuotes: (
    items: readonly ScanUniverseItem[],
    signal: AbortSignal,
  ) => Promise<ReadonlyMap<string, EastmoneyEtfScanQuote>>;
  getHistoryCacheRepository: () => HistoryCacheRepository;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function marketRequest(item: ScanUniverseItem): MarketQuoteRequest {
  return { code: item.code, market: item.exchange === 'SH' ? '沪市' : '深市' };
}

/** 仅供预览使用：必须同时具备可信交易日期/时间与有限正数最新价。 */
export function isPreviewUsableQuote(
  quote: EastmoneyEtfScanQuote | undefined,
): quote is EastmoneyEtfScanQuote & { price: number } {
  return Boolean(
    quote
    && isIsoDate(quote.tradingDate)
    && typeof quote.quoteTime === 'string'
    && quote.quoteTime.trim() !== ''
    && typeof quote.price === 'number'
    && Number.isFinite(quote.price)
    && quote.price > 0,
  );
}

function parseTencentPrice(value: string | undefined): number | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * 默认预览报价：东方财富批量（f43 最新价）→ 缺失/无效 price 的标的走腾讯批量回退。
 * 局部失败只留下对应 unavailable 行，不判定整体网络；百度无可信时间，不用于预览。
 */
export async function loadPreviewQuotes(
  items: readonly ScanUniverseItem[],
  signal: AbortSignal,
): Promise<Map<string, EastmoneyEtfScanQuote>> {
  if (signal.aborted) throw new Error(PREVIEW_CANCELLED_MESSAGE);
  const quotes = new Map<string, EastmoneyEtfScanQuote>();

  let eastmoney = new Map<string, EastmoneyEtfScanQuote>();
  try {
    eastmoney = await fetchEastmoneyEtfScanQuotes(items, signal);
  } catch {
    if (signal.aborted) throw new Error(PREVIEW_CANCELLED_MESSAGE);
    // 局部/批量失败不判定整体网络，留给腾讯回退逐只补齐。
  }
  if (signal.aborted) throw new Error(PREVIEW_CANCELLED_MESSAGE);
  for (const [key, quote] of eastmoney) {
    if (isPreviewUsableQuote(quote)) quotes.set(key, quote);
  }

  const missing = new Map<string, ScanUniverseItem>();
  for (const item of items) {
    const key = eastmoneyEtfScanQuoteKey(item);
    if (!quotes.has(key) && !missing.has(key)) missing.set(key, item);
  }
  if (missing.size === 0) return quotes;

  let tencent = new Map<string, MarketQuote>();
  try {
    tencent = await fetchTencentQuoteBatch([...missing.values()].map(marketRequest), signal);
  } catch {
    if (signal.aborted) throw new Error(PREVIEW_CANCELLED_MESSAGE);
    // 腾讯局部失败只让对应标的保持缺失，不判定整体网络。
  }
  if (signal.aborted) throw new Error(PREVIEW_CANCELLED_MESSAGE);
  for (const [key, item] of missing) {
    const quote = tencent.get(marketQuoteRequestKey(marketRequest(item)));
    if (!quote || quote.source !== '腾讯行情' || !quote.tradingDate || !quote.quotedAt) continue;
    const price = parseTencentPrice(quote.price);
    if (price === undefined) continue;
    quotes.set(key, {
      code: item.code,
      ...(quote.name ? { name: quote.name } : {}),
      tradingDate: quote.tradingDate,
      quoteTime: quote.quotedAt,
      price,
      source: '腾讯行情',
    });
  }
  return quotes;
}

export const defaultPreviewDependencies: PreviewRuntimeDependencies = {
  loadUniverse: (signal) => fetchOfficialEtfScanUniverse(signal),
  loadQuotes: (items, signal) => loadPreviewQuotes(items, signal),
  getHistoryCacheRepository: getDefaultHistoryCacheRepository,
};

type ConfirmedCacheResult =
  | { ok: true; record: HistoryCacheRecord; source: string }
  | { ok: false; reason: string };

async function findConfirmedHistory(
  item: ScanUniverseItem,
  repository: HistoryCacheRepository | undefined,
  repositoryError: string | undefined,
  signal: AbortSignal,
): Promise<ConfirmedCacheResult> {
  if (!repository) {
    return { ok: false, reason: `读取已确认历史缓存失败：${repositoryError ?? '历史缓存仓库不可用'}` };
  }
  const identities: Array<{ identity: ReturnType<typeof cacheIdentity>; source: string }> = [
    { identity: cacheIdentity(item), source: '东方财富' },
    ...Object.entries(FALLBACK_PARSER_VERSION).map(([provider, parserVersion]) => ({
      identity: cacheIdentity(item, provider, parserVersion),
      source: provider,
    })),
  ];
  let lastReason = 'cache_missing';
  const candidates: Array<{ record: HistoryCacheRecord; source: string }> = [];
  let batch: ReadonlyMap<string, HistoryCacheValidation> | undefined;
  if (repository.loadMany) {
    try {
      batch = await repository.loadMany(identities.map((entry) => entry.identity));
    } catch {
      batch = undefined;
    }
  }
  if (signal.aborted) throw new Error(PREVIEW_CANCELLED_MESSAGE);
  for (const entry of identities) {
    let validation: HistoryCacheValidation;
    if (batch !== undefined) {
      validation = batch.get(historyCacheIdentityKey(entry.identity))
        ?? { valid: false, reason: 'cache_missing' };
    } else {
      try {
        validation = await repository.load(entry.identity);
      } catch (error) {
        lastReason = `cache_error:${errorMessage(error)}`;
        if (signal.aborted) throw new Error(PREVIEW_CANCELLED_MESSAGE);
        continue;
      }
    }
    if (signal.aborted) throw new Error(PREVIEW_CANCELLED_MESSAGE);
    if (!validation.valid) {
      lastReason = validation.reason;
      continue;
    }
    if (validation.record.historyComplete === false) {
      lastReason = 'cache_incomplete';
      continue;
    }
    if (validation.record.bars.length === 0) {
      lastReason = 'cache_empty';
      continue;
    }
    candidates.push({ record: validation.record, source: entry.source });
  }
  if (candidates.length === 0) {
    return { ok: false, reason: `无有效已确认历史缓存（${lastReason}）` };
  }
  // 同一行的已确认序列必须单一来源：取最深的有效完整缓存，长度相同保留东方财富优先。
  candidates.sort((left, right) => right.record.bars.length - left.record.bars.length);
  const best = candidates[0];
  return { ok: true, record: best.record, source: best.source };
}

function baseInput(
  item: ScanUniverseItem,
  quote: EastmoneyEtfScanQuote | undefined,
): ScanInputRow {
  return {
    code: item.code,
    name: quote?.name ?? item.name,
    exchange: item.exchange,
    assetClass: item.assetClass,
    marketScope: item.marketScope,
    ...(item.listingDate && item.listingDate !== 'unknown' ? { listingDate: item.listingDate } : {}),
    instrumentStatus: item.instrumentStatus,
    ...(item.benchmark ? { benchmark: item.benchmark } : {}),
    ...(item.classificationSource && typeof item.classificationSource !== 'string'
      ? { classificationSource: item.classificationSource }
      : {}),
    ...(item.sourceEvidence ? { sourceEvidence: item.sourceEvidence } : {}),
    daily: [],
    ...(quote ? {
      quoteSource: quote.source ?? '东方财富',
      tradingDate: quote.tradingDate,
      ...(quote.quoteTime ? { quoteTime: quote.quoteTime } : {}),
    } : {}),
  };
}

/**
 * 用户手动触发的盘中预览：读取官方 ETF 池与可信报价，只读 IndexedDB 已确认历史缓存，
 * 产出 mode=preview 临时快照。绝不调用 repository.save，不改写 confirmed 数据。
 */
export async function runManualIntradayPreview(
  signal: AbortSignal,
  dependencies: PreviewRuntimeDependencies = defaultPreviewDependencies,
): Promise<EtfScanSnapshot> {
  if (signal.aborted) throw new Error(PREVIEW_CANCELLED_MESSAGE);

  let universe: { rows: ScanUniverseItem[] };
  try {
    universe = await dependencies.loadUniverse(signal);
  } catch (error) {
    if (signal.aborted) throw new Error(PREVIEW_CANCELLED_MESSAGE);
    throw error;
  }
  if (signal.aborted) throw new Error(PREVIEW_CANCELLED_MESSAGE);
  const items = universe.rows;
  if (items.length === 0) {
    throw new Error('沪深交易所官方 ETF 池为空，拒绝生成空预览结果');
  }

  let quoteMap: ReadonlyMap<string, EastmoneyEtfScanQuote> = new Map();
  let quoteError: string | undefined;
  try {
    quoteMap = await dependencies.loadQuotes(items, signal);
  } catch (error) {
    if (signal.aborted) throw new Error(PREVIEW_CANCELLED_MESSAGE);
    quoteError = errorMessage(error);
  }
  if (signal.aborted) throw new Error(PREVIEW_CANCELLED_MESSAGE);

  const usableQuotes = new Map<string, EastmoneyEtfScanQuote & { price: number }>();
  for (const item of items) {
    const key = eastmoneyEtfScanQuoteKey(item);
    const quote = quoteMap.get(key);
    if (isPreviewUsableQuote(quote)) usableQuotes.set(key, quote);
  }
  const asOf = [...usableQuotes.values()]
    .map((quote) => quote.tradingDate)
    .sort()
    .at(-1);
  if (!asOf) {
    const suffix = quoteError ? `（报价源错误：${quoteError}）` : '';
    throw new Error(`ETF 盘中预览全部不可用：没有可信交易日期与有效最新价的报价${suffix}`);
  }

  let repository: HistoryCacheRepository | undefined;
  let repositoryError: string | undefined;
  try {
    repository = dependencies.getHistoryCacheRepository();
  } catch (error) {
    repositoryError = errorMessage(error);
  }
  if (signal.aborted) throw new Error(PREVIEW_CANCELLED_MESSAGE);

  const results = await mapLimit(
    items,
    4,
    async (item): Promise<EtfScanRow> => {
      if (signal.aborted) throw new Error(PREVIEW_CANCELLED_MESSAGE);
      const key = eastmoneyEtfScanQuoteKey(item);
      const quote = usableQuotes.get(key);
      const rawQuote = quoteMap.get(key);
      const input = baseInput(item, quote ?? rawQuote);
      if (!quote) {
        const reason = quoteError
          ? `无可用盘中报价（缺少可信交易日期/时间或有效最新价）：${quoteError}`
          : '无可用盘中报价（缺少可信交易日期/时间或有效最新价）';
        return buildUnavailablePreviewRow(input, reason);
      }
      if (quote.tradingDate !== asOf) {
        return buildUnavailablePreviewRow(
          input,
          `报价交易日期 ${quote.tradingDate} 与预览 asOf ${asOf} 不一致，拒绝混合日期`,
        );
      }
      try {
        const history = await findConfirmedHistory(item, repository, repositoryError, signal);
        if (!history.ok) return buildUnavailablePreviewRow(input, history.reason);
        const previewInput: ScanInputRow = {
          ...input,
          daily: history.record.bars,
          historySource: history.source,
        };
        return buildPreviewScanRow(
          previewInput,
          { date: quote.tradingDate, price: quote.price, quoteTime: quote.quoteTime },
          asOf,
        );
      } catch (error) {
        if (signal.aborted) throw new Error(PREVIEW_CANCELLED_MESSAGE);
        return buildUnavailablePreviewRow(input, `构造盘中预览行失败：${errorMessage(error)}`);
      }
    },
    signal,
  );
  if (signal.aborted) throw new Error(PREVIEW_CANCELLED_MESSAGE);

  const rows = results.map((result, index) => {
    if (result.ok) return result.value;
    const item = items[index];
    const quote = quoteMap.get(eastmoneyEtfScanQuoteKey(item));
    const reason = result.cancelled
      ? PREVIEW_CANCELLED_MESSAGE
      : `构造盘中预览行失败：${errorMessage(result.error)}`;
    return buildUnavailablePreviewRow(baseInput(item, quote), reason);
  });

  const availableRows = rows.filter((row) => row.periods.daily.status !== 'unavailable');
  if (availableRows.length === 0) {
    const details = rows.slice(0, 8)
      .map((row) => `${row.code}: ${row.issues[0] ?? row.periods.daily.reason ?? '不可用'}`)
      .join('；');
    throw new Error(`ETF 盘中预览全部不可用：${details}`);
  }
  return buildPreviewSnapshotFromRows(asOf, rows);
}

/** UI 纯状态助手：预览模式或过期 confirmed 结果都不得执行账本写入。 */
export function previewWriteBlocked(isPreviewMode: boolean, snapshotStale: boolean): boolean {
  return isPreviewMode || snapshotStale;
}

/** UI 纯状态助手：手动刷新扫描与盘中预览互斥，退出预览后恢复 confirmed 刷新。 */
export function canStartConfirmedRefresh(state: {
  scanning: boolean;
  previewing: boolean;
  hasPreview: boolean;
}): boolean {
  return !state.scanning && !state.previewing && !state.hasPreview;
}

export function canStartManualPreview(state: {
  previewing: boolean;
  scanning: boolean;
}): boolean {
  return !state.previewing && !state.scanning;
}

/** UI 纯状态助手：预览成功显示临时快照，退出预览恢复之前的 confirmed 快照。 */
export function resolvePreviewDisplaySnapshot<Confirmed, Preview>(
  confirmed: Confirmed | null,
  preview: Preview | null,
): Confirmed | Preview | null {
  return preview ?? confirmed;
}
