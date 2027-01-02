import { OHLCV_FIELDS, hasCompleteOhlcv, type DailyBar } from './history';
import type { ScanInputRow } from './scan-engine';
import { fetchWithTransientRetry } from './eastmoney-request';
import { runWithEastmoneyRequestLimit } from './eastmoney-request-limit';
import { isIsoDate } from '../iso-date';

const EASTMONEY_SOURCE = '东方财富';
const PAGE_SIZE = 1000;
const MAX_BARS = 2500;

/** A full bulk-quote outage is suppressed briefly across manual scans in this app process. */
const BULK_QUOTE_FAILURE_COOLDOWN_MS = 5 * 60 * 1000;
let bulkQuoteFailureUntil = 0;

type Exchange = 'SH' | 'SZ';

export interface EastmoneyEtfScanQuote {
  code: string;
  name?: string;
  tradingDate: string;
  quoteTime: string;
  /** 最新价 f43；缺失或非法时省略，供腾讯回退接手（仅 P7 预览使用）。 */
  price?: number;
  source?: '东方财富' | '腾讯行情';
}

export interface EastmoneyEtfDailyHistoryCheckpoint {
  bars: DailyBar[];
  historyComplete: boolean;
  nextPageEnd?: string;
}

export interface EastmoneyEtfDailyHistoryOptions {
  resume?: { bars: readonly DailyBar[]; nextPageEnd: string };
  onCheckpoint?: (checkpoint: EastmoneyEtfDailyHistoryCheckpoint) => void | Promise<void>;
}

/** A string retains the existing incremental-overlap request contract. */
export type EastmoneyEtfDailyHistoryRequest = string | EastmoneyEtfDailyHistoryOptions;

const SHANGHAI_TIMESTAMP_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function shanghaiTimestamp(value: unknown): { date: string; time: string } {
  const raw = String(value ?? '').trim();
  if (!/^\d{10,13}$/.test(raw)) throw new Error('东方财富报价缺少可信源端时间戳');
  const seconds = raw.length === 13 ? Number(raw) / 1000 : Number(raw);
  const date = new Date(seconds * 1000);
  if (!Number.isFinite(date.getTime())) throw new Error('东方财富报价时间戳无效');
  const parts = SHANGHAI_TIMESTAMP_FORMATTER.formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  const tradingDate = `${get('year')}-${get('month')}-${get('day')}`;
  return { date: tradingDate, time: `${tradingDate} ${get('hour')}:${get('minute')}:${get('second')}（北京时间）` };
}

export interface EastmoneyEtfScanQuoteTarget {
  code: string;
  exchange: Exchange;
}

export function eastmoneyEtfScanQuoteKey(target: EastmoneyEtfScanQuoteTarget): string {
  return `${target.exchange}:${normalizeCode(target.code)}`;
}

function parsePositivePrice(value: unknown): number | undefined {
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== ''
      ? Number(value.trim())
      : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parseScanQuoteRow(
  code: string,
  nameValue: unknown,
  timestampValue: unknown,
  priceValue?: unknown,
): EastmoneyEtfScanQuote {
  const stamp = shanghaiTimestamp(timestampValue);
  const name = typeof nameValue === 'string' ? nameValue.trim() : '';
  const price = parsePositivePrice(priceValue);
  return {
    code,
    ...(name ? { name } : {}),
    tradingDate: stamp.date,
    quoteTime: stamp.time,
    ...(price !== undefined ? { price } : {}),
  };
}

export function parseEastmoneyScanQuoteBatch(
  payload: unknown,
  expectedTargets: readonly EastmoneyEtfScanQuoteTarget[],
): Map<string, EastmoneyEtfScanQuote> {
  if (!payload || typeof payload !== 'object') throw new Error('东方财富批量报价响应无效');
  const data = (payload as { data?: unknown }).data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('东方财富批量报价缺少 data');
  }
  const diff = (data as Record<string, unknown>).diff;
  if (!Array.isArray(diff)) throw new Error('东方财富批量报价缺少 data.diff');

  const expected = new Map<string, EastmoneyEtfScanQuoteTarget>();
  for (const target of expectedTargets) {
    const key = eastmoneyEtfScanQuoteKey(target);
    if (expected.has(key)) throw new Error(`东方财富批量报价请求包含重复证券：${key}`);
    expected.set(key, target);
  }

  const quotes = new Map<string, EastmoneyEtfScanQuote>();
  for (const [index, value] of diff.entries()) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`东方财富批量报价第 ${index + 1} 行无效`);
    }
    const row = value as Record<string, unknown>;
    const code = String(row.f12 ?? '').trim();
    const market = String(row.f13 ?? '').trim();
    const exchange: Exchange | undefined = market === '1' ? 'SH' : market === '0' ? 'SZ' : undefined;
    if (!/^\d{6}$/.test(code) || !exchange) {
      throw new Error(`东方财富批量报价证券标识无效：${code || '(empty)'} / ${market || '(empty)'}`);
    }
    const key = `${exchange}:${code}`;
    if (!expected.has(key)) continue;
    if (quotes.has(key)) throw new Error(`东方财富批量报价证券重复：${key}`);
    try {
      quotes.set(key, parseScanQuoteRow(code, row.f14, row.f124, row.f43));
    } catch {
      // A missing/invalid timestamp is not a trusted quote. Leave it absent so
      // the existing per-symbol stock/get request can retrieve this security.
    }
  }
  return quotes;
}

