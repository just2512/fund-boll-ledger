/** ETF 扫描器 —— P3 腾讯同源真实周/月逐根对照（live，opt-in）。
 *
 * 普通 `npm test` 跳过；显式运行：
 *   ETF_LIVE=1 npx vitest run src/etf-screener/tencent-period-parity.live.test.ts
 *
 * 不依赖东方财富：
 *   1. fetchLatestFallbackQuote 取可信报价，quote.source 必须是「腾讯行情」，否则该证券 MISSING（不以百度替代）。
 *   2. fetchNoAdjustTechnicalHistoryFromProvider(..., '腾讯行情') 取生产不复权日线。
 *   3. 腾讯同源直连原始 day/week/month（/appstock/app/kline/kline），拒绝 qfqday/hfqday 等复权形态。
 *   4. 日期区间扩展日线必须与生产腾讯日线逐根 OHLC 重叠一致，否则拒绝作为证据。
 *   5. weekly overlap >= 160，monthly overlap >= 100；不足记 MISSING，不降门槛。
 *   6. 六只 ETF 用现有 aggregateWeekly/aggregateMonthly 聚合，与同源直连周/月逐根比较。
 *   7. selectConfirmedMacdBars 排除进行中周期；断言周期日期、lastBarDate、close、DIF、DEA、
 *      histogram、H/2 = DIF-DEA 以及最近 10 根 historyTail。
 *   8. 510300 2024-01-18 除息周期对照；588000 独立腾讯 quote+daily → confirmed snapshot，
 *      历史不足不得报 MATCH。
 *
 * 传输/语义不可验证一律 MISSING/REJECT；不 skip、不 mock、不伪造，不修改生产 Provider。
 */
declare const process: { env: Record<string, string | undefined> };

import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { aggregateWeekly, aggregateMonthly, weekKey, monthKey, type DailyBar } from './aggregate';
import {
  fetchLatestFallbackQuote,
  fetchNoAdjustTechnicalHistoryFromProvider,
  type MarketQuoteRequest,
} from '../market-data';
import {
  calculateMacdFromConfirmedSeries,
  calculateMacdHistoryFromConfirmedSeries,
  selectConfirmedMacdBars,
  type MacdHistoryPoint,
  type MacdInterval,
  type MacdPeriodState,
  type MacdQuoteContext,
} from '../macd';
import { evaluateRow } from './filter';
import { buildEtfScanRow } from './scan-engine';
import type { FilterConfig } from './types';

const HEADERS = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://gu.qq.com/' };
const TENCENT_KLINE_ENDPOINT = 'https://ifzq.gtimg.cn/appstock/app/kline/kline';
const MIN_WEEKLY_OVERLAP = 160;
const MIN_MONTHLY_OVERLAP = 100;
const EXTENSION_START = '2016-12-01';
const PRODUCTION_DAILY_COUNT = 2000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// 覆盖宽基股票、成长股票、行业、债券、商品、跨境六类真实场内 ETF。
const SAMPLE: Array<[string, 'SH' | 'SZ', string]> = [
  ['510300', 'SH', '沪深300ETF'],
  ['159915', 'SZ', '创业板ETF'],
  ['512880', 'SH', '证券ETF'],
  ['511010', 'SH', '国债ETF'],
  ['518880', 'SH', '黄金ETF'],
  ['513100', 'SH', '纳指ETF'],
];

// 官方分红公告：510300 每 10 份派 0.69 元；权益登记 2024-01-17，除息 2024-01-18。
const EX_DIVIDEND = { code: '510300', recordDate: '2024-01-17', exDate: '2024-01-18', cashPerUnit: 0.069 } as const;

