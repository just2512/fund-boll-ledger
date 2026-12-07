import type { DailyBar } from './history';
import type { ScanInputRow } from './scan-engine';

const EASTMONEY_SOURCE = '东方财富';
const PAGE_SIZE = 1000;
const MAX_BARS = 2500;

type Exchange = 'SH' | 'SZ';

interface EastmoneyQuote {
  code: string;
  name?: string;
  tradingDate: string;
  quoteTime: string;
}

function shanghaiTimestamp(value: unknown): { date: string; time: string } {
  const raw = String(value ?? '').trim();
  if (!/^\d{10,13}$/.test(raw)) throw new Error('东方财富报价缺少可信源端时间戳');
  const seconds = raw.length === 13 ? Number(raw) / 1000 : Number(raw);
  const date = new Date(seconds * 1000);
  if (!Number.isFinite(date.getTime())) throw new Error('东方财富报价时间戳无效');
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  const tradingDate = `${get('year')}-${get('month')}-${get('day')}`;
  return { date: tradingDate, time: `${tradingDate} ${get('hour')}:${get('minute')}:${get('second')}（北京时间）` };
}

export function parseEastmoneyScanQuote(payload: unknown, expectedCode: string): EastmoneyQuote {
  if (!payload || typeof payload !== 'object') throw new Error('东方财富报价响应无效');
  const data = (payload as { data?: unknown }).data;
  if (!data || typeof data !== 'object') throw new Error('东方财富未返回报价数据');
  const row = data as Record<string, unknown>;
  if (String(row.f57 ?? '').trim() !== expectedCode) throw new Error('东方财富报价代码不匹配');
  const stamp = shanghaiTimestamp(row.f86);
  return {
    code: expectedCode,
    ...(typeof row.f58 === 'string' && row.f58.trim() ? { name: row.f58.trim() } : {}),
    tradingDate: stamp.date,
    quoteTime: stamp.time,
  };
}

function isIsoCalendarDate(value: string | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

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
    return { date, close };
  });
}

async function eastmoneyJson(url: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, { cache: 'no-store', signal });
  if (!response.ok) throw new Error(`东方财富行情 HTTP ${response.status}`);
  try { return await response.json(); } catch { throw new Error('东方财富返回内容不是有效 JSON'); }
}

function previousCalendarDay(date: string): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() - 1);
  return value.toISOString().slice(0, 10).replace(/-/g, '');
}

/** ETF 扫描专用：报价和历史都固定使用东方财富；任何一端失败都拒绝跨源拼接。 */
export async function fetchEastmoneyEtfScanInput(
  code: string,
  exchange: Exchange,
  name = code,
  signal?: AbortSignal,
): Promise<ScanInputRow> {
  const normalizedCode = code.trim();
  if (!/^\d{6}$/.test(normalizedCode)) throw new Error('ETF 代码必须是 6 位数字');
  const secid = (exchange === 'SH' ? '1.' : '0.') + normalizedCode;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal?.aborted) throw new Error('ETF 扫描已取消');
  signal?.addEventListener('abort', onAbort, { once: true });
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const quoteParams = new URLSearchParams({ secid, fields: 'f57,f58,f86', _: String(Date.now()) });
    const quotePayload = await eastmoneyJson('https://push2.eastmoney.com/api/qt/stock/get?' + quoteParams, controller.signal);
    const quote = parseEastmoneyScanQuote(quotePayload, normalizedCode);
    const bars = new Map<string, DailyBar>();
    let end = '20500101';
    for (let page = 0; page < 20 && bars.size < MAX_BARS; page += 1) {
      const params = new URLSearchParams({
        secid, fields1: 'f1,f2,f3,f4,f5,f6',
        fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61',
        ut: 'fa5fd1943c7b386f172d6893dbbd1d0c', klt: '101', fqt: '0',
        end, lmt: String(Math.min(PAGE_SIZE, MAX_BARS - bars.size)), _: String(Date.now()),
      });
      const payload = await eastmoneyJson('https://push2his.eastmoney.com/api/qt/stock/kline/get?' + params, controller.signal);
      const pageBars = parseEastmoneyScanDailyPage(payload, normalizedCode);
      for (const bar of pageBars) bars.set(bar.date, bar);
      if (pageBars.length < PAGE_SIZE) break;
      const oldest = pageBars[0]?.date;
      if (!oldest) break;
      const nextEnd = previousCalendarDay(oldest);
      if (nextEnd >= end) throw new Error('东方财富历史分页游标未向前推进');
      end = nextEnd;
    }
    const daily = [...bars.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-MAX_BARS);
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
  } catch (error) {
    if (signal?.aborted) throw new Error('ETF 扫描已取消');
    if (controller.signal.aborted) throw new Error('东方财富 ETF 扫描行情请求超时');
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', onAbort);
  }
}