/**
 * Fetch current trusted timestamps in batches. Missing or rejected rows are omitted
 * so the existing per-security quote path can retry them without weakening validation.
 */
export async function fetchEastmoneyEtfScanQuotes(
  targets: readonly EastmoneyEtfScanQuoteTarget[],
  signal?: AbortSignal,
  onBatch?: (quotes: ReadonlyMap<string, EastmoneyEtfScanQuote>) => void,
): Promise<Map<string, EastmoneyEtfScanQuote>> {
  if (signal?.aborted) throw new Error('ETF 扫描已取消');
  if (Date.now() < bulkQuoteFailureUntil) return new Map();

  const BATCH_SIZE = 50;
  let failedBatchCount = 0;
  const quotes = new Map<string, EastmoneyEtfScanQuote>();
  const unique = new Map<string, EastmoneyEtfScanQuoteTarget>();
  for (const target of targets) unique.set(eastmoneyEtfScanQuoteKey(target), {
    code: normalizeCode(target.code),
    exchange: target.exchange,
  });
  const items = [...unique.values()];
  const chunks = Array.from(
    { length: Math.ceil(items.length / BATCH_SIZE) },
    (_, index) => items.slice(index * BATCH_SIZE, (index + 1) * BATCH_SIZE),
  );

  // Submit quote batches together. The shared scheduler still enforces its
  // existing four-in-flight / 150ms-start-spacing limits across all callers.
  // This removes avoidable per-batch RTT serialization without raising provider load.
  const batches = await Promise.all(chunks.map(async (chunk) => {
    if (signal?.aborted) throw new Error('ETF 扫描已取消');
    const secids = chunk.map((target) => securityId(target.code, target.exchange)).join(',');
    try {
      return await withEastmoneyRequest(signal, async (requestSignal) => {
        const params = new URLSearchParams({
          secids,
          fields: 'f12,f13,f14,f124,f43',
          fltt: '2',
          invt: '2',
          ut: 'bd1d9ddb04089700cf9c27f6f7426281',
          _: String(Date.now()),
        });
        const url = 'https://push2.eastmoney.com/api/qt/ulist.np/get?' + params;
        // This is an optional bulk prefetch: failed/partial batches immediately
        // fall back to the trusted Tencent quote batch in the scan coordinator.
        // Retrying each 50-symbol chunk holds an Eastmoney permit and delays failover
        // without improving coverage; single-symbol quotes and history keep normal retries.
        const batch = parseEastmoneyScanQuoteBatch(await eastmoneyJson(url, requestSignal, 1), chunk);
        onBatch?.(batch);
        return batch;
      });
    } catch (error) {
      if (signal?.aborted) throw new Error('ETF 扫描已取消');
      failedBatchCount += 1;
      // A failed/partial batch is not trusted as complete. Missing securities
      // fall back to the existing per-symbol stock/get request in the scanner.
      return undefined;
    }
  }));

  if (signal?.aborted) throw new Error('ETF 扫描已取消');
  for (const batch of batches) {
    if (!batch) continue;
    for (const [key, quote] of batch) quotes.set(key, quote);
  }

  if (chunks.length > 0 && failedBatchCount === chunks.length) {
    // Every batch failed at the transport/response boundary. The scan coordinator
    // will use Tencent for trusted timestamps; do not repeat the same full wave
    // on every manual refresh while this app process remains open.
    bulkQuoteFailureUntil = Date.now() + BULK_QUOTE_FAILURE_COOLDOWN_MS;
  } else if (failedBatchCount < chunks.length) {
    // Any successful batch proves the source is reachable; keep normal per-symbol fallback.
    bulkQuoteFailureUntil = 0;
  }
  return quotes;
}