interface RawBar { date: string; open: string; close: string; high: string; low: string }
interface InterfaceEvidence {
  endpoint: string;
  params: string;
  rawKey: string;
  bars: number;
  sourceFirst: string;
  sourceLast: string;
  sha256: string;
}
interface ParityEvidence {
  interval: 'weekly' | 'monthly';
  overlap: number;
  diff: number;
  lastBarDate: string;
  close: number;
  dif: number;
  dea: number;
  histogram: number;
  difMinusDea: number;
  historyTail: Array<{ date: string; close: number; dif?: number; dea?: number; histogram?: number }>;
}
interface SecurityEvidence {
  code: string;
  name: string;
  quote: { source: string; tradingDate?: string; quotedAt?: string; price: string };
  productionDaily?: InterfaceEvidence;
  extension?: InterfaceEvidence & { overlap: number; diff: number; fields: string[] };
  productionOverlap?: { overlap: number; diff: number };
  weeklyDirect?: InterfaceEvidence;
  monthlyDirect?: InterfaceEvidence;
  weekly?: ParityEvidence;
  monthly?: ParityEvidence;
  exDividend?: Record<string, unknown>;
}

function addDays(date: string, days: number): string {
  const value = new Date(date + 'T00:00:00.000Z');
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

async function requestText(url: string): Promise<string> {
  let lastError: Error | undefined;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(url, { headers: HEADERS, cache: 'no-store' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return await response.text();
    } catch (error) {
      lastError = error instanceof Error ? error : new Error('腾讯请求失败');
      if (attempt < 2) await sleep(500 * (2 ** attempt));
    }
  }
  throw lastError ?? new Error('腾讯请求失败');
}

/** 只接受 kline/kline 的原始 day/week/month；qfqday/hfqday 等一律拒绝。 */
function extractRawBars(payload: unknown, symbol: string, period: 'day' | 'week' | 'month'): unknown[] {
  const envelope = payload as { code?: unknown; msg?: unknown; data?: Record<string, unknown> | null };
  if (envelope.code !== 0) throw new Error('腾讯返回业务错误 code=' + String(envelope.code) + ' msg=' + String(envelope.msg ?? ''));
  const node = envelope.data?.[symbol];
  if (!node || typeof node !== 'object') throw new Error('腾讯未返回 ' + symbol + ' 数据节点');
  const record = node as Record<string, unknown>;
  const adjusted = Object.keys(record).filter((key) => /^(qfq|hfq)(day|week|month)$/.test(key));
  if (adjusted.length > 0) throw new Error('拒绝复权序列：' + adjusted.join(','));
  const raw = record[period];
  if (!Array.isArray(raw)) throw new Error('腾讯未返回原始 ' + period + ' 列表');
  return raw;
}

async function fetchRawKline(
  symbol: string,
  period: 'day' | 'week' | 'month',
  start: string,
  end: string,
  count: number,
): Promise<{ bars: RawBar[]; evidence: InterfaceEvidence }> {
  const params = [symbol, period, start, end, String(count)].join(',');
  const url = TENCENT_KLINE_ENDPOINT + '?param=' + encodeURIComponent(params) + '&_=' + String(Date.now());
  const text = await requestText(url);
  let payload: unknown;
  try { payload = JSON.parse(text); } catch { throw new Error('腾讯返回内容不是有效 JSON'); }
  const raw = extractRawBars(payload, symbol, period);
  const bars = raw.flatMap((entry): RawBar[] => {
    if (!Array.isArray(entry) || entry.length < 5 || typeof entry[0] !== 'string') return [];
    const [date, open, close, high, low] = entry as [string, string, string, string, string];
    return [{ date, open, close, high, low }];
  });
  if (bars.length === 0) throw new Error('腾讯原始 ' + period + ' 列表为空');
  for (const bar of bars) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(bar.date)) throw new Error('腾讯 K 线日期无效：' + bar.date);
    for (const field of ['open', 'close', 'high', 'low'] as const) {
      if (!Number.isFinite(Number(bar[field])) || Number(bar[field]) <= 0) {
        throw new Error('腾讯 ' + period + ' ' + bar.date + ' ' + field + ' 无效：' + String(bar[field]));
      }
    }
  }
  return {
    bars,
    evidence: {
      endpoint: TENCENT_KLINE_ENDPOINT,
      params,
      rawKey: period,
      bars: bars.length,
      sourceFirst: bars[0].date,
      sourceLast: bars[bars.length - 1].date,
      sha256: createHash('sha256').update(text).digest('hex'),
    },
  };
}

