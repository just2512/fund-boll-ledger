import { invoke } from '@tauri-apps/api/core';
import { fetchWithTauriTransport } from './etf-screener/eastmoney-request';
import { summarizeMacdPeriods, unavailableMacdPeriod, type MacdMultiTimeframeState, type MacdPeriodState, type MacdInterval } from './macd';
import { calculateTechnicalStateSnapshot, unavailableTechnicalState } from './technical-state/engine';
import { normalizeConfirmedTechnicalSeries } from './technical-state/series';
import { bollStateConfigFor } from './technical-state/config';
import type { TechnicalMultiTimeframeState, TechnicalNormalizationResult, TechnicalStateSnapshot } from './technical-state/types';
import { formatIsoDateDay, mondayEpochDay, monthIndexOfIsoDate, parseIsoDateDay } from './iso-date';

export type QuoteSource = '东方财富' | '腾讯行情' | '百度行情' | 'BaoStock';

export interface BollBands {
  upper: string;
  middle: string;
  lower: string;
  period: 20;
  standardDeviations: 2;
  tradingDate: string;
  currentPriceApplied: boolean;
}

/** Internal bounds used only for live weekly/monthly position calculations; not displayed as price inputs. */
export interface BollPositionBounds {
  upper: string;
  lower: string;
}

export type BollInterval = 'daily' | 'weekly' | 'monthly';

export interface DailyClose {
  date: string;
  close: string | number;
  /** Present only when the same provider supplies a full daily OHLCV record. */
  open?: number;
  high?: number;
  low?: number;
  volume?: number;
  /** Provider amount in CNY; BaoStock's native contract is yuan. */
  amount?: number;
}

export interface MarketQuote {
  code: string;
  name?: string;
  price: string;
  previousClose: string;
  changePercent: number;
  source: QuoteSource;
  quotedAt?: string;
  tradingDate?: string;
  fetchedAt: string;
  boll?: BollBands;
  bollError?: string;
  weeklyBollRange?: BollPositionBounds;
  weeklyBollRangeError?: string;
  monthlyBollRange?: BollPositionBounds;
  monthlyBollRangeError?: string;
  macd?: MacdMultiTimeframeState;
  /** Confirmed-history BOLL/MACD outputs; transient quote data, not persisted ledger state. */
  technicalState?: TechnicalMultiTimeframeState;
}

export interface MarketQuoteRequest {
  code: string;
  market: '沪市' | '深市' | '其他/未确认';
}

export function marketQuoteRequestKey(request: MarketQuoteRequest): string {
  return request.market + ':' + request.code.trim();
}

const REQUEST_TIMEOUT_MS = 3500;
const BAOSTOCK_SINGLE_DAY_TIMEOUT_MS = 15_000;
// Provisional whole-request deadline for a first-time full-history BaoStock
// request (startDate === '2000-01-01'). Calibration is MISSING: no measured
// full-request timings (success or p99) exist in this repository. Rust bounds
// only connect (8 s per address) and each read poll (250 ms); one request is
// login plus up to MAX_PAGES = 4 pages. 4 × 15 s incremental allowance plus
// connect margin gives 120 s, leaving headroom for a legitimate multi-page
// full history while bounding a hung provider. Replace with a measured
// deadline once real full-request timings are recorded.
const BAOSTOCK_FULL_HISTORY_TIMEOUT_MS = 120_000;
const BOLL_PERIOD = 20;
const BOLL_STANDARD_DEVIATIONS = 2;

function parsePositiveNumber(value: unknown, field: string): number {
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== ''
      ? Number(value.trim())
      : Number.NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error('行情字段无效：' + field);
  return parsed;
}

function formatPrice(value: number): string {
  if (!Number.isFinite(value) || value <= 0) throw new Error('计算出的价格无效');
  // Prices are positive. The tiny epsilon avoids binary floating-point drift at decimal halves.
  const scaled = value * 1000;
  const rounded = Math.floor(scaled + 0.5 + Number.EPSILON * Math.max(1, Math.abs(scaled)) * 2);
  return (rounded / 1000).toFixed(3);
}