export function parseEastmoneyScanQuote(payload: unknown, expectedCode: string): EastmoneyEtfScanQuote {
  if (!payload || typeof payload !== 'object') throw new Error('东方财富报价响应无效');
  const data = (payload as { data?: unknown }).data;
  if (!data || typeof data !== 'object') throw new Error('东方财富未返回报价数据');
  const row = data as Record<string, unknown>;
  if (String(row.f57 ?? '').trim() !== expectedCode) throw new Error('东方财富报价代码不匹配');
  return parseScanQuoteRow(expectedCode, row.f58, row.f86, row.f43);
}

function isIsoCalendarDate(value: string | undefined): value is string {
  return isIsoDate(value);
}

/**
 * Eastmoney push2his f51-f61 order:
 * f51 date, f52 open, f53 close, f54 high, f55 low, f56 volume (hands / 手,
 * 100 shares per hand), f57 amount (yuan / 元), f58 amplitude, f59 change %,
 * f60 change amount, f61 turnover. We retain f52/f54/f55/f56/f57 verbatim:
 * no unit conversion and no cross-provider OHLCV mixing. Missing or malformed
 * OHLCV leaves the bar close-only so the existing close/MACD path still works;
 * it never fabricates zero or derived OHLCV values.
 */
export function parseEastmoneyScanDailyPage(payload: unknown, expectedCode: string): DailyBar[] {
  if (!payload || typeof payload !== 'object') throw new Error('东方财富历史响应无效');
  const data = (payload as { data?: unknown }).data;
  if (!data || typeof data !== 'object') throw new Error('东方财富未返回历史日线');
  const row = data as Record<string, unknown>;
  if (String(row.code ?? '').trim() !== expectedCode) throw new Error('东方财富历史代码不匹配');
  if (!Array.isArray(row.klines)) throw new Error('东方财富历史日线列表无效');
  return row.klines.map((entry): DailyBar => {
    if (typeof entry !== 'string') throw new Error('东方财富历史日线包含非文本记录');
    const fields = entry.split(',');
    const date = fields[0]?.trim();
    const close = Number(fields[2]);
    if (!isIsoCalendarDate(date) || !Number.isFinite(close) || close <= 0) {
      throw new Error('东方财富历史日线包含无效日期或收盘价');
    }
    const bar: DailyBar = { date, close };
    const rawOhlcv = fields.slice(1).length >= 6
      ? [fields[1], fields[3], fields[4], fields[5], fields[6]].map((value) => value?.trim() ?? '')
      : [];
    if (rawOhlcv.length === 5 && rawOhlcv.every((value) => value !== '')) {
      const [open, high, low, volume, amount] = rawOhlcv.map(Number);
      const candidate: DailyBar = { date, close, open, high, low, volume, amount };
      if (hasCompleteOhlcv(candidate)) Object.assign(bar, { open, high, low, volume, amount });
    }
    return bar;
  });
}

async function eastmoneyJson(url: string, signal: AbortSignal, maxAttempts?: number): Promise<unknown> {
  const response = await fetchWithTransientRetry(
    url,
    { cache: 'no-store', signal },
    '东方财富行情',
    maxAttempts,
  );
  if (!response.ok) throw new Error(`东方财富行情 HTTP ${response.status}`);
  try { return await response.json(); } catch { throw new Error('东方财富返回内容不是有效 JSON'); }
}

function previousCalendarDay(date: string): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() - 1);
  return value.toISOString().slice(0, 10).replace(/-/g, '');
}

function normalizeCode(code: string): string {
  const normalized = code.trim();
  if (!/^\d{6}$/.test(normalized)) throw new Error('ETF 代码必须是 6 位数字');
  return normalized;
}

function securityId(code: string, exchange: Exchange): string {
  return (exchange === 'SH' ? '1.' : '0.') + normalizeCode(code);
}