function assertSelected(
  bars: Array<{ date: string; close: number }>,
  interval: MacdInterval,
  context: MacdQuoteContext,
  label: string,
): { bars: Array<{ date: string; close: number }>; excludedInProgressBar: boolean } {
  const selection = selectConfirmedMacdBars(bars, interval, context);
  if (!selection.valid) throw new Error(label + ' 无法确认 K 线：' + selection.reason);
  return { bars: selection.bars, excludedInProgressBar: selection.excludedInProgressBar };
}

function keyOf(interval: 'weekly' | 'monthly'): (date: string) => string {
  return interval === 'weekly' ? weekKey : monthKey;
}

interface ParityResult {
  evidence: ParityEvidence;
  aggregateHistory: MacdHistoryPoint[];
  directHistory: MacdHistoryPoint[];
  aggregateState: MacdPeriodState;
}

/** 逐根对照聚合周期与同源直连周期，并断言 MACD 与最近 10 根 historyTail。 */
function assertParity(
  aggregateBars: DailyBar[],
  directBars: DailyBar[],
  interval: 'weekly' | 'monthly',
  name: string,
  minimumOverlap: number,
): ParityResult {
  const periodKey = keyOf(interval);
  const aggregateByKey = new Map(aggregateBars.map((bar) => [periodKey(bar.date), bar] as const));
  const directByKey = new Map(directBars.map((bar) => [periodKey(bar.date), bar] as const));
  const pairs: Array<{ aggregate: DailyBar; direct: DailyBar }> = [];
  const diffs: string[] = [];
  for (const [key, aggregate] of aggregateByKey) {
    const direct = directByKey.get(key);
    if (!direct) continue;
    pairs.push({ aggregate, direct });
    if (direct.date !== aggregate.date) diffs.push(key + ' 周期日期 聚合=' + aggregate.date + ' 直连=' + direct.date);
    if (Math.abs(direct.close - aggregate.close) > 1e-9) {
      diffs.push(key + ' 收盘 聚合=' + aggregate.close + ' 直连=' + direct.close);
    }
  }
  if (diffs.length > 0) throw new Error(name + ' ' + interval + ' 逐根不一致：' + diffs.slice(0, 8).join('；'));
  if (pairs.length < minimumOverlap) {
    throw new Error(name + ' ' + interval + ' MISSING：有效重叠 ' + pairs.length + ' < ' + minimumOverlap);
  }

  const aggregateSeriesBars = pairs.map(({ aggregate }) => aggregate);
  const directSeriesBars = pairs.map(({ aggregate, direct }) => ({ date: aggregate.date, close: direct.close }));
  const calculate = (bars: Array<{ date: string; close: number }>) => {
    const series = {
      interval,
      asOfDate: bars[bars.length - 1].date,
      bars,
      excludedInProgressBar: false,
    };
    return {
      state: calculateMacdFromConfirmedSeries(series),
      history: calculateMacdHistoryFromConfirmedSeries(series),
    };
  };
  const aggregateResult = calculate(aggregateSeriesBars);
  const directResult = calculate(directSeriesBars);
  expect(aggregateResult.state.availability, name + ' ' + interval + ' 聚合 MACD').toBe('ready');
  expect(directResult.state.availability, name + ' ' + interval + ' 直连 MACD').toBe('ready');

  for (const field of ['barsUsed', 'asOfDate', 'emaSeedDate'] as const) {
    expect(directResult.state[field], name + ' ' + interval + ' ' + field)
      .toBe(aggregateResult.state[field]);
  }
  for (const field of ['dif', 'dea', 'histogram'] as const) {
    expect(directResult.state[field], name + ' ' + interval + ' ' + field)
      .toBeCloseTo(aggregateResult.state[field] as number, 10);
  }
  const lastAggregate = pairs[pairs.length - 1].aggregate;
  expect(aggregateResult.state.asOfDate, name + ' ' + interval + ' lastBarDate').toBe(lastAggregate.date);
  expect(aggregateResult.state.barsUsed, name + ' ' + interval + ' barCount').toBe(pairs.length);
  for (const pair of pairs) {
    expect(pair.direct.date, name + ' ' + interval + ' 周期日期').toBe(pair.aggregate.date);
    expect(pair.direct.close, name + ' ' + interval + ' close').toBeCloseTo(pair.aggregate.close, 10);
  }

  const assertHistogramIdentity = (state: MacdPeriodState, label: string) => {
    const dif = state.dif as number;
    const dea = state.dea as number;
    const histogram = state.histogram as number;
    expect(histogram / 2, label + ' H/2 = DIF-DEA').toBeCloseTo(dif - dea, 10);
  };
  assertHistogramIdentity(aggregateResult.state, name + ' ' + interval + ' 聚合');
  assertHistogramIdentity(directResult.state, name + ' ' + interval + ' 直连');

  const tail = (history: MacdHistoryPoint[]) => history.slice(-10).map((point) => ({
    date: point.date,
    close: point.close,
    dif: point.dif,
    dea: point.dea,
    histogram: point.histogram,
  }));
  const aggregateTail = tail(aggregateResult.history);
  expect(aggregateTail, name + ' ' + interval + ' historyTail 长度').toHaveLength(10);
  expect(tail(directResult.history), name + ' ' + interval + ' historyTail')
    .toEqual(aggregateTail);
  expect(aggregateTail[aggregateTail.length - 1].date, name + ' ' + interval + ' historyTail lastBarDate')
    .toBe(lastAggregate.date);
  expect(aggregateTail[aggregateTail.length - 1].close, name + ' ' + interval + ' historyTail close')
    .toBeCloseTo(lastAggregate.close, 10);

  const state = aggregateResult.state;
  return {
    evidence: {
      interval,
      overlap: pairs.length,
      diff: 0,
      lastBarDate: lastAggregate.date,
      close: lastAggregate.close,
      dif: state.dif as number,
      dea: state.dea as number,
      histogram: state.histogram as number,
      difMinusDea: (state.dif as number) - (state.dea as number),
      historyTail: aggregateTail,
    },
    aggregateHistory: aggregateResult.history,
    directHistory: directResult.history,
    aggregateState: aggregateResult.state,
  };
}