function roundPercent(value: number): number {
  const rounded = Math.sign(value) * Math.round(Math.abs(value) * 100 + Number.EPSILON) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function marketPrefix(code: string, market: MarketQuoteRequest['market']): 'sh' | 'sz' {
  if (market === '沪市') return 'sh';
  if (market === '深市') return 'sz';
  return /^[569]/.test(code) ? 'sh' : 'sz';
}

function eastmoneyMarket(code: string, market: MarketQuoteRequest['market']): '0' | '1' {
  return marketPrefix(code, market) === 'sh' ? '1' : '0';
}

interface SourceTimestamp {
  date: string;
  time?: string;
}

function shanghaiParts(now: Date): Record<'year' | 'month' | 'day' | 'hour' | 'minute' | 'second', string> {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second') };
}

// Calendar digits: 14=yyyymmddhhmmss, 12=yyyymmddhhmm, 8=yyyymmdd. Returns null when not a plausible date.
function calendarFromDigits(digits: string): SourceTimestamp | null {
  const year = digits.slice(0, 4);
  const month = digits.slice(4, 6);
  const day = digits.slice(6, 8);
  if (Number(year) < 2000 || Number(year) > 2100 || Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > 31) return null;
  const date = year + '-' + month + '-' + day;
  if (digits.length >= 14) {
    const hour = digits.slice(8, 10);
    const minute = digits.slice(10, 12);
    const second = digits.slice(12, 14);
    if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
    return { date, time: hour + ':' + minute + ':' + second };
  }
  if (digits.length === 12) {
    const hour = digits.slice(8, 10);
    const minute = digits.slice(10, 12);
    if (Number(hour) > 23 || Number(minute) > 59) return null;
    return { date, time: hour + ':' + minute + ':00' };
  }
  return { date };
}

// Eastmoney f86 is a Unix epoch: 10 digits = seconds, 13 digits = milliseconds.
function epochFromDigits(digits: string): SourceTimestamp | null {
  const value = Number(digits);
  if (!Number.isFinite(value) || value <= 0) return null;
  const seconds = digits.length === 13 ? Math.floor(value / 1000) : value;
  if (seconds < 946684800 || seconds > 4102444800) return null; // outside 2000..2100
  const parts = shanghaiParts(new Date(seconds * 1000));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}:${parts.second}` };
}

function parseSourceTimestamp(value: unknown): SourceTimestamp | null {
  if (value === null || value === undefined || value === '') return null;
  const raw = String(value).trim();
  const digits = raw.replace(/\D/g, '');
  if (digits.length !== raw.length) return null;
  if (digits.length === 14 || digits.length === 12 || digits.length === 8) return calendarFromDigits(digits);
  // 10/13 digits: Eastmoney f86 is a Unix epoch (seconds/millis). Calendar yyyymmddhh readings
  // are never produced by our sources; preferring epoch also defuses the 2033-2036 window where
  // an epoch prefix would coincidentally parse as a valid calendar date.
  if (digits.length === 10 || digits.length === 13) return epochFromDigits(digits) ?? calendarFromDigits(digits);
  if (digits.length === 6) {
    const hour = digits.slice(0, 2);
    const minute = digits.slice(2, 4);
    const second = digits.slice(4, 6);
    if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
    // hhmmss carries no date; stamping it with "today" would forge a trading date for BOLL
    // merging (weekend refresh would inject a ghost bar), so keep the time display only.
    return { date: '', time: hour + ':' + minute + ':' + second };
  }
  return null;
}

function tradingDateFrom(value: unknown): string | undefined {
  const parsed = parseSourceTimestamp(value);
  return parsed?.date ? parsed.date : undefined;
}

function parseMarketTime(value: unknown): string | undefined {
  const parsed = parseSourceTimestamp(value);
  if (!parsed) return undefined;
  // Dateless hhmmss stamps show time only; the full form carries the source trading date.
  return parsed.time ? (parsed.date ? `${parsed.date} ${parsed.time}（北京时间）` : `${parsed.time}（北京时间）`) : (parsed.date ? `${parsed.date}（北京时间）` : undefined);
}

async function requestText(url: string, headers?: Record<string, string>, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) throw new Error('行情请求已取消');
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchWithTauriTransport(url, { cache: 'no-store', signal: controller.signal, ...(headers ? { headers } : {}) });
    if (!response.ok) throw new Error('行情服务返回 HTTP ' + response.status);
    return await response.text();
  } catch (error) {
    if (signal?.aborted) throw new Error('行情请求已取消');
    if (controller.signal.aborted) throw new Error('行情请求超时');
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function requestBaiduText(path: string, params: URLSearchParams, signal?: AbortSignal): Promise<string> {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
    Accept: 'application/vnd.finance-web.v1+json',
    Referer: 'https://finance.baidu.com/',
  };
  const query = params.toString();
  // Baidu returns HTTP 200 with a business-level 403 ({"code":403,"isCaptchaEnabled":true,"msg":"hit risk"});
  // treating that as a success would skip the CDN proxy retry. Detect it and fail so the proxy is attempted.
  const isCaptchaBlocked = (raw: string): boolean => raw.includes('"isCaptchaEnabled":true') || raw.includes('"hit risk"') || raw.includes('"code":403');
  const request = async (url: string): Promise<string> => {
    const raw = await requestText(url, headers, signal);
    if (isCaptchaBlocked(raw)) throw new Error('百度风控拦截（403 hit risk）');
    return raw;
  };
  try {
    return await request('https://finance.pae.baidu.com' + path + '?' + query);
  } catch (directError) {
    const proxyUrl = 'https://sp0.baidu.com/5LMDcjW6BwF3otqbppnN2DJv/finance.pae.baidu.com' + path + '?' + query;
    try {
      return await request(proxyUrl);
    } catch (proxyError) {
      throw new Error(
        '百度直连失败：' + (directError instanceof Error ? directError.message : '未知错误') +
        '；百度 CDN 代理失败：' + (proxyError instanceof Error ? proxyError.message : '未知错误'),
      );
    }
  }
}

function createQuote(
  code: string,
  name: string | undefined,
  priceValue: unknown,
  closeValue: unknown,
  timeValue: unknown,
  source: QuoteSource,
): MarketQuote {
  const price = parsePositiveNumber(priceValue, '最新价');
  const previousClose = parsePositiveNumber(closeValue, '昨日收盘价');
  const now = new Date();
  return {
    code,
    name,
    price: formatPrice(price),
    previousClose: formatPrice(previousClose),
    changePercent: roundPercent(((price - previousClose) / previousClose) * 100),
    source,
    quotedAt: parseMarketTime(timeValue),
    tradingDate: tradingDateFrom(timeValue),
    fetchedAt: now.toLocaleString('zh-CN', { hour12: false }),
  };
}

async function fetchEastmoneyQuote(code: string, market: MarketQuoteRequest['market'], signal?: AbortSignal): Promise<MarketQuote> {
  const secid = eastmoneyMarket(code, market) + '.' + code;
  const params = new URLSearchParams({
    secid,
    fields: 'f43,f57,f58,f60,f86',
    fltt: '2',
    invt: '2',
    _: String(Date.now()),
  });
  const raw = await requestText('https://push2.eastmoney.com/api/qt/stock/get?' + params.toString(), undefined, signal);
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new Error('东方财富返回内容不是有效 JSON');
  }
  if (!payload || typeof payload !== 'object') throw new Error('东方财富未返回行情对象');
  const data = (payload as { data?: unknown }).data;
  if (!data || typeof data !== 'object') throw new Error('东方财富未返回该基金行情');
  const row = data as Record<string, unknown>;
  if (String(row.f57 ?? '').trim() !== code) throw new Error('东方财富返回代码与当前基金不一致');
  const name = typeof row.f58 === 'string' && row.f58.trim() ? row.f58.trim() : undefined;
  return createQuote(code, name, row.f43, row.f60, row.f86, '东方财富');
}

/** Tencent quote carries a trusted source timestamp (fields[30]) and has GBK-encoded multi-byte names. */
async function fetchTencentQuote(code: string, market: MarketQuoteRequest['market'], signal?: AbortSignal): Promise<MarketQuote> {
  const symbol = marketPrefix(code, market) + code;
  if (signal?.aborted) throw new Error('行情请求已取消');
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchWithTauriTransport('https://qt.gtimg.cn/q=' + symbol + '&_=' + String(Date.now()), { cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error('腾讯行情服务返回 HTTP ' + response.status);
    const buffer = await response.arrayBuffer();
    // GBK decoding must treat multi-byte sequences atomically so a 0x7E second byte
    // never masquerades as the "~" field separator.
    const raw = new TextDecoder('gbk').decode(buffer);
    const match = raw.match(/=\s*"([\s\S]*?)"\s*;/);
    if (!match) throw new Error('腾讯行情返回格式无法识别');
    const fields = match[1].split('~');
    if (String(fields[2] ?? '').trim() !== code) throw new Error('腾讯行情返回代码与当前基金不一致');
    if (fields.length < 33) throw new Error('腾讯行情字段不完整');
    const name = fields[1]?.trim() || undefined;
    return createQuote(code, name, fields[3], fields[4], fields[30], '腾讯行情');
  } catch (error) {
    if (signal?.aborted) throw new Error('行情请求已取消');
    if (controller.signal.aborted) throw new Error('行情请求超时');
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', onAbort);
  }
}

const TENCENT_QUOTE_BATCH_SIZE = 50;
const TENCENT_QUOTE_BATCH_CONCURRENCY = 4;

/**
 * Fetch missing Tencent fallback quotes in bounded multi-symbol requests.
 * Invalid or omitted rows are left out for the scanner's existing per-security
 * Tencent -> Baidu fallback path.
 */
export async function fetchTencentQuoteBatch(
  requests: readonly MarketQuoteRequest[],
  signal?: AbortSignal,
): Promise<Map<string, MarketQuote>> {
  const unique = new Map<string, MarketQuoteRequest>();
  for (const request of requests) {
    const code = request.code.trim();
    if (!/^\d{6}$/.test(code)) continue;
    const normalized = { code, market: request.market };
    unique.set(marketQuoteRequestKey(normalized), normalized);
  }
  const targets = [...unique.values()];
  const output = new Map<string, MarketQuote>();
  if (targets.length === 0) return output;

  const chunks: MarketQuoteRequest[][] = [];
  for (let index = 0; index < targets.length; index += TENCENT_QUOTE_BATCH_SIZE) {
    chunks.push(targets.slice(index, index + TENCENT_QUOTE_BATCH_SIZE));
  }

  for (let offset = 0; offset < chunks.length; offset += TENCENT_QUOTE_BATCH_CONCURRENCY) {
    if (signal?.aborted) throw new Error('行情请求已取消');
    const wave = chunks.slice(offset, offset + TENCENT_QUOTE_BATCH_CONCURRENCY);
    const results = await Promise.all(wave.map(async (chunk) => {
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      signal?.addEventListener('abort', onAbort, { once: true });
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const symbols = chunk.map((request) => marketPrefix(request.code, request.market) + request.code);
        const url = 'https://qt.gtimg.cn/q=' + symbols.join(',') + '&_=' + String(Date.now());
        const response = await fetchWithTauriTransport(url, { cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error('腾讯行情服务返回 HTTP ' + response.status);
        const raw = new TextDecoder('gbk').decode(await response.arrayBuffer());
        const expected = new Map(chunk.map((request) => [
          (marketPrefix(request.code, request.market) + request.code).toLowerCase(),
          request,
        ]));
        const seen = new Set<string>();
        const invalid = new Set<string>();
        const parsed = new Map<string, MarketQuote>();

        for (const line of raw.split(/[;\r\n]+/).map((value) => value.trim()).filter(Boolean)) {
          const match = line.match(/^v_([a-z0-9]+)\s*=\s*"([\s\S]*)"$/i);
          if (!match) continue;
          const request = expected.get(match[1].toLowerCase());
          if (!request) continue;
          const key = marketQuoteRequestKey(request);
          if (seen.has(key)) {
            parsed.delete(key);
            invalid.add(key);
            continue;
          }
          seen.add(key);
          const fields = match[2].split('~');
          if (String(fields[2] ?? '').trim() !== request.code || fields.length < 33) {
            invalid.add(key);
            continue;
          }
          try {
            parsed.set(key, createQuote(
              request.code,
              fields[1]?.trim() || undefined,
              fields[3],
              fields[4],
              fields[30],
              '腾讯行情',
            ));
          } catch {
            invalid.add(key);
          }
        }

        for (const key of invalid) parsed.delete(key);
        return parsed;
      } catch (error) {
        if (signal?.aborted) throw new Error('行情请求已取消');
        if (controller.signal.aborted) throw new Error('行情请求超时');
        // A failed batch is not a data verdict; the existing per-symbol fallback remains available.
        return new Map<string, MarketQuote>();
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', onAbort);
      }
    }));

    if (signal?.aborted) throw new Error('行情请求已取消');
    for (const result of results) {
      for (const [key, quote] of result) output.set(key, quote);
    }
  }
  return output;
}



function intervalPeriodKey(date: string, interval: BollInterval): string {
  if (interval === 'daily') return date;
  if (interval === 'monthly') return date.slice(0, 7);
  const parsed = new Date(`${date}T00:00:00.000Z`);
  const daysSinceMonday = (parsed.getUTCDay() + 6) % 7;
  parsed.setUTCDate(parsed.getUTCDate() - daysSinceMonday);
  return parsed.toISOString().slice(0, 10);
}

export function calculateBollBands(
  dailyCloses: DailyClose[],
  latestPrice?: string,
  latestPriceDate?: string,
  interval: BollInterval = 'daily',
): BollBands {
  const byDate = new Map<string, number>();
  for (const row of dailyCloses) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date)) continue;
    try {
      byDate.set(row.date, parsePositiveNumber(row.close, '日线收盘价'));
    } catch {
      // Ignore malformed bars; a minimum valid history is checked below.
    }
  }
  const ordered = [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, close]) => ({ date, close }));
  let currentPriceApplied = false;
  if (latestPrice && latestPriceDate) {
    try {
      const value = parsePositiveNumber(latestPrice, '最新价');
      const last = ordered.at(-1);
      const latestKey = intervalPeriodKey(latestPriceDate, interval);
      const lastKey = last ? intervalPeriodKey(last.date, interval) : undefined;
      if (last && lastKey === latestKey) {
        // Weekly/monthly candle dates can precede the live quote date; compare interval identity.
        last.close = value;
        currentPriceApplied = true;
      } else if (last && lastKey !== undefined && latestKey > lastKey) {
        ordered.push({ date: latestPriceDate, close: value });
        currentPriceApplied = true;
      }
    } catch {
      // Keep raw history when the quote is malformed.
    }
  }
  if (ordered.length < BOLL_PERIOD) {
    const intervalLabel = interval === 'daily' ? '日线交易日' : interval === 'weekly' ? '周线周期' : '月线周期';
    const intervalName = interval === 'daily' ? '日' : interval === 'weekly' ? '周' : '月';
    throw new Error(`历史${intervalLabel}不足 20 根，暂时无法计算${intervalName} BOLL(20,2)。`);
  }

  const windowCloses = ordered.slice(-BOLL_PERIOD).map((row) => row.close);
  const middle = windowCloses.reduce((sum, value) => sum + value, 0) / BOLL_PERIOD;
  const variance = windowCloses.reduce((sum, value) => sum + (value - middle) ** 2, 0) / BOLL_PERIOD;
  const standardDeviation = Math.sqrt(variance);
  return {
    upper: formatPrice(middle + BOLL_STANDARD_DEVIATIONS * standardDeviation),
    middle: formatPrice(middle),
    lower: formatPrice(middle - BOLL_STANDARD_DEVIATIONS * standardDeviation),
    period: 20,
    standardDeviations: 2,
    tradingDate: ordered[ordered.length - 1].date,
    currentPriceApplied,
  };
}

interface IntervalIndicators {
  boll?: BollBands;
  bollError?: string;
  macd: MacdPeriodState;
  technicalState: TechnicalStateSnapshot;
}
async function fetchEastmoneyCloses(code: string, market: MarketQuoteRequest['market'], interval: BollInterval, signal?: AbortSignal): Promise<DailyClose[]> {
  const secid = eastmoneyMarket(code, market) + '.' + code;
  const intervalLabel = interval === 'daily' ? '日线' : interval === 'weekly' ? '周线' : '月线';
  const params = new URLSearchParams({
    secid, fields1: 'f1,f2,f3,f4,f5,f6', fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61',
    ut: 'fa5fd1943c7b386f172d6893dbbd1d0c',
    klt: interval === 'daily' ? '101' : interval === 'weekly' ? '102' : '103',
    fqt: '0', end: '20500101', lmt: '1000', _: String(Date.now()),
  });
  const raw = await requestText('https://push2his.eastmoney.com/api/qt/stock/kline/get?' + params.toString(), undefined, signal);
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { throw new Error(`东方财富${intervalLabel}返回内容不是有效 JSON`); }
  if (!payload || typeof payload !== 'object') throw new Error(`东方财富${intervalLabel}响应无效`);
  const data = (payload as { data?: unknown }).data;
  if (!data || typeof data !== 'object') throw new Error(`东方财富未返回历史${intervalLabel}`);
  const row = data as Record<string, unknown>;
  if (String(row.code ?? '').trim() !== code) throw new Error(`东方财富${intervalLabel}代码与当前基金不一致`);
  if (!Array.isArray(row.klines)) throw new Error(`东方财富未返回${intervalLabel}列表`);
  return row.klines.flatMap((entry): DailyClose[] => {
    if (typeof entry !== 'string') return [];
    const fields = entry.split(',');
    return fields.length >= 3 ? [{ date: fields[0], close: fields[2] }] : [];
  });
}

/**
 * Tencent returns the most recent `count` bars ending at the latest available trading day.
 * Verified live on 2026-12-12: 30/100/2000 return exactly that many bars with value-identical
 * overlap, and 2001+ is rejected with `param error`, so 2000 remains the hard ceiling.
 */
function tencentDailyRequestCount(startDate?: string, endDate?: string): number {
  if (!startDate || !endDate) return 2000;
  const start = Date.parse(startDate + 'T00:00:00Z');
  const end = Date.parse(endDate + 'T00:00:00Z');
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 2000;
  const calendarDays = Math.floor((end - start) / 86_400_000) + 1;
  const estimatedCount = Math.ceil(calendarDays * 1.8) + 20;
  return Math.min(2000, Math.max(30, estimatedCount));
}

function parseTencentNumber(value: unknown, field: string, date: string): number {
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error(`腾讯${field}数值无效：${date}`);
  const text = typeof value === 'number' ? String(value) : value.trim();
  if (text === '' || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) throw new Error(`腾讯${field}数值无效：${date}`);
  const parsed = Number(text);
  if (!Number.isFinite(parsed)) throw new Error(`腾讯${field}数值无效：${date}`);
  return parsed;
}

/** Parse the verified Tencent `newfqkline/get?...bfq` day/week/month rows (no forward/back adjustment). */
function parseTencentBfqPayload(payload: unknown, symbol: string, period: string, intervalLabel: string): DailyClose[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(`腾讯${intervalLabel}响应结构无效`);
  }
  const { code, msg, data } = payload as { code?: unknown; msg?: unknown; data?: unknown };
  const msgDetail = typeof msg === 'string' ? msg.trim() : msg === undefined ? '' : String(msg);
  if (code !== 0 || msgDetail !== '') {
    throw new Error(`腾讯${intervalLabel}业务状态异常：code=${String(code)}${msgDetail ? ' ' + msgDetail : ''}`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`腾讯${intervalLabel}响应结构无效`);
  const symbolData = (data as Record<string, unknown>)[symbol];
  if (!symbolData || typeof symbolData !== 'object' || Array.isArray(symbolData)) {
    throw new Error(`腾讯未返回历史${intervalLabel}`);
  }
  const record = symbolData as Record<string, unknown>;
  if (`qfq${period}` in record || `hfq${period}` in record) {
    throw new Error(`腾讯${intervalLabel}返回了复权数据，拒绝用于不复权历史`);
  }
  const rows = record[period];
  if (!Array.isArray(rows)) throw new Error(`腾讯未返回${intervalLabel}列表`);
  if (rows.length === 0) throw new Error(`腾讯${intervalLabel}返回空列表`);
  const seenDates = new Set<string>();
  return rows.map((entry, index): DailyClose => {
    if (!Array.isArray(entry) || entry.length < 9) {
      throw new Error(`腾讯${intervalLabel}第 ${index + 1} 行字段不足`);
    }
    const dateValue = entry[0];
    const parsedDate = typeof dateValue === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateValue)
      ? new Date(dateValue + 'T00:00:00.000Z')
      : null;
    if (!parsedDate || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== dateValue) {
      throw new Error(`腾讯${intervalLabel}第 ${index + 1} 行日期无效`);
    }
    const date = dateValue;
    if (seenDates.has(date)) throw new Error(`腾讯${intervalLabel}日期重复：${date}`);
    seenDates.add(date);
    const open = parseTencentNumber(entry[1], '开盘价', date);
    const close = parseTencentNumber(entry[2], '收盘价', date);
    const high = parseTencentNumber(entry[3], '最高价', date);
    const low = parseTencentNumber(entry[4], '最低价', date);
    const volume = parseTencentNumber(entry[5], '成交量', date);
    const amountWan = parseTencentNumber(entry[8], '成交额', date);
    if (![open, high, low, close].every((value) => value > 0)) {
      throw new Error(`腾讯${intervalLabel}价格必须为正：${date}`);
    }
    if (volume < 0 || amountWan < 0) throw new Error(`腾讯${intervalLabel}成交量或成交额无效：${date}`);
    if (high < Math.max(open, low, close) || low > Math.min(open, high, close)) {
      throw new Error(`腾讯${intervalLabel} OHLC 关系无效：${date}`);
    }
    // Column 8 is the provider's native amount in 万元 (0.01 万元 = 100 yuan granularity).
    const amount = Math.round(amountWan * 10_000);
    return { date, close, open, high, low, volume, amount };
  });
}

/** Legacy Tencent close-only endpoint, kept as a compatibility fallback when the bfq shape is unusable. */
async function fetchTencentLegacyCloses(
  symbol: string,
  period: string,
  intervalLabel: string,
  count: number,
  signal?: AbortSignal,
): Promise<DailyClose[]> {
  const url = 'https://ifzq.gtimg.cn/appstock/app/kline/kline?param=' + encodeURIComponent(`${symbol},${period},,,${count}`) + '&_=' + Date.now();
  const raw = await requestText(url, undefined, signal);
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { throw new Error(`腾讯${intervalLabel}返回内容不是有效 JSON`); }
  const data = (payload as { data?: Record<string, unknown> | null }).data;
  if (!data || typeof data !== 'object' || !data[symbol] || typeof data[symbol] !== 'object') throw new Error(`腾讯未返回历史${intervalLabel}`);
  const bars = (data[symbol] as Record<string, unknown>)[period];
  if (!Array.isArray(bars)) throw new Error(`腾讯未返回${intervalLabel}列表`);
  return bars.flatMap((entry): DailyClose[] => {
    if (!Array.isArray(entry) || entry.length < 3 || typeof entry[0] !== 'string') return [];
    return [{ date: entry[0], close: String(entry[2]) }];
  });
}

/**
 * Tencent no-adjust history fallback. `newfqkline/get` with explicit `bfq` returns
 * same-source unadjusted OHLCV: [date, open, close, high, low, volume(手), {}, ?, amount(万元), ?, ?].
 * Only columns 0/1/2/3/4/5/8 are used; unknown columns are ignored. When the response
 * shape is anomalous, the legacy close-only endpoint keeps MACD available without
 * publishing partial or adjusted rows as complete OHLCV.
 */
async function fetchTencentCloses(
  code: string,
  market: MarketQuoteRequest['market'],
  interval: BollInterval,
  signal?: AbortSignal,
  startDate?: string,
  endDate?: string,
): Promise<DailyClose[]> {
  const intervalLabel = interval === 'daily' ? '日线' : interval === 'weekly' ? '周线' : '月线';
  const period = interval === 'daily' ? 'day' : interval === 'weekly' ? 'week' : 'month';
  const symbol = marketPrefix(code, market) + code;
  const count = interval === 'daily' ? tencentDailyRequestCount(startDate, endDate) : 320;
  const url = 'https://ifzq.gtimg.cn/appstock/app/newfqkline/get?param=' + encodeURIComponent(`${symbol},${period},,,${count},bfq`) + '&_=' + Date.now();
  const raw = await requestText(url, undefined, signal);
  let payload: unknown;
  let parseError: unknown;
  try {
    payload = JSON.parse(raw);
  } catch (error) {
    parseError = error;
  }
  if (!parseError) {
    try {
      return parseTencentBfqPayload(payload, symbol, period, intervalLabel);
    } catch (error) {
      parseError = error;
    }
  }
  if (signal?.aborted) throw new Error('行情请求已取消');
  try {
    return await fetchTencentLegacyCloses(symbol, period, intervalLabel, count, signal);
  } catch (legacyError) {
    if (signal?.aborted) throw new Error('行情请求已取消');
    const primary = parseError instanceof Error ? parseError.message : String(parseError);
    const legacy = legacyError instanceof Error ? legacyError.message : String(legacyError);
    throw new Error(`腾讯${intervalLabel}新接口数据结构异常（${primary}）；旧 close-only 兼容接口失败：${legacy}`);
  }
}
interface BaoStockDailyBar {
  date: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  amount: string;
}

/** BaoStock supplies a whole-series, no-adjust daily fallback with native OHLCV. */
async function fetchBaoStockCloses(
  code: string,
  market: MarketQuoteRequest['market'],
  interval: BollInterval,
  signal?: AbortSignal,
  startDate = '2000-01-01',
): Promise<DailyClose[]> {
  if (interval !== 'daily') throw new Error('BaoStock 生产回退当前仅取日线，再由现有引擎聚合周线和月线。');
  if (signal?.aborted) throw new Error('行情请求已取消');
  const parts = shanghaiParts(new Date());
  const requestId = 'baostock-' + Date.now() + '-' + Math.random().toString(36).slice(2);
  const cancelRequest = () => {
    void invoke<boolean>('cancel_baostock_request', { requestId }).catch(() => false);
  };
  const endDate = parts.year + '-' + parts.month + '-' + parts.day;
  const invocation = invoke<BaoStockDailyBar[]>('fetch_baostock_etf_daily_history', {
    requestId,
    code,
    market: marketPrefix(code, market),
    startDate,
    endDate,
  });
  // Any cache-tail increment is a small bounded request, even when its start
  // date is moved back one day to prove overlap. A first-time full-history
  // backfill is bounded by the provisional whole-request deadline as well, so
  // a hung provider cannot hold the scan open. Expiry requests the existing
  // Rust cancellation; a user abort is reported as cancellation, never as a
  // timeout.
  const isFullHistory = startDate === '2000-01-01';
  const timeoutMs = isFullHistory ? BAOSTOCK_FULL_HISTORY_TIMEOUT_MS : BAOSTOCK_SINGLE_DAY_TIMEOUT_MS;
  const timeoutMessage = isFullHistory ? 'BaoStock 全量历史请求超时' : 'BaoStock 增量请求超时';
  const bars = await new Promise<BaoStockDailyBar[]>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function settle(deliver: () => void) {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      deliver();
    }
    function onAbort() {
      settle(() => {
        cancelRequest();
        reject(new Error('行情请求已取消'));
      });
    }
    timer = setTimeout(() => settle(() => {
      cancelRequest();
      reject(new Error(timeoutMessage));
    }), timeoutMs);
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    invocation.then(
      (value) => settle(() => resolve(value)),
      (error) => settle(() => reject(error)),
    );
  });
  if (signal?.aborted) throw new Error('行情请求已取消');
  if (!Array.isArray(bars) || bars.length === 0) throw new Error('BaoStock 未返回可用的 ETF 日线历史');
  return bars.map((bar) => {
    const parse = (value: string, field: string, allowZero = false): number => {
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || (allowZero ? parsed < 0 : parsed <= 0)) {
        throw new Error(`BaoStock ${field} 数值无效：${bar.date}`);
      }
      return parsed;
    };
    return {
      date: bar.date,
      open: parse(bar.open, 'open'),
      high: parse(bar.high, 'high'),
      low: parse(bar.low, 'low'),
      close: parse(bar.close, 'close'),
      volume: parse(bar.volume, 'volume', true),
      amount: parse(bar.amount, 'amount', true),
    };
  });
}

async function fetchBaiduQuote(code: string, signal?: AbortSignal): Promise<MarketQuote> {
  const params = new URLSearchParams({
    code,
    market_type: 'ab',
    financeType: 'etf',
    group: 'quotation_minute_ab',
    pointType: 'string',
    new_Format: '1',
    finClientType: 'pc',
    query: code,
  });
  const raw = await requestBaiduText('/vapi/v1/getquotation', params, signal);
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new Error('百度行情现价返回内容不是有效 JSON');
  }
  if (!payload || typeof payload !== 'object') throw new Error('百度行情未返回现价对象');
  const envelope = payload as {
    ResultCode?: string | number;
    ResultMsg?: string;
    Result?: {
      code?: unknown;
      name?: unknown;
      stockInfo?: { code?: unknown; name?: unknown };
      cur?: { price?: unknown; increase?: unknown; ratio?: unknown };
    };
  };
  if (envelope.ResultCode !== undefined && String(envelope.ResultCode) !== '0') {
    throw new Error('百度行情现价业务错误：' + String(envelope.ResultMsg ?? envelope.ResultCode));
  }
  const result = envelope.Result;
  const cur = result?.cur;
  if (!cur) throw new Error('百度行情未返回最新价');
  const returnedCode = result?.code ?? result?.stockInfo?.code;
  if (returnedCode !== undefined && String(returnedCode).trim() !== code) {
    throw new Error('百度行情返回代码与当前基金不一致');
  }
  const price = parsePositiveNumber(cur.price, '百度最新价');
  const increaseText = String(cur.increase ?? '').replace(/,/g, '').trim();
  const increase = increaseText ? Number(increaseText) : Number.NaN;
  const ratioText = String(cur.ratio ?? '').replace('%', '').replace(/,/g, '').trim();
  const ratio = ratioText ? Number(ratioText) : Number.NaN;
  const previousClose = Number.isFinite(increase)
    ? price - increase
    : Number.isFinite(ratio) && ratio !== -100
      ? price / (1 + ratio / 100)
      : Number.NaN;
  if (!Number.isFinite(previousClose) || previousClose <= 0) {
    throw new Error('百度行情缺少可用的涨跌额/涨跌幅，无法还原昨收');
  }
  const nameValue = result?.name ?? result?.stockInfo?.name;
  const name = typeof nameValue === 'string' && nameValue.trim() ? nameValue.trim() : undefined;
  // The documented quote payload does not provide a trusted source timestamp.
  // Keep quotedAt/tradingDate empty so downstream close confirmation fails closed.
  return createQuote(code, name, price, previousClose, undefined, '百度行情');
}

interface IntervalHistory {
  bars: DailyClose[];
  source: QuoteSource;
}

/** History-depth gates mirror the enabled MACD filter periods; they are not backtest requirements. */
export interface HistoryDepthRequirements {
  minimumDailyBars?: number;
  minimumWeeklyBars?: number;
  minimumMonthlyBars?: number;
}

export interface HistoryDepthQuote {
  tradingDate?: string;
  quotedAt?: string;
}

interface HistoryDepthCoverage {
  dailyBars: number;
  weeklyBars: number;
  monthlyBars: number;
}

function mondayOfTradingWeek(date: string): string {
  const day = parseIsoDateDay(date);
  if (day !== undefined) return formatIsoDateDay(mondayEpochDay(day));
  const value = new Date(date + 'T00:00:00.000Z');
  const dayOfWeek = value.getUTCDay();
  value.setUTCDate(value.getUTCDate() - ((dayOfWeek + 6) % 7));
  return value.toISOString().slice(0, 10);
}

/** Epoch day of the Monday for `date`, matching the legacy Date normalization on impossible dates. */
function epochDayOfMonday(date: string): number {
  const day = parseIsoDateDay(date);
  if (day !== undefined) return mondayEpochDay(day);
  return Math.floor(Date.parse(mondayOfTradingWeek(date)) / 86_400_000);
}

function confirmedHistoryCoverage(
  bars: readonly DailyClose[],
  quote: HistoryDepthQuote | undefined,
): HistoryDepthCoverage {
  const tradingDate = quote?.tradingDate;
  if (!tradingDate || !/^\d{4}-\d{2}-\d{2}$/.test(tradingDate)) {
    return { dailyBars: 0, weeklyBars: 0, monthlyBars: 0 };
  }
  const quoteMonth = monthIndexOfIsoDate(tradingDate);
  const quoteWeek = epochDayOfMonday(tradingDate);
  const quotedDate = quote.quotedAt?.match(/^(\d{4}-\d{2}-\d{2})/)?.[1];
  const timeMatch = quote.quotedAt?.match(/(?:^|\s)(\d{2}):(\d{2})(?::(\d{2}))?/);
  const currentDailyBarConfirmed = quotedDate === tradingDate
    && !!timeMatch
    && Number(timeMatch[1]) * 60 + Number(timeMatch[2]) >= 15 * 60;

  const dailyDates = new Set<string>();
  const weeklyPeriods = new Set<number>();
  const monthlyPeriods = new Set<number>();
  for (const bar of bars) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(bar.date) || bar.date > tradingDate) continue;
    if (bar.date < tradingDate || currentDailyBarConfirmed) dailyDates.add(bar.date);
    const week = epochDayOfMonday(bar.date);
    if (week < quoteWeek) weeklyPeriods.add(week);
    const month = monthIndexOfIsoDate(bar.date);
    if (month < quoteMonth) monthlyPeriods.add(month);
  }
  return {
    dailyBars: dailyDates.size,
    weeklyBars: weeklyPeriods.size,
    monthlyBars: monthlyPeriods.size,
  };
}

export function hasSufficientTechnicalHistory(
  bars: readonly DailyClose[],
  quote: HistoryDepthQuote | undefined,
  requirements?: HistoryDepthRequirements,
): boolean {
  if (!requirements) return true;
  const coverage = confirmedHistoryCoverage(bars, quote);
  return (requirements.minimumDailyBars === undefined || coverage.dailyBars >= requirements.minimumDailyBars)
    && (requirements.minimumWeeklyBars === undefined || coverage.weeklyBars >= requirements.minimumWeeklyBars)
    && (requirements.minimumMonthlyBars === undefined || coverage.monthlyBars >= requirements.minimumMonthlyBars);
}

function shouldPreferDeepHistoryProvider(requirements?: HistoryDepthRequirements): boolean {
  if (!requirements) return false;
  // Tencent is capped at 2,000 daily bars. Choose BaoStock first only when the active
  // MACD requirements need more history; exact period counts still decide admission.
  const equivalentDailyBars = Math.max(
    requirements.minimumDailyBars ?? 0,
    (requirements.minimumWeeklyBars ?? 0) * 5,
    (requirements.minimumMonthlyBars ?? 0) * 21,
  );
  return equivalentDailyBars > 2_000;
}

/** One source request per interval returns both the bars and their actual provider provenance. */
async function fetchIntervalHistory(
  code: string,
  market: MarketQuoteRequest['market'],
  interval: BollInterval,
  signal?: AbortSignal,
  options: {
    allowBaoStock?: boolean;
    requirements?: HistoryDepthRequirements;
    quote?: HistoryQuoteContext;
  } = {},
): Promise<IntervalHistory> {
  const candidates: Array<{ history: IntervalHistory; dailyBars: number }> = [];
  const failures: string[] = [];
  const requirements = interval === 'daily' ? options.requirements : undefined;

  const trySource = async (
    source: QuoteSource,
    load: () => Promise<DailyClose[]>,
  ): Promise<IntervalHistory | undefined> => {
    try {
      const bars = await load();
      if (signal?.aborted) throw new Error('行情请求已取消');
      if (bars.length === 0) throw new Error('返回空历史序列');
      const history: IntervalHistory = { bars, source };
      if (hasSufficientTechnicalHistory(bars, options.quote, requirements)) return history;
      const coverage = confirmedHistoryCoverage(bars, options.quote);
      candidates.push({ history, dailyBars: coverage.dailyBars });
      failures.push(
        source + '历史深度不足（日' + coverage.dailyBars
        + '/周' + coverage.weeklyBars + '/月' + coverage.monthlyBars + '）',
      );
      return undefined;
    } catch (error) {
      if (signal?.aborted) throw new Error('行情请求已取消');
      failures.push(source + '失败：' + (error instanceof Error ? error.message : '未知错误'));
      return undefined;
    }
  };

  const eastmoney = await trySource(
    '东方财富',
    () => fetchEastmoneyCloses(code, market, interval, signal),
  );
  if (eastmoney) return eastmoney;

  const useBaoStockFirst = shouldPreferDeepHistoryProvider(requirements);
  const fallbackSources: Array<{ source: QuoteSource; load: () => Promise<DailyClose[]> }> = [];
  if (options.allowBaoStock) {
    const baoStock = { source: 'BaoStock' as const, load: () => fetchBaoStockCloses(code, market, interval, signal) };
    const tencent = { source: '腾讯行情' as const, load: () => fetchTencentCloses(code, market, interval, signal) };
    fallbackSources.push(...(useBaoStockFirst ? [baoStock, tencent] : [tencent, baoStock]));
  } else {
    fallbackSources.push({ source: '腾讯行情', load: () => fetchTencentCloses(code, market, interval, signal) });
  }
  for (const candidate of fallbackSources) {
    const selected = await trySource(candidate.source, candidate.load);
    if (selected) return selected;
  }

  if (candidates.length > 0) {
    // If all providers are shallow, keep the widest single-provider series. The configured
    // evaluator will mark periods below the user's minBars as unjudgeable.
    candidates.sort((left, right) => right.dailyBars - left.dailyBars);
    return candidates[0].history;
  }

  throw new Error(
    failures.join('；') + '；百度历史实测为前复权，不能用于 ETF 不复权序列，已拒绝混用。',
  );
}

export interface HistoryQuoteContext extends HistoryDepthQuote {
  code: string;
  source: QuoteSource;
}

function normalizeIntervalHistory(history: IntervalHistory, quote: HistoryQuoteContext, interval: BollInterval): TechnicalNormalizationResult {
  return normalizeConfirmedTechnicalSeries({
    interval,
    bars: history.bars,
    source: history.source,
    quote: { tradingDate: quote.tradingDate, quotedAt: quote.quotedAt, quoteSource: quote.source },
  });
}

export type NoAdjustHistoryProvider = 'BaoStock' | '腾讯行情';

/** Select provider order from the existing active filter's depth; no fixed monthly threshold. */
export function noAdjustHistoryProviderOrder(
  requirements?: HistoryDepthRequirements,
): NoAdjustHistoryProvider[] {
  return shouldPreferDeepHistoryProvider(requirements)
    ? ['BaoStock', '腾讯行情']
    : ['腾讯行情', 'BaoStock'];
}

/** Fetch exactly one no-adjust provider. Used by provider-keyed cache and manual scan. */
export type NoAdjustTechnicalHistoryResult = TechnicalNormalizationResult & {
  /** Original fields from the same provider, date-aligned to the normalized series. */
  sourceBars: readonly DailyClose[];
};

export async function fetchNoAdjustTechnicalHistoryFromProvider(
  request: MarketQuoteRequest,
  quote: HistoryQuoteContext,
  provider: NoAdjustHistoryProvider,
  signal?: AbortSignal,
  startDate = '2000-01-01',
): Promise<NoAdjustTechnicalHistoryResult> {
  if (signal?.aborted) throw new Error('行情请求已取消');
  if (quote.code !== request.code.trim()) throw new Error('现价代码与历史 K 线请求代码不一致');
  const bars = provider === 'BaoStock'
    ? await fetchBaoStockCloses(request.code.trim(), request.market, 'daily', signal, startDate)
    : await fetchTencentCloses(request.code.trim(), request.market, 'daily', signal, startDate, quote.tradingDate);
  if (signal?.aborted) throw new Error('行情请求已取消');
  if (!bars.length) throw new Error(provider + '未返回有效不复权日线');
  const normalized = normalizeIntervalHistory({ bars, source: provider }, quote, 'daily');
  return { ...normalized, sourceBars: bars };
}

async function fetchIntervalIndicators(code: string, market: MarketQuoteRequest['market'], quote: MarketQuote, interval: BollInterval, signal?: AbortSignal): Promise<IntervalIndicators> {
  const history = await fetchIntervalHistory(code, market, interval, signal);
  let boll: BollBands | undefined;
  let bollError: string | undefined;
  if (!quote.tradingDate) {
    bollError = '现价源未提供可信交易日期，不能将现价合并到已确认 K 线计算 BOLL。';
  } else {
    try { boll = calculateBollBands(history.bars, quote.price, quote.tradingDate, interval); }
    catch (error) { bollError = error instanceof Error ? error.message : 'BOLL 计算失败'; }
  }

  const normalized = normalizeIntervalHistory(history, quote, interval);
  const technicalState = normalized.validity === 'VALID'
    ? calculateTechnicalStateSnapshot(normalized.series, bollStateConfigFor(interval), quote.source)
    : unavailableTechnicalState(interval, normalized.validity, normalized.reason, history.source, quote.source);
  return { boll, bollError, macd: technicalState.macd, technicalState };
}

/** Fetch a trusted fallback quote without retrying the already-failed Eastmoney endpoint. */
export async function fetchLatestFallbackQuote(
  request: MarketQuoteRequest,
  signal?: AbortSignal,
): Promise<MarketQuote> {
  const code = request.code.trim();
  if (!/^\d{6}$/.test(code)) throw new Error('请先在基金档案中填写有效的 6 位场内基金代码。');

  let tencentError: Error;
  try {
    return await fetchTencentQuote(code, request.market, signal);
  } catch (error) {
    if (signal?.aborted) throw new Error('行情请求已取消');
    tencentError = error instanceof Error ? error : new Error('腾讯行情请求失败');
  }

  try {
    return await fetchBaiduQuote(code, signal);
  } catch (error) {
    if (signal?.aborted) throw new Error('行情请求已取消');
    const baiduError = error instanceof Error ? error : new Error('百度行情请求失败');
    throw new Error(`腾讯失败：${tencentError.message}；百度失败：${baiduError.message}`);
  }
}

export async function fetchLatestQuote(request: MarketQuoteRequest, signal?: AbortSignal): Promise<MarketQuote> {
  const code = request.code.trim();
  if (!/^\d{6}$/.test(code)) throw new Error('请先在基金档案中填写有效的 6 位场内基金代码。');

  let eastmoneyError: Error;
  try {
    return await fetchEastmoneyQuote(code, request.market, signal);
  } catch (error) {
    if (signal?.aborted) throw new Error('行情请求已取消');
    eastmoneyError = error instanceof Error ? error : new Error('东方财富请求失败');
  }

  try {
    return await fetchLatestFallbackQuote(request, signal);
  } catch (error) {
    if (signal?.aborted) throw new Error('行情请求已取消');
    const fallbackError = error instanceof Error ? error : new Error('备用行情请求失败');
    throw new Error(`东方财富失败：${eastmoneyError.message}；${fallbackError.message}。请检查基金代码或网络连接。`);
  }
}
/** Fetch and normalize one interval with the same quote-confirmation rules as the production market-data path. */
export async function fetchConfirmedTechnicalHistory(
  request: MarketQuoteRequest,
  interval: BollInterval,
  quote?: MarketQuote,
  signal?: AbortSignal,
  options: { allowBaoStock?: boolean; requirements?: HistoryDepthRequirements } = {},
): Promise<TechnicalNormalizationResult> {
  const currentQuote = quote ?? await fetchLatestQuote(request, signal);
  if (currentQuote.code !== request.code.trim()) throw new Error('现价代码与历史 K 线请求代码不一致');
  const history = await fetchIntervalHistory(request.code.trim(), request.market, interval, signal, { ...options, quote: currentQuote });
  return normalizeIntervalHistory(history, currentQuote, interval);
}

export async function fetchLatestMarketData(request: MarketQuoteRequest): Promise<MarketQuote> {
  const quote = await fetchLatestQuote(request);
  const code = request.code.trim();
  const [daily, weekly, monthly] = await Promise.allSettled([
    fetchIntervalIndicators(code, request.market, quote, 'daily'),
    fetchIntervalIndicators(code, request.market, quote, 'weekly'),
    fetchIntervalIndicators(code, request.market, quote, 'monthly'),
  ]);
  const errorText = (reason: unknown, fallback: string) => reason instanceof Error ? reason.message : fallback;
  const failed = (interval: MacdInterval, reason: unknown): MacdPeriodState =>
    unavailableMacdPeriod(interval, errorText(reason, '历史 K 线不可用'));
  const dailyData = daily.status === 'fulfilled' ? daily.value : undefined;
  const weeklyData = weekly.status === 'fulfilled' ? weekly.value : undefined;
  const monthlyData = monthly.status === 'fulfilled' ? monthly.value : undefined;
  const macd = summarizeMacdPeriods({
    daily: dailyData?.macd ?? failed('daily', daily.status === 'rejected' ? daily.reason : '日线指标不可用'),
    weekly: weeklyData?.macd ?? failed('weekly', weekly.status === 'rejected' ? weekly.reason : '周线指标不可用'),
    monthly: monthlyData?.macd ?? failed('monthly', monthly.status === 'rejected' ? monthly.reason : '月线指标不可用'),
  });
  const failedTechnicalState = (interval: MacdInterval, reason: unknown): TechnicalStateSnapshot =>
    unavailableTechnicalState(interval, 'UNAVAILABLE', errorText(reason, interval + '历史 K 线不可用'), undefined, quote.source);
  const technicalState: TechnicalMultiTimeframeState = {
    daily: dailyData?.technicalState ?? failedTechnicalState('daily', daily.status === 'rejected' ? daily.reason : '日线指标不可用'),
    weekly: weeklyData?.technicalState ?? failedTechnicalState('weekly', weekly.status === 'rejected' ? weekly.reason : '周线指标不可用'),
    monthly: monthlyData?.technicalState ?? failedTechnicalState('monthly', monthly.status === 'rejected' ? monthly.reason : '月线指标不可用'),
  };
  const dailyBollError = dailyData?.bollError ?? (daily.status === 'rejected' ? errorText(daily.reason, '日 BOLL 数据不可用，未能计算 BOLL。') : undefined);
  const weeklyBollError = weekly.status === 'rejected' ? errorText(weekly.reason, '周 BOLL 数据不可用，未能计算周 BOLL 区间位置。') : weeklyData?.bollError;
  const monthlyBollError = monthly.status === 'rejected' ? errorText(monthly.reason, '月 BOLL 数据不可用，未能计算月 BOLL 区间位置。') : monthlyData?.bollError;
  return {
    ...quote,
    ...(dailyData?.boll ? { boll: dailyData.boll } : {}),
    ...(dailyBollError ? { bollError: dailyBollError } : {}),
    ...(weeklyData?.boll ? { weeklyBollRange: { upper: weeklyData.boll.upper, lower: weeklyData.boll.lower } } : {}),
    ...(weeklyBollError ? { weeklyBollRangeError: weeklyBollError } : {}),
    ...(monthlyData?.boll ? { monthlyBollRange: { upper: monthlyData.boll.upper, lower: monthlyData.boll.lower } } : {}),
    ...(monthlyBollError ? { monthlyBollRangeError: monthlyBollError } : {}),
    macd,
    technicalState,
  };
}