async function withEastmoneyRequest<T>(
  signal: AbortSignal | undefined,
  action: (requestSignal: AbortSignal) => Promise<T>,
): Promise<T> {
  try {
    return await runWithEastmoneyRequestLimit(signal, async () => {
      if (signal?.aborted) throw new Error('ETF 扫描已取消');
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      signal?.addEventListener('abort', onAbort, { once: true });
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        return await action(controller.signal);
      } catch (error) {
        if (signal?.aborted) throw new Error('ETF 扫描已取消');
        if (controller.signal.aborted) throw new Error('东方财富 ETF 扫描行情请求超时');
        throw error;
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', onAbort);
      }
    });
  } catch (error) {
    if (signal?.aborted) throw new Error('ETF 扫描已取消');
    throw error;
  }
}

/** 只读取东方财富报价；缓存命中时无需再次下载全部历史日线。 */
export async function fetchEastmoneyEtfScanQuote(
  code: string,
  exchange: Exchange,
  signal?: AbortSignal,
): Promise<EastmoneyEtfScanQuote> {
  const normalizedCode = normalizeCode(code);
  const secid = securityId(normalizedCode, exchange);
  return withEastmoneyRequest(signal, async (requestSignal) => {
    const params = new URLSearchParams({ secid, fields: 'f57,f58,f86,f43', _: String(Date.now()) });
    const payload = await eastmoneyJson('https://push2.eastmoney.com/api/qt/stock/get?' + params, requestSignal);
    return parseEastmoneyScanQuote(payload, normalizedCode);
  });
}

/**
 * 获取东方财富不复权日线。传入 fromDate 时只请求含该日期的最新增量页，
 * 调用方必须用 updateHistoryCacheRecord 验证最新缓存尾部重叠；缺失重叠时整只重取。
 */