function assertExDividendEvent(
  parity: ParityResult,
  interval: 'weekly' | 'monthly',
  exDate: string,
  name: string,
): void {
  const periodKey = keyOf(interval)(exDate);
  const aggregatePoint = parity.aggregateHistory.find((point) => keyOf(interval)(point.date) === periodKey);
  const directPoint = parity.directHistory.find((point) => keyOf(interval)(point.date) === periodKey);
  if (!aggregatePoint || !directPoint) {
    throw new Error(name + ' ' + interval + ' 除息周期 ' + periodKey + ' 不在对照交集中');
  }
  expect(directPoint.date, name + ' ' + interval + ' 除息周期日期').toBe(aggregatePoint.date);
  for (const field of ['close', 'dif', 'dea', 'histogram'] as const) {
    const aggregateValue = aggregatePoint[field];
    const directValue = directPoint[field];
    expect(aggregateValue, name + ' ' + interval + ' 除息周期聚合 ' + field).toBeTypeOf('number');
    expect(directValue, name + ' ' + interval + ' 除息周期直连 ' + field).toBeTypeOf('number');
    if (typeof aggregateValue !== 'number' || typeof directValue !== 'number') {
      throw new Error(name + ' ' + interval + ' 除息周期缺少 ' + field);
    }
    expect(directValue, name + ' ' + interval + ' 除息周期 ' + field).toBeCloseTo(aggregateValue, 10);
  }
  const aggregateHistogram = aggregatePoint.histogram as number;
  const directHistogram = directPoint.histogram as number;
  expect(aggregateHistogram / 2, name + ' ' + interval + ' 除息周期聚合 H/2 = DIF-DEA')
    .toBeCloseTo((aggregatePoint.dif as number) - (aggregatePoint.dea as number), 10);
  expect(directHistogram / 2, name + ' ' + interval + ' 除息周期直连 H/2 = DIF-DEA')
    .toBeCloseTo((directPoint.dif as number) - (directPoint.dea as number), 10);
  console.log(name + ' ' + interval + ' ex-dividend ' + exDate + ': period=' + aggregatePoint.date
    + ' close/DIF/DEA/histogram/H2 parity');
}