export async function fetchEastmoneyEtfDailyHistory(
  code: string,
  exchange: Exchange,
  signal?: AbortSignal,
  request?: EastmoneyEtfDailyHistoryRequest,
): Promise<DailyBar[]> {
  const normalizedCode = normalizeCode(code);
  const secid = securityId(normalizedCode, exchange);
  const incremental = typeof request === 'string' && Boolean(request);
  const fromDate = incremental ? request as string : undefined;
  const options = typeof request === 'object' ? request : undefined;
  const resume = options?.resume;
  if (fromDate && !isIsoCalendarDate(fromDate)) throw new Error('增量历史起始日期无效');
  if (resume) {
    const cursorDate = `${resume.nextPageEnd.slice(0, 4)}-${resume.nextPageEnd.slice(4, 6)}-${resume.nextPageEnd.slice(6, 8)}`;
    if (!/^\d{8}$/.test(resume.nextPageEnd) || !isIsoCalendarDate(cursorDate)
      || !Array.isArray(resume.bars) || resume.bars.length === 0 || resume.bars.length > MAX_BARS) {
      throw new Error('历史续跑缓存或分页游标无效');
    }
    let previousDate: string | undefined;
    for (const [index, bar] of resume.bars.entries()) {
      if (!bar || !isIsoCalendarDate(bar.date) || !Number.isFinite(bar.close) || bar.close <= 0) {
        throw new Error(`历史续跑缓存第 ${index + 1} 根日线无效`);
      }
      if (OHLCV_FIELDS.some((field) => bar[field] !== undefined) && !hasCompleteOhlcv(bar)) {
        throw new Error(`历史续跑缓存第 ${index + 1} 根日线无效`);
      }
      if (previousDate !== undefined && bar.date <= previousDate) {
        throw new Error('历史续跑缓存日线必须按日期严格升序且不得重复');
      }
      previousDate = bar.date;
    }
    if (resume.nextPageEnd >= resume.bars[0].date.replace(/-/g, '')) {
      throw new Error('历史续跑分页游标必须早于缓存中最早一根日线');
    }
  }
  if (signal?.aborted) throw new Error('ETF 扫描已取消');

  // Each page gets its own 12-second deadline; the complete backfill may span several pages.
  const bars = new Map<string, DailyBar>((resume?.bars ?? []).map((bar) => [bar.date, bar]));
  let pageEnd = resume?.nextPageEnd ?? '20500101';
  const maxPages = incremental ? 1 : 20;
  let complete = false;

  for (let page = 0; page < maxPages && bars.size < MAX_BARS; page += 1) {
    if (signal?.aborted) throw new Error('ETF 扫描已取消');
    const params = new URLSearchParams({
      secid, fields1: 'f1,f2,f3,f4,f5,f6',
      fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61',
      ut: 'fa5fd1943c7b386f172d6893dbbd1d0c', klt: '101', fqt: '0',
      beg: fromDate ? fromDate.replace(/-/g, '') : '0',
      end: pageEnd, lmt: String(Math.min(PAGE_SIZE, MAX_BARS - bars.size)), _: String(Date.now()),
    });
    const url = 'https://push2his.eastmoney.com/api/qt/stock/kline/get?' + params;
    // A one-page increment is already the smallest retry unit; a failure hands the
    // symbol to the next approved provider instead of repeating the same page.
    const payload = await withEastmoneyRequest(
      signal,
      (requestSignal) => eastmoneyJson(url, requestSignal, incremental ? 1 : undefined),
    );
    const pageBars = parseEastmoneyScanDailyPage(payload, normalizedCode);

    for (const bar of pageBars) {
      const previous = bars.get(bar.date);
      if (previous) {
        if (previous.close !== bar.close) {
          throw new Error(`东方财富历史分页日期 ${bar.date} 收盘价冲突：${previous.close} vs ${bar.close}`);
        }
        const changed = OHLCV_FIELDS.filter((field) => previous[field] !== bar[field]);
        if (changed.length) {
          throw new Error(`东方财富历史分页日期 ${bar.date} OHLCV 冲突：${changed.join(',')}`);
        }
      }
      bars.set(bar.date, bar);
    }

    // Incremental requests remain a single overlapping latest page. Full
    // backfills checkpoint each validated page before requesting older history.
    if (incremental) {
      complete = true;
      break;
    }
    if (pageBars.length === 0) {
      complete = true;
      if (bars.size > 0 && options?.onCheckpoint) {
        await options.onCheckpoint({
          bars: [...bars.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-MAX_BARS),
          historyComplete: true,
        });
      }
      break;
    }
    if (bars.size >= MAX_BARS) {
      complete = true;
      if (options?.onCheckpoint) {
        await options.onCheckpoint({
          bars: [...bars.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-MAX_BARS),
          historyComplete: true,
        });
      }
      break;
    }

    const oldest = pageBars.reduce((value, bar) => bar.date < value ? bar.date : value, pageBars[0].date);
    const nextEnd = previousCalendarDay(oldest);
    if (nextEnd >= pageEnd) throw new Error('东方财富历史分页游标未向前推进');
    if (options?.onCheckpoint) {
      await options.onCheckpoint({
        bars: [...bars.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-MAX_BARS),
        historyComplete: false,
        nextPageEnd: nextEnd,
      });
    }
    pageEnd = nextEnd;
    if (page === maxPages - 1) {
      throw new Error('东方财富历史分页达到单次请求上限，已保存分页断点；请下次手动刷新续跑');
    }
  }

  if (!complete && bars.size >= MAX_BARS) complete = true;
  if (!complete && !incremental) throw new Error('东方财富历史分页未完成，已保留可续跑断点');
  return [...bars.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-MAX_BARS);
}

/** ETF 扫描兼容入口：报价与历史都固定使用东方财富，不跨源拼接。 */
export async function fetchEastmoneyEtfScanInput(
  code: string,
  exchange: Exchange,
  name = code,
  signal?: AbortSignal,
): Promise<ScanInputRow> {
  const normalizedCode = normalizeCode(code);
  const quote = await fetchEastmoneyEtfScanQuote(normalizedCode, exchange, signal);
  const daily = await fetchEastmoneyEtfDailyHistory(normalizedCode, exchange, signal);
  if (daily.length === 0) throw new Error('东方财富未返回有效不复权日线');
  return {
    code: normalizedCode,
    name: quote.name ?? name,
    exchange,
    assetClass: 'unknown',
    marketScope: 'unknown',
    instrumentStatus: 'unknown',
    daily,
    historySource: EASTMONEY_SOURCE,
    quoteSource: EASTMONEY_SOURCE,
    quoteTime: quote.quoteTime,
    tradingDate: quote.tradingDate,
  };
}