async function verifyEndpointShapes(): Promise<Record<string, unknown>> {
  const symbol = 'sh510300';
  const rawParams = [symbol, 'day', '', '', '5'].join(',');
  const rawUrl = TENCENT_KLINE_ENDPOINT + '?param=' + encodeURIComponent(rawParams);
  const rawText = await requestText(rawUrl);
  const rawPayload = JSON.parse(rawText) as { data?: Record<string, Record<string, unknown>> };
  const rawKeys = Object.keys(rawPayload.data?.[symbol] ?? {});
  if (!rawKeys.includes('day') || rawKeys.some((key) => /^(qfq|hfq)/.test(key))) {
    throw new Error('原始 kline/kline 形态异常：' + rawKeys.join(','));
  }
  // fqkline/get 必须携带 qfq/hfq 参数；返回 qfqday 等复权键，本测试拒绝使用。
  const fqParams = [symbol, 'day', '', '', '5', 'qfq'].join(',');
  const fqUrl = 'https://ifzq.gtimg.cn/appstock/app/fqkline/get?param=' + encodeURIComponent(fqParams);
  const fqText = await requestText(fqUrl);
  const fqPayload = JSON.parse(fqText) as { data?: Record<string, Record<string, unknown>> };
  const fqKeys = Object.keys(fqPayload.data?.[symbol] ?? {});
  if (!fqKeys.includes('qfqday')) throw new Error('fqkline/get qfq 形态异常：' + fqKeys.join(','));
  let rejected = false;
  try { extractRawBars(fqPayload, symbol, 'day'); } catch { rejected = true; }
  expect(rejected, 'qfqday 必须被原始口径解析器拒绝').toBe(true);
  return {
    raw: { endpoint: TENCENT_KLINE_ENDPOINT, params: rawParams, keys: rawKeys, sha256: createHash('sha256').update(rawText).digest('hex') },
    fq: { endpoint: 'https://ifzq.gtimg.cn/appstock/app/fqkline/get', params: fqParams, keys: fqKeys, rejected: true },
  };
}

describe.skipIf(!process.env.ETF_LIVE)('P3 腾讯同源真实周/月逐根对照', () => {
  it('六只 ETF 腾讯报价+不复权日线聚合 vs 同源直连周/月 + MACD/除息/588000', async () => {
    const failures: string[] = [];
    const evidenceRows: SecurityEvidence[] = [];
    const shapeEvidence = await verifyEndpointShapes();
    console.log('P3_TENCENT_ENDPOINT_SHAPES ' + JSON.stringify(shapeEvidence));

    for (const [code, exchange, name] of SAMPLE) {
      const symbol = (exchange === 'SH' ? 'sh' : 'sz') + code;
      const request: MarketQuoteRequest = { code, market: exchange === 'SH' ? '沪市' : '深市' };
      const evidence: SecurityEvidence = { code, name, quote: { source: '', price: '' } };
      evidenceRows.push(evidence);
      try {
        const quote = await fetchLatestFallbackQuote(request);
        evidence.quote = { source: quote.source, tradingDate: quote.tradingDate, quotedAt: quote.quotedAt, price: quote.price };
        if (quote.source !== '腾讯行情') {
          throw new Error('MISSING：报价来源 ' + quote.source + '，本测试只接受腾讯行情，不以百度替代');
        }
        if (!quote.tradingDate || !/^\d{4}-\d{2}-\d{2}$/.test(quote.tradingDate)) {
          throw new Error('MISSING：腾讯报价缺少可信交易日期');
        }
        const quoteContext: MacdQuoteContext = { tradingDate: quote.tradingDate, quotedAt: quote.quotedAt };

        // 生产腾讯不复权日线（唯一生产调用）。
        const normalized = await fetchNoAdjustTechnicalHistoryFromProvider(
          request,
          { code, source: quote.source, tradingDate: quote.tradingDate, quotedAt: quote.quotedAt },
          '腾讯行情',
          new AbortController().signal,
        );
        if (normalized.validity !== 'VALID') {
          throw new Error('MISSING：生产腾讯日线不可用 ' + normalized.validity + ' ' + normalized.reason);
        }
        const productionBars = normalized.series.bars;

        // 与生产同 URL/同参数形态的原始日线（OHLC 参考），用于重叠校验。
        const productionRaw = await fetchRawKline(symbol, 'day', '', '', PRODUCTION_DAILY_COUNT);
        evidence.productionDaily = productionRaw.evidence;
        const productionByDate = new Map(productionRaw.bars.map((bar) => [bar.date, bar] as const));
        let productionOverlap = 0;
        const productionDiffs: string[] = [];
        for (const bar of productionBars) {
          const raw = productionByDate.get(bar.date);
          if (!raw) { productionDiffs.push(bar.date + ' 生产原始日线缺失'); continue; }
          productionOverlap += 1;
          if (Math.abs(Number(raw.close) - bar.close) > 1e-9) {
            productionDiffs.push(bar.date + ' 收盘 ' + bar.close + ' vs ' + raw.close);
          }
        }
        if (productionDiffs.length > 0) {
          throw new Error('REJECT：生产归一化日线与生产原始日线不一致：' + productionDiffs.slice(0, 5).join('；'));
        }
        evidence.productionOverlap = { overlap: productionOverlap, diff: 0 };

        // 日期区间扩展：必须与生产腾讯日线逐根 OHLC 重叠一致，否则拒绝作为证据。
        const productionFirst = productionRaw.bars[0].date;
        const extension = await fetchRawKline(
          symbol, 'day', EXTENSION_START, addDays(productionFirst, 30), 1000,
        );
        const extensionOverlap = extension.bars.filter((bar) => productionByDate.has(bar.date));
        if (extensionOverlap.length < 1) {
          throw new Error('REJECT：日期区间扩展与生产腾讯日线无重叠，无法校验');
        }
        const extensionDiffs: string[] = [];
        for (const bar of extensionOverlap) {
          const production = productionByDate.get(bar.date)!;
          for (const field of ['open', 'close', 'high', 'low'] as const) {
            if (bar[field] !== production[field]) {
              extensionDiffs.push(bar.date + ' ' + field + ' 扩展=' + bar[field] + ' 生产=' + production[field]);
            }
          }
        }
        evidence.extension = {
          ...extension.evidence,
          overlap: extensionOverlap.length,
          diff: extensionDiffs.length,
          fields: ['open', 'close', 'high', 'low'],
        };
        if (extensionDiffs.length > 0) {
          throw new Error('REJECT：日期区间扩展与生产腾讯日线 OHLC 不一致：' + extensionDiffs.slice(0, 5).join('；'));
        }

        const mergedByDate = new Map<string, RawBar>();
        for (const bar of extension.bars) if (bar.date < productionFirst) mergedByDate.set(bar.date, bar);
        for (const bar of productionRaw.bars) mergedByDate.set(bar.date, bar);
        const mergedRaw = [...mergedByDate.values()].sort((left, right) => left.date.localeCompare(right.date));
        const mergedDaily: DailyBar[] = mergedRaw.map((bar) => ({ date: bar.date, close: Number(bar.close) }));
        const confirmedDaily = assertSelected(mergedDaily, 'daily', quoteContext, name);
        if (confirmedDaily.bars.length === 0) throw new Error('MISSING：没有已确认日线');

        // 同源直连周/月（原始口径，320 根与生产回退一致）。
        const weeklyRaw = await fetchRawKline(symbol, 'week', '', '', 320);
        const monthlyRaw = await fetchRawKline(symbol, 'month', '', '', 320);
        evidence.weeklyDirect = weeklyRaw.evidence;
        evidence.monthlyDirect = monthlyRaw.evidence;
        const weeklyDirect = assertSelected(
          weeklyRaw.bars.map((bar) => ({ date: bar.date, close: Number(bar.close) })),
          'weekly', quoteContext, name + ' 直连周线',
        );
        const monthlyDirect = assertSelected(
          monthlyRaw.bars.map((bar) => ({ date: bar.date, close: Number(bar.close) })),
          'monthly', quoteContext, name + ' 直连月线',
        );

        // 现有聚合函数：同一条已确认日线 → 周/月，再排除进行中周期。
        const weeklyAggregate = assertSelected(
          aggregateWeekly(confirmedDaily.bars), 'weekly', quoteContext, name + ' 聚合周线',
        );
        const monthlyAggregate = assertSelected(
          aggregateMonthly(confirmedDaily.bars), 'monthly', quoteContext, name + ' 聚合月线',
        );

        const weeklyParity = assertParity(
          weeklyAggregate.bars, weeklyDirect.bars, 'weekly', name, MIN_WEEKLY_OVERLAP,
        );
        const monthlyParity = assertParity(
          monthlyAggregate.bars, monthlyDirect.bars, 'monthly', name, MIN_MONTHLY_OVERLAP,
        );
        evidence.weekly = weeklyParity.evidence;
        evidence.monthly = monthlyParity.evidence;

        if (code === EX_DIVIDEND.code) {
          const record = productionByDate.get(EX_DIVIDEND.recordDate);
          const ex = productionByDate.get(EX_DIVIDEND.exDate);
          if (!record || !ex) throw new Error('MISSING：除息前后真实不复权日线缺失');
          const observedGap = Number(record.close) - Number(ex.close);
          expect(Number(ex.close), '除息日收盘必须低于权益登记日收盘（不复权口径）').toBeLessThan(Number(record.close));
          evidence.exDividend = {
            recordDate: EX_DIVIDEND.recordDate,
            exDate: EX_DIVIDEND.exDate,
            recordClose: Number(record.close),
            exClose: Number(ex.close),
            cashPerUnit: EX_DIVIDEND.cashPerUnit,
            observedGap,
          };
          assertExDividendEvent(weeklyParity, 'weekly', EX_DIVIDEND.exDate, name);
          assertExDividendEvent(monthlyParity, 'monthly', EX_DIVIDEND.exDate, name);
          console.log(name + ' official distribution: RMB ' + EX_DIVIDEND.cashPerUnit
            + '/unit; record=' + EX_DIVIDEND.recordDate + ' close=' + record.close
            + '; ex=' + EX_DIVIDEND.exDate + ' close=' + ex.close
            + '; observedGap=' + observedGap.toFixed(3) + '; source=Tencent kline raw');
        }
      } catch (error) {
        failures.push(name + '(' + code + ')：' + (error instanceof Error ? error.message : String(error)));
        console.error('P3_TENCENT_FAILURE ' + code + ' ' + (error instanceof Error ? error.stack ?? error.message : String(error)));
      }
    }

    // 588000：独立腾讯 quote + daily → confirmed snapshot；历史不足必须 UNKNOWN/unjudgeable，不得 MATCH。
    try {
      const request: MarketQuoteRequest = { code: '588000', market: '沪市' };
      const quote = await fetchLatestFallbackQuote(request);
      expect(quote.source, '588000 报价来源').toBe('腾讯行情');
      const normalized = await fetchNoAdjustTechnicalHistoryFromProvider(
        request,
        { code: '588000', source: quote.source, tradingDate: quote.tradingDate, quotedAt: quote.quotedAt },
        '腾讯行情',
        new AbortController().signal,
      );
      expect(normalized.validity, '588000 腾讯日线有效性').toBe('VALID');
      if (normalized.validity !== 'VALID') throw new Error('MISSING：588000 腾讯日线不可用 ' + normalized.reason);
      const row = buildEtfScanRow({
        code: '588000',
        name: '科创50ETF',
        exchange: 'SH',
        assetClass: 'stock',
        marketScope: 'domestic',
        instrumentStatus: 'active',
        daily: normalized.series.bars,
        historySource: '腾讯行情',
        quoteSource: quote.source,
        quoteTime: quote.quotedAt,
        tradingDate: quote.tradingDate,
      });
      const monthlyBars = row.periods.monthly.barCount;
      expect(monthlyBars, '588000 月线确认根数必须低于 100 门槛').toBeLessThan(MIN_MONTHLY_OVERLAP);
      expect(row.periods.monthly.status, '588000 月线快照状态').toBe('ready');
      expect(row.tradingDate, '588000 快照交易日').toBe(quote.tradingDate);
      const config: FilterConfig = {
        schemaVersion: 2,
        monthly: {
          enabled: true,
          minBars: MIN_MONTHLY_OVERLAP,
          combine: 'and',
          rules: [{
            kind: 'compare',
            left: { kind: 'metric', metric: 'dif', lagBars: 0 },
            op: 'gt',
            right: { kind: 'constant', value: -100, unit: 'canonical-price-difference' },
          }],
        },
        weekly: { enabled: false, minBars: 0, combine: 'and', rules: [] },
        daily: { enabled: false, minBars: 0, combine: 'and', rules: [] },
        periodCombine: 'and',
        tolerance: { version: 'p3-live-tencent', mode: 'relative-to-close', value: 0.0001 },
      };
      const evaluation = evaluateRow(row, config);
      expect(evaluation.periods.monthly, '588000 月线 minBars=100 时不得形成 true').toBe('null');
      expect(evaluation.overall, '588000 历史不足不得报 MATCH').not.toBe('match');
      console.log('P3_TENCENT_588000 ' + JSON.stringify({
        quoteSource: quote.source,
        tradingDate: quote.tradingDate,
        dailyBars: normalized.series.bars.length,
        monthlyBars,
        monthlyStatus: row.periods.monthly.status,
        monthlyVerdict: evaluation.periods.monthly,
        overall: evaluation.overall,
      }));
    } catch (error) {
      failures.push('588000：' + (error instanceof Error ? error.message : String(error)));
      console.error('P3_TENCENT_FAILURE 588000 ' + (error instanceof Error ? error.stack ?? error.message : String(error)));
    }

    for (const row of evidenceRows) {
      console.log('P3_TENCENT_EVIDENCE ' + JSON.stringify(row));
    }
    expect(failures, failures.join('\n')).toEqual([]);
    console.log('P3 腾讯同源对照：6 类 ETF 周/月聚合与同源直连逐根一致；门槛 weekly>='
      + MIN_WEEKLY_OVERLAP + ' monthly>=' + MIN_MONTHLY_OVERLAP);
  }, 300_000);
});
