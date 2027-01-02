import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DailyBar } from '../etf-screener/history';
import {
  STOCK_SCREENING_ADJUSTMENT,
  type StockHistoryLoader,
  type StockHistoryResult,
} from './stock-history-contract';
import {
  STOCK_HISTORY_EVIDENCE_DIR,
  STOCK_HISTORY_MIN_BARS,
  STOCK_HISTORY_PROVIDER_COOLDOWN_MS,
  STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD,
  STOCK_QFQ_ADJUSTMENT_VERIFICATION,
  StockHistoryError,
  buildStockHistorySeries,
  createStockProviderCooldown,
  eastmoneyStockKlineUrl,
  fetchStockDailyHistory,
  normalizeStockBar,
  normalizeStockHistoryRequest,
  resetStockProviderCooldown,
  shanghaiTradingDate,
  stockAdjustmentVerificationFor,
  tencentStockKlineUrl,
  validateStockHistoryBars,
} from './stock-history';

const NOW = () => new Date('2026-12-31T08:00:00.000Z'); // 上海 2026-12-31 16:00
const TODAY = '2026-12-31';

beforeEach(() => {
  resetStockProviderCooldown();
});

function isoDateFromDay(startDate: string, offset: number): string {
  const value = new Date(`${startDate}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + offset);
  return value.toISOString().slice(0, 10);
}

function makeBars(count: number, startDate = '2025-01-01', basePrice = 10): DailyBar[] {
  const bars: DailyBar[] = [];
  for (let index = 0; index < count; index += 1) {
    const close = Number((basePrice + index * 0.01).toFixed(2));
    bars.push({
      date: isoDateFromDay(startDate, index),
      close,
      open: Number((close - 0.02).toFixed(2)),
      high: Number((close + 0.05).toFixed(2)),
      low: Number((close - 0.05).toFixed(2)),
      volume: 1000 + index,
      amount: 1_000_000 + index * 10_000,
    });
  }
  return bars;
}

function tencentRows(bars: readonly DailyBar[]): unknown[][] {
  return bars.map((bar) => [
    bar.date,
    bar.open!.toFixed(2),
    bar.close.toFixed(2),
    bar.high!.toFixed(2),
    bar.low!.toFixed(2),
    `${bar.volume}.00`,
    {},
    '0.50',
    (bar.amount! / 10_000).toFixed(2),
    '',
  ]);
}

function tencentPayload(
  code: string,
  exchange: 'SSE' | 'SZSE',
  key: 'day' | 'qfqday' | 'hfqday',
  bars: readonly DailyBar[],
): Record<string, unknown> {
  const symbol = `${exchange === 'SSE' ? 'sh' : 'sz'}${code}`;
  return {
    code: 0,
    msg: '',
    data: { [symbol]: { [key]: tencentRows(bars), qt: { [symbol]: ['1', '测试', code, '10.00'] } } },
  };
}

function eastmoneyPayload(code: string, bars: readonly DailyBar[]): Record<string, unknown> {
  return {
    rc: 0,
    data: {
      code,
      klines: bars.map((bar) => [
        bar.date, bar.open, bar.close, bar.high, bar.low, bar.volume, bar.amount,
      ].join(',')),
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

type Handler = () => Response | Promise<Response>;

function routedFetch(handlers: { eastmoney?: Handler; tencent?: Handler }) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('push2his.eastmoney.com')) {
      if (handlers.eastmoney) return handlers.eastmoney();
      throw new Error('eastmoney network unreachable');
    }
    if (url.includes('ifzq.gtimg.cn')) {
      if (handlers.tencent) return handlers.tencent();
      throw new Error('tencent network unreachable');
    }
    throw new Error(`unexpected url ${url}`);
  });
}

const QFQ_REQUEST = { code: '600000', exchange: 'SSE' as const, adjustment: 'qfq' as const };

function expectOk(result: StockHistoryResult) {
  if (!result.ok) throw new Error(`expected ok, got: ${result.reason} ${result.error}`);
  return result.history;
}

function expectFailure(result: StockHistoryResult) {
  if (result.ok) throw new Error('expected failure');
  return result;
}

describe('请求/代码/交易所/复权口径校验', () => {
  it('接受合法请求并规范化代码', () => {
    expect(normalizeStockHistoryRequest({ code: ' 600000 ', exchange: 'SSE', adjustment: 'qfq' }))
      .toEqual({ code: '600000', exchange: 'SSE', adjustment: 'qfq' });
    expect(normalizeStockHistoryRequest({ code: '000001', exchange: 'SZSE', adjustment: 'none' }).code).toBe('000001');
    expect(normalizeStockHistoryRequest({ code: '300750', exchange: 'SZSE', adjustment: 'hfq' }).code).toBe('300750');
    expect(normalizeStockHistoryRequest({ code: '688981', exchange: 'SSE', adjustment: 'qfq' }).code).toBe('688981');
  });

  it('非法请求返回明确错误码', () => {
    const cases: Array<[unknown, string]> = [
      [null, 'INVALID_REQUEST'],
      [{ code: '60000', exchange: 'SSE', adjustment: 'qfq' }, 'INVALID_CODE'],
      [{ code: '600000A', exchange: 'SSE', adjustment: 'qfq' }, 'INVALID_CODE'],
      [{ code: '600000', exchange: 'BSE', adjustment: 'qfq' }, 'INVALID_REQUEST'],
      [{ code: '600000', exchange: 'SZSE', adjustment: 'qfq' }, 'EXCHANGE_MISMATCH'],
      [{ code: '300750', exchange: 'SSE', adjustment: 'qfq' }, 'EXCHANGE_MISMATCH'],
      [{ code: '000001', exchange: 'SSE', adjustment: 'qfq' }, 'EXCHANGE_MISMATCH'],
      [{ code: '600000', exchange: 'SSE', adjustment: 'forward' }, 'INVALID_ADJUSTMENT'],
    ];
    for (const [input, code] of cases) {
      try {
        normalizeStockHistoryRequest(input);
        throw new Error(`should reject ${JSON.stringify(input)}`);
      } catch (error) {
        expect(error, JSON.stringify(input)).toBeInstanceOf(StockHistoryError);
        expect((error as StockHistoryError).code, JSON.stringify(input)).toBe(code);
      }
    }
  });

  it('上海交易日按 Asia/Shanghai 计算', () => {
    expect(shanghaiTradingDate(new Date('2026-12-31T08:00:00.000Z'))).toBe('2026-12-31');
    expect(shanghaiTradingDate(new Date('2026-12-30T16:30:00.000Z'))).toBe('2026-12-31');
    expect(shanghaiTradingDate(new Date('2026-12-30T15:59:59.000Z'))).toBe('2026-12-30');
  });
});

describe('日线数据质量校验', () => {
  it('normalizeStockBar 只保留 DailyBar 字段并拒绝坏数据', () => {
    const bar = normalizeStockBar({
      date: '2025-01-02', close: 10, open: 9.9, high: 10.1, low: 9.8, volume: 100, amount: 1000,
      extra: 'dropped', name: 'x',
    }, 0);
    expect(bar).toEqual({ date: '2025-01-02', close: 10, open: 9.9, high: 10.1, low: 9.8, volume: 100, amount: 1000 });
    expect(Object.keys(bar)).toEqual(['date', 'close', 'open', 'high', 'low', 'volume', 'amount']);

    const base = { date: '2025-01-02', close: 10, open: 9.9, high: 10.1, low: 9.8, volume: 100, amount: 1000 };
    const badCases: Array<[Record<string, unknown>, string]> = [
      [{ ...base, date: '2025-02-30' }, 'INVALID_DATE'],
      [{ ...base, date: 20250102 }, 'INVALID_DATE'],
      [{ ...base, close: 0 }, 'INVALID_OHLCV'],
      [{ ...base, close: Number.NaN }, 'INVALID_OHLCV'],
      [{ ...base, open: -1 }, 'INVALID_OHLCV'],
      [{ ...base, high: 9.7 }, 'INVALID_OHLCV'],
      [{ ...base, low: 10.2 }, 'INVALID_OHLCV'],
      [{ ...base, volume: -1 }, 'INVALID_OHLCV'],
      [{ ...base, amount: -1 }, 'INVALID_OHLCV'],
      [{ ...base, volume: '100' }, 'INVALID_OHLCV'],
      [{ date: base.date, close: 10, open: 9.9, high: 10.1, low: 9.8, volume: 100 }, 'INVALID_OHLCV'],
    ];
    for (const [input, code] of badCases) {
      try {
        normalizeStockBar(input, 0);
        throw new Error(`should reject ${JSON.stringify(input)}`);
      } catch (error) {
        expect(error).toBeInstanceOf(StockHistoryError);
        expect((error as StockHistoryError).code, JSON.stringify(input)).toBe(code);
      }
    }
    expect(() => normalizeStockBar(null, 0)).toThrowError(/不是对象/);
  });

  it('空/不足历史返回 INSUFFICIENT_HISTORY', () => {
    expect(STOCK_HISTORY_MIN_BARS).toBe(120);
    expect(() => validateStockHistoryBars([], { today: TODAY })).toThrowError(/为空/);
    expect(() => validateStockHistoryBars(makeBars(119), { today: TODAY })).toThrowError(/不足 120 根：实际 119 根/);
    try {
      validateStockHistoryBars(makeBars(119), { today: TODAY });
    } catch (error) {
      expect((error as StockHistoryError).code).toBe('INSUFFICIENT_HISTORY');
    }
    expect(() => validateStockHistoryBars('nope', { today: TODAY })).toThrowError(StockHistoryError);
  });

  it('接受 120 根严格升序合法日线并冻结', () => {
    const bars = validateStockHistoryBars(makeBars(120), { today: TODAY });
    expect(bars).toHaveLength(120);
    expect(bars[0].date).toBe('2025-01-01');
    expect(bars[119].date).toBe('2025-04-30');
    expect(Object.isFrozen(bars)).toBe(true);
    expect(Object.isFrozen(bars[0])).toBe(true);
  });

  it('拒绝重复日期、非升序与未来日期', () => {
    const duplicate = makeBars(120);
    duplicate[50] = { ...duplicate[50], date: duplicate[49].date };
    try {
      validateStockHistoryBars(duplicate, { today: TODAY });
      throw new Error('should reject');
    } catch (error) {
      expect((error as StockHistoryError).code).toBe('NON_ASCENDING_DATES');
      expect((error as StockHistoryError).message).toContain('重复');
    }

    const descending = makeBars(120);
    [descending[10], descending[11]] = [descending[11], descending[10]];
    try {
      validateStockHistoryBars(descending, { today: TODAY });
      throw new Error('should reject');
    } catch (error) {
      expect((error as StockHistoryError).code).toBe('NON_ASCENDING_DATES');
      expect((error as StockHistoryError).message).toContain('非严格升序');
    }

    const future = makeBars(130, '2026-09-01');
    expect(future[future.length - 1].date > TODAY).toBe(true);
    try {
      validateStockHistoryBars(future, { today: TODAY });
      throw new Error('should reject');
    } catch (error) {
      expect((error as StockHistoryError).code).toBe('FUTURE_DATE');
    }
  });

  it('buildStockHistorySeries 输出契约字段并与 bars 一致', () => {
    const bars = validateStockHistoryBars(makeBars(120), { today: TODAY });
    const series = buildStockHistorySeries({
      code: '600000',
      exchange: 'SSE',
      adjustment: 'qfq',
      provider: '腾讯行情',
      parserVersion: 'tencent-newfqkline-stock-v1',
      sourceUrl: tencentStockKlineUrl('600000', 'SSE', 'qfq'),
      fetchedAt: '2026-12-31T08:00:00.000Z',
      bars,
      adjustmentVerification: STOCK_QFQ_ADJUSTMENT_VERIFICATION,
    });
    expect(series.code).toBe('600000');
    expect(series.exchange).toBe('SSE');
    expect(series.adjustment).toBe('qfq');
    expect(series.provider).toBe('腾讯行情');
    expect(series.parserVersion).toBe('tencent-newfqkline-stock-v1');
    expect(series.sourceUrl).toContain('newfqkline/get');
    expect(series.fetchedAt).toBe('2026-12-31T08:00:00.000Z');
    expect(series.barCount).toBe(120);
    expect(series.bars).toHaveLength(120);
    expect(series.firstBarDate).toBe(series.bars[0].date);
    expect(series.lastBarDate).toBe(series.bars[119].date);
    expect(series.adjustmentVerification).toBe(STOCK_QFQ_ADJUSTMENT_VERIFICATION);
    expect(Object.isFrozen(series)).toBe(true);

    expect(() => buildStockHistorySeries({
      code: '600000', exchange: 'SSE', adjustment: 'qfq', provider: '', parserVersion: 'v1',
      sourceUrl: 'https://example.com', fetchedAt: '2026-12-31T08:00:00.000Z', bars,
      adjustmentVerification: STOCK_QFQ_ADJUSTMENT_VERIFICATION,
    })).toThrowError(/provider/);
    expect(() => buildStockHistorySeries({
      code: '600000', exchange: 'SSE', adjustment: 'qfq', provider: '腾讯行情', parserVersion: 'v1',
      sourceUrl: 'https://example.com', fetchedAt: 'not-a-date', bars,
      adjustmentVerification: STOCK_QFQ_ADJUSTMENT_VERIFICATION,
    })).toThrowError(/fetchedAt/);
  });
});

describe('复权口径验证常量', () => {
  it('qfq 为 verified 且三个 adjustment 证据引用均非空', () => {
    expect(STOCK_SCREENING_ADJUSTMENT).toBe('qfq');
    expect(STOCK_QFQ_ADJUSTMENT_VERIFICATION.status).toBe('verified');
    if (STOCK_QFQ_ADJUSTMENT_VERIFICATION.status !== 'verified') return;
    expect(STOCK_QFQ_ADJUSTMENT_VERIFICATION.adjustment).toBe('qfq');
    for (const adjustment of ['none', 'qfq', 'hfq'] as const) {
      const refs = STOCK_QFQ_ADJUSTMENT_VERIFICATION.evidenceRefsByAdjustment[adjustment];
      expect(refs.length).toBeGreaterThan(0);
      expect(refs.every((ref) => ref.trim() !== '' && ref.startsWith(STOCK_HISTORY_EVIDENCE_DIR))).toBe(true);
    }
    const hfqRefs = STOCK_QFQ_ADJUSTMENT_VERIFICATION.evidenceRefsByAdjustment.hfq.join(' ');
    expect(hfqRefs).toContain('README.md');
    expect(hfqRefs).toContain('hfqAudit');
  });

  it('仅 qfq 返回 verified；none/hfq 返回 unknown 并带原因', () => {
    expect(stockAdjustmentVerificationFor('qfq').status).toBe('verified');
    const hfq = stockAdjustmentVerificationFor('hfq');
    expect(hfq.status).toBe('unknown');
    if (hfq.status === 'unknown') expect(hfq.reason).toContain('HFQ_NOT_VERIFIED');
    const none = stockAdjustmentVerificationFor('none');
    expect(none.status).toBe('unknown');
    if (none.status === 'unknown') expect(none.reason).toContain('NONE_NOT_ADOPTED');
  });
});

describe('fetchStockDailyHistory 多源回退与契约行为', () => {
  it('符合共享契约 StockHistoryLoader，且结果字段完整', async () => {
    const loader: StockHistoryLoader = fetchStockDailyHistory;
    expect(typeof loader).toBe('function');
    const bars = makeBars(130);
    const fetchImpl = routedFetch({
      tencent: () => jsonResponse(tencentPayload('600000', 'SSE', 'qfqday', bars)),
    });
    const result = await fetchStockDailyHistory({ ...QFQ_REQUEST }, { fetchImpl, now: NOW });
    const history = expectOk(result);
    expect(history.provider).toBe('腾讯行情');
    expect(history.parserVersion).toBe('tencent-newfqkline-stock-v1');
    expect(history.sourceUrl).toBe(tencentStockKlineUrl('600000', 'SSE', 'qfq'));
    expect(history.adjustment).toBe('qfq');
    expect(history.adjustmentVerification).toBe(STOCK_QFQ_ADJUSTMENT_VERIFICATION);
    expect(history.barCount).toBe(130);
    expect(history.firstBarDate).toBe('2025-01-01');
    expect(history.lastBarDate).toBe(bars[129].date);
    expect(history.bars).toEqual(bars);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('东方财富成功时直接返回单一来源，不回退腾讯也不跨源拼接', async () => {
    const eastmoneyBars = makeBars(130, '2024-01-01', 8);
    const tencentBars = makeBars(130, '2025-01-01', 20);
    const fetchImpl = routedFetch({
      eastmoney: () => jsonResponse(eastmoneyPayload('600000', eastmoneyBars)),
      tencent: () => jsonResponse(tencentPayload('600000', 'SSE', 'qfqday', tencentBars)),
    });
    const history = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW }));
    expect(history.provider).toBe('东方财富');
    expect(history.parserVersion).toBe('eastmoney-stock-kline-v1');
    expect(history.sourceUrl).toBe(eastmoneyStockKlineUrl('600000', 'SSE', 'qfq'));
    expect(new URL(history.sourceUrl).searchParams.get('fqt')).toBe('1');
    expect(history.bars).toEqual(eastmoneyBars);
    expect(history.firstBarDate).toBe('2024-01-01');
    expect(history.lastBarDate).toBe(eastmoneyBars[129].date);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('东方财富网络失败 → 回退腾讯，整条序列来自腾讯', async () => {
    const tencentBars = makeBars(130);
    const fetchImpl = routedFetch({
      eastmoney: () => { throw new Error('connect timeout'); },
      tencent: () => jsonResponse(tencentPayload('000001', 'SZSE', 'qfqday', tencentBars)),
    });
    const history = expectOk(await fetchStockDailyHistory(
      { code: '000001', exchange: 'SZSE', adjustment: 'qfq' },
      { fetchImpl, now: NOW },
    ));
    expect(history.provider).toBe('腾讯行情');
    expect(history.sourceUrl).toBe(tencentStockKlineUrl('000001', 'SZSE', 'qfq'));
    expect(history.bars).toEqual(tencentBars);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(String(fetchImpl.mock.calls[0]![0])).toContain('push2his.eastmoney.com');
    expect(String(fetchImpl.mock.calls[1]![0])).toContain('ifzq.gtimg.cn');
  });

  it('东方财富坏数据（代码不匹配 / 复权标记不符 / 缺 OHLCV）→ 回退腾讯', async () => {
    const tencentBars = makeBars(130, '2025-02-01', 15);
    const scenarios: Array<() => Response> = [
      () => jsonResponse(eastmoneyPayload('600519', makeBars(130))),
      () => jsonResponse({ rc: 0, data: { code: '600000', klines: makeBars(130).map((bar) => `${bar.date},${bar.open},${bar.close}`) } }),
      () => jsonResponse({ rc: 102, data: null }),
      () => new Response('not json', { status: 200 }),
    ];
    for (const eastmoney of scenarios) {
      const fetchImpl = routedFetch({
        eastmoney,
        tencent: () => jsonResponse(tencentPayload('600000', 'SSE', 'qfqday', tencentBars)),
      });
      const history = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW }));
      expect(history.provider).toBe('腾讯行情');
      expect(history.bars).toEqual(tencentBars);
    }
  });

  it('腾讯复权标记不符（请求 qfq 返回 hfqday）不回退错误源并明确失败', async () => {
    const bars = makeBars(130);
    const fetchImpl = routedFetch({
      eastmoney: () => { throw new Error('unreachable'); },
      tencent: () => jsonResponse(tencentPayload('600000', 'SSE', 'hfqday', bars)),
    });
    const failure = expectFailure(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW }));
    expect(failure.reason).toBe('ALL_PROVIDERS_FAILED');
    expect(failure.error).toContain('复权标记不符');
    expect(failure.code).toBe('600000');
    expect(failure.exchange).toBe('SSE');
    expect(failure.adjustment).toBe('qfq');
  });

  it('历史不足 120 根：两源均不足时明确失败并保留错误码', async () => {
    const shortBars = makeBars(119);
    const fetchImpl = routedFetch({
      eastmoney: () => jsonResponse(eastmoneyPayload('600000', shortBars)),
      tencent: () => jsonResponse(tencentPayload('600000', 'SSE', 'qfqday', shortBars)),
    });
    const failure = expectFailure(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW }));
    expect(failure.reason).toBe('INSUFFICIENT_HISTORY');
    expect(failure.error).toContain('不足 120 根');
    expect(failure.error).toContain('eastmoney');
    expect(failure.error).toContain('tencent');
  });

  it('未来 K 线被拒绝（两源同错时 reason=FUTURE_DATE）', async () => {
    const futureBars = makeBars(130, '2026-09-01');
    expect(futureBars[futureBars.length - 1].date > TODAY).toBe(true);
    const fetchImpl = routedFetch({
      eastmoney: () => jsonResponse(eastmoneyPayload('600000', futureBars)),
      tencent: () => jsonResponse(tencentPayload('600000', 'SSE', 'qfqday', futureBars)),
    });
    const failure = expectFailure(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW }));
    expect(failure.reason).toBe('FUTURE_DATE');
    expect(failure.error).toContain('晚于当前交易日');
  });

  it('重复日期/非升序日线被拒绝', async () => {
    const duplicate = makeBars(130);
    duplicate[60] = { ...duplicate[60], date: duplicate[59].date };
    const fetchImpl = routedFetch({
      eastmoney: () => { throw new Error('unreachable'); },
      tencent: () => jsonResponse(tencentPayload('600000', 'SSE', 'qfqday', duplicate)),
    });
    const failure = expectFailure(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW }));
    expect(failure.reason).toBe('ALL_PROVIDERS_FAILED');
    expect(failure.error).toContain('日期重复');
  });

  it('两源均 HTTP 失败时返回 PROVIDER_HTTP_ERROR 与逐源错误', async () => {
    const fetchImpl = routedFetch({
      eastmoney: () => new Response('', { status: 503 }),
      tencent: () => new Response('', { status: 500 }),
    });
    const failure = expectFailure(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW }));
    expect(failure.reason).toBe('PROVIDER_HTTP_ERROR');
    expect(failure.error).toContain('eastmoney: 东方财富股票历史 HTTP 503');
    expect(failure.error).toContain('tencent: 腾讯股票历史 HTTP 500');
  });

  it('none/hfq 请求可获取数据但验证状态为 unknown，URL 参数与口径一致', async () => {
    const bars = makeBars(130);
    for (const adjustment of ['none', 'hfq'] as const) {
      const key = adjustment === 'none' ? 'day' : 'hfqday';
      const fetchImpl = routedFetch({
        eastmoney: () => { throw new Error('unreachable'); },
        tencent: () => jsonResponse(tencentPayload('600000', 'SSE', key, bars)),
      });
      const history = expectOk(await fetchStockDailyHistory(
        { ...QFQ_REQUEST, adjustment },
        { fetchImpl, now: NOW },
      ));
      expect(history.adjustment).toBe(adjustment);
      expect(history.adjustmentVerification.status).toBe('unknown');
      expect(new URL(history.sourceUrl).searchParams.get('param'))
        .toBe(`sh600000,day,,,2000,${adjustment === 'none' ? 'bfq' : 'hfq'}`);
    }
  });

  it('非法请求不触发网络请求', async () => {
    const fetchImpl = routedFetch({
      tencent: () => jsonResponse(tencentPayload('600000', 'SSE', 'qfqday', makeBars(130))),
    });
    const failure = expectFailure(await fetchStockDailyHistory(
      { code: '600000', exchange: 'SZSE', adjustment: 'qfq' },
      { fetchImpl, now: NOW },
    ));
    expect(failure.reason).toBe('EXCHANGE_MISMATCH');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('预取消请求返回 ABORTED 且不请求网络；进行中取消返回 ABORTED', async () => {
    const fetchImpl = routedFetch({
      tencent: () => jsonResponse(tencentPayload('600000', 'SSE', 'qfqday', makeBars(130))),
    });
    const aborted = new AbortController();
    aborted.abort();
    const pre = expectFailure(await fetchStockDailyHistory(
      { ...QFQ_REQUEST, signal: aborted.signal },
      { fetchImpl, now: NOW },
    ));
    expect(pre.reason).toBe('ABORTED');
    expect(fetchImpl).not.toHaveBeenCalled();

    const controller = new AbortController();
    const hanging = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    setTimeout(() => controller.abort(), 10);
    const mid = expectFailure(await fetchStockDailyHistory(
      { ...QFQ_REQUEST, signal: controller.signal },
      { fetchImpl: hanging, now: NOW, timeoutMs: 5000 },
    ));
    expect(mid.reason).toBe('ABORTED');
  });

  it('两个 Provider 均超时返回 PROVIDER_TIMEOUT 并含超时说明', async () => {
    const fetchImpl = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    const failure = expectFailure(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW, timeoutMs: 20 }));
    expect(failure.reason).toBe('PROVIDER_TIMEOUT');
    expect(failure.error).toContain('超时');
  });
});

function createFakeClock(startMs = 1_000_000) {
  let current = startMs;
  return {
    nowMs: () => current,
    advance: (ms: number) => { current += ms; },
  };
}

describe('Provider 级传输故障有界退避', () => {
  const tencentBars = makeBars(130, '2025-02-01', 15);

  it('连续传输失败达到阈值后跳过东财重复尝试，仍回退腾讯；首次仍按正常顺序尝试', async () => {
    const clock = createFakeClock();
    const cooldown = createStockProviderCooldown({ nowMs: clock.nowMs });
    const fetchImpl = routedFetch({
      eastmoney: () => { throw new Error('Failed to fetch'); },
      tencent: () => jsonResponse(tencentPayload('600000', 'SSE', 'qfqday', tencentBars)),
    });
    for (let index = 0; index < STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD; index += 1) {
      const history = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW, providerCooldown: cooldown }));
      expect(history.provider).toBe('腾讯行情');
    }
    // 阈值内每只都先东财（失败）再腾讯：顺序不变。
    expect(fetchImpl).toHaveBeenCalledTimes(2 * STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD);
    expect(String(fetchImpl.mock.calls[0]![0])).toContain('push2his.eastmoney.com');
    expect(String(fetchImpl.mock.calls[1]![0])).toContain('ifzq.gtimg.cn');

    fetchImpl.mockClear();
    const skipped = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW, providerCooldown: cooldown }));
    expect(skipped.provider).toBe('腾讯行情');
    expect(skipped.bars).toEqual(tencentBars);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(fetchImpl.mock.calls[0]![0])).toContain('ifzq.gtimg.cn');
  });

  it('冷却跳过时全部失败保留原传输错误码与跳过说明', async () => {
    const cooldown = createStockProviderCooldown({ nowMs: () => 1_000_000 });
    const fetchImpl = routedFetch({
      eastmoney: () => { throw new Error('Failed to fetch'); },
      tencent: () => new Response('', { status: 503 }),
    });
    for (let index = 0; index < STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD; index += 1) {
      expectFailure(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW, providerCooldown: cooldown }));
    }
    const failure = expectFailure(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW, providerCooldown: cooldown }));
    expect(failure.reason).toBe('PROVIDER_HTTP_ERROR');
    expect(failure.error).toContain('eastmoney');
    expect(failure.error).toContain('冷却中');
    expect(failure.error).toContain('tencent: 腾讯股票历史 HTTP 503');
  });

  it('cooldown 到期恢复探测：成功则清除退避并回到东财优先（不请求腾讯）', async () => {
    const clock = createFakeClock();
    const cooldown = createStockProviderCooldown({ nowMs: clock.nowMs });
    const failingFetch = routedFetch({
      eastmoney: () => { throw new Error('Failed to fetch'); },
      tencent: () => jsonResponse(tencentPayload('600000', 'SSE', 'qfqday', tencentBars)),
    });
    for (let index = 0; index < STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD; index += 1) {
      expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl: failingFetch, now: NOW, providerCooldown: cooldown }));
    }
    expect(cooldown.isOpen('eastmoney')).toBe(true);
    clock.advance(STOCK_HISTORY_PROVIDER_COOLDOWN_MS);
    expect(cooldown.isOpen('eastmoney')).toBe(false);

    const eastmoneyBars = makeBars(130, '2024-01-01', 8);
    const probeFetch = routedFetch({
      eastmoney: () => jsonResponse(eastmoneyPayload('600000', eastmoneyBars)),
      tencent: () => { throw new Error('tencent must not be requested'); },
    });
    const history = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl: probeFetch, now: NOW, providerCooldown: cooldown }));
    expect(history.provider).toBe('东方财富');
    expect(history.bars).toEqual(eastmoneyBars);
    expect(probeFetch).toHaveBeenCalledTimes(1);
    expect(String(probeFetch.mock.calls[0]![0])).toContain('push2his.eastmoney.com');
    expect(cooldown.isOpen('eastmoney')).toBe(false);
  });

  it('cooldown 到期探测仍为传输失败：立即重新打开冷却，不重复轰炸', async () => {
    const clock = createFakeClock();
    const cooldown = createStockProviderCooldown({ nowMs: clock.nowMs });
    const fetchImpl = routedFetch({
      eastmoney: () => { throw new Error('connect ECONNREFUSED'); },
      tencent: () => jsonResponse(tencentPayload('600000', 'SSE', 'qfqday', tencentBars)),
    });
    for (let index = 0; index < STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD; index += 1) {
      expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW, providerCooldown: cooldown }));
    }
    expect(fetchImpl).toHaveBeenCalledTimes(2 * STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD);

    clock.advance(STOCK_HISTORY_PROVIDER_COOLDOWN_MS);
    fetchImpl.mockClear();
    // 到期后仅探测一次东财；仍失败则重新进入 cooldown。
    expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW, providerCooldown: cooldown }));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(String(fetchImpl.mock.calls[0]![0])).toContain('push2his.eastmoney.com');
    expect(cooldown.isOpen('eastmoney')).toBe(true);

    fetchImpl.mockClear();
    expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW, providerCooldown: cooldown }));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(fetchImpl.mock.calls[0]![0])).toContain('ifzq.gtimg.cn');
  });

  it('成功重置：一次传输失败后东财成功，连续计数清零，再次失败不会立刻触发跳过', async () => {
    const cooldown = createStockProviderCooldown({ nowMs: () => 1_000_000 });
    const eastmoneyBars = makeBars(130, '2024-01-01', 8);
    const fetchImpl = routedFetch({
      eastmoney: () => { throw new Error('Failed to fetch'); },
      tencent: () => jsonResponse(tencentPayload('600000', 'SSE', 'qfqday', tencentBars)),
    });
    expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW, providerCooldown: cooldown }));
    expect(cooldown.isOpen('eastmoney')).toBe(false);

    const successFetch = routedFetch({
      eastmoney: () => jsonResponse(eastmoneyPayload('600000', eastmoneyBars)),
      tencent: () => { throw new Error('tencent must not be requested'); },
    });
    const success = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl: successFetch, now: NOW, providerCooldown: cooldown }));
    expect(success.provider).toBe('东方财富');
    expect(successFetch).toHaveBeenCalledTimes(1);

    // 重置后再失败一次：仍未到阈值，下一只必须继续尝试东财，而不是跳过。
    expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW, providerCooldown: cooldown }));
    expect(cooldown.isOpen('eastmoney')).toBe(false);
    fetchImpl.mockClear();
    expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW, providerCooldown: cooldown }));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(String(fetchImpl.mock.calls[0]![0])).toContain('push2his.eastmoney.com');
  });

  it('单只 HTTP / 解析 / 代码 / 数据无效错误不触发 Provider 退避', async () => {
    const bars = makeBars(130);
    const scenarios: Array<[string, () => Response]> = [
      ['HTTP 503', () => new Response('', { status: 503 })],
      ['非 JSON', () => new Response('<html>bad</html>', { status: 200 })],
      ['rc 异常', () => jsonResponse({ rc: 102, data: null })],
      ['代码不匹配', () => jsonResponse(eastmoneyPayload('600519', bars))],
      ['历史不足', () => jsonResponse(eastmoneyPayload('600000', makeBars(119)))],
    ];
    for (const [label, eastmoney] of scenarios) {
      const cooldown = createStockProviderCooldown({ nowMs: () => 1_000_000 });
      const fetchImpl = routedFetch({
        eastmoney,
        tencent: () => jsonResponse(tencentPayload('600000', 'SSE', 'qfqday', tencentBars)),
      });
      const attempts = STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD + 2;
      for (let index = 0; index < attempts; index += 1) {
        const history = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW, providerCooldown: cooldown }));
        expect(history.provider, label).toBe('腾讯行情');
      }
      expect(cooldown.isOpen('eastmoney'), label).toBe(false);
      expect(fetchImpl, label).toHaveBeenCalledTimes(2 * attempts);
      const eastmoneyCalls = fetchImpl.mock.calls.filter(([input]) => String(input).includes('push2his.eastmoney.com'));
      expect(eastmoneyCalls, label).toHaveLength(attempts);
    }
  }, 20_000);

  it('取消不触发也不污染 Provider 退避（预取消与进行中取消）', async () => {
    const cooldown = createStockProviderCooldown({ nowMs: () => 1_000_000 });
    const neverCalled = routedFetch({
      eastmoney: () => jsonResponse(eastmoneyPayload('600000', makeBars(130))),
      tencent: () => jsonResponse(tencentPayload('600000', 'SSE', 'qfqday', tencentBars)),
    });
    const preAborted = new AbortController();
    preAborted.abort();
    for (let index = 0; index < STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD + 1; index += 1) {
      const failure = expectFailure(await fetchStockDailyHistory(
        { ...QFQ_REQUEST, signal: preAborted.signal },
        { fetchImpl: neverCalled, now: NOW, providerCooldown: cooldown },
      ));
      expect(failure.reason).toBe('ABORTED');
    }
    expect(neverCalled).not.toHaveBeenCalled();
    expect(cooldown.isOpen('eastmoney')).toBe(false);

    const hanging = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    for (let index = 0; index < STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD + 1; index += 1) {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 5);
      const failure = expectFailure(await fetchStockDailyHistory(
        { ...QFQ_REQUEST, signal: controller.signal },
        { fetchImpl: hanging, now: NOW, timeoutMs: 5000, providerCooldown: cooldown },
      ));
      expect(failure.reason).toBe('ABORTED');
    }
    expect(cooldown.isOpen('eastmoney')).toBe(false);

    // 取消后正常请求仍按东财优先，且不因取消被跳过。
    const eastmoneyBars = makeBars(130, '2024-01-01', 8);
    const normalFetch = routedFetch({
      eastmoney: () => jsonResponse(eastmoneyPayload('600000', eastmoneyBars)),
      tencent: () => { throw new Error('tencent must not be requested'); },
    });
    const history = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl: normalFetch, now: NOW, providerCooldown: cooldown }));
    expect(history.provider).toBe('东方财富');
    expect(normalFetch).toHaveBeenCalledTimes(1);
    expect(String(normalFetch.mock.calls[0]![0])).toContain('push2his.eastmoney.com');
  });

  it('不同 adjustment / 股票隔离：单只数据错误不误伤他股与他口径，东财仍为首选', async () => {
    const cooldown = createStockProviderCooldown({ nowMs: () => 1_000_000 });
    const badFetch = routedFetch({
      eastmoney: () => jsonResponse(eastmoneyPayload('600519', makeBars(130))), // 代码不匹配
      tencent: () => jsonResponse(tencentPayload('600000', 'SSE', 'qfqday', tencentBars)),
    });
    for (let index = 0; index < STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD + 1; index += 1) {
      expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl: badFetch, now: NOW, providerCooldown: cooldown }));
    }
    expect(cooldown.isOpen('eastmoney')).toBe(false);

    const eastmoneyBars = makeBars(130, '2024-01-01', 8);
    const goodFetch = routedFetch({
      eastmoney: () => jsonResponse(eastmoneyPayload('000001', eastmoneyBars)),
      tencent: () => { throw new Error('tencent must not be requested'); },
    });
    for (const [request, adjustment] of [
      [{ code: '000001', exchange: 'SZSE', adjustment: 'qfq' }, 'qfq'],
      [{ code: '000001', exchange: 'SZSE', adjustment: 'none' }, 'none'],
      [{ code: '000001', exchange: 'SZSE', adjustment: 'hfq' }, 'hfq'],
    ] as const) {
      const history = expectOk(await fetchStockDailyHistory(request, { fetchImpl: goodFetch, now: NOW, providerCooldown: cooldown }));
      expect(history.provider).toBe('东方财富');
      expect(history.adjustment).toBe(adjustment);
      expect(new URL(history.sourceUrl).searchParams.get('fqt'))
        .toBe(adjustment === 'qfq' ? '1' : adjustment === 'hfq' ? '2' : '0');
    }
    expect(goodFetch).toHaveBeenCalledTimes(3);
  });

  it('Provider 隔离：腾讯传输故障只冷却腾讯，不跳过东财，返回顺序与来源一致', async () => {
    const cooldown = createStockProviderCooldown({ nowMs: () => 1_000_000 });
    const fetchImpl = routedFetch({
      eastmoney: () => jsonResponse(eastmoneyPayload('600519', makeBars(130))), // 单只数据错误，不触发退避
      tencent: () => { throw new Error('ifzq connect timeout'); },
    });
    for (let index = 0; index < STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD; index += 1) {
      const failure = expectFailure(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW, providerCooldown: cooldown }));
      expect(failure.reason).toBe('ALL_PROVIDERS_FAILED');
    }
    expect(cooldown.isOpen('eastmoney')).toBe(false);
    expect(cooldown.isOpen('tencent')).toBe(true);

    fetchImpl.mockClear();
    const failure = expectFailure(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW, providerCooldown: cooldown }));
    expect(failure.error).toContain('tencent');
    expect(failure.error).toContain('冷却中');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(fetchImpl.mock.calls[0]![0])).toContain('push2his.eastmoney.com');
  });

  it('多只股票请求顺序与逐只结果一致：cooldown 前东财→腾讯，cooldown 后仅腾讯，逐只单一来源', async () => {
    const cooldown = createStockProviderCooldown({ nowMs: () => 1_000_000 });
    const stocks = [
      { code: '600000', exchange: 'SSE' as const, bars: makeBars(130, '2025-01-01', 10) },
      { code: '000001', exchange: 'SZSE' as const, bars: makeBars(130, '2025-01-01', 12) },
      { code: '600519', exchange: 'SSE' as const, bars: makeBars(130, '2025-01-01', 14) },
      { code: '300750', exchange: 'SZSE' as const, bars: makeBars(130, '2025-01-01', 16) },
    ];
    const requested: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requested.push(url.includes('push2his.eastmoney.com') ? 'eastmoney' : 'tencent');
      if (url.includes('push2his.eastmoney.com')) throw new Error('Failed to fetch');
      const symbol = url.includes('sh600000') ? 'sh600000' : url.includes('sz000001') ? 'sz000001' : url.includes('sh600519') ? 'sh600519' : 'sz300750';
      const stock = stocks.find((item) => `${item.exchange === 'SSE' ? 'sh' : 'sz'}${item.code}` === symbol)!;
      return jsonResponse(tencentPayload(stock.code, stock.exchange, 'qfqday', stock.bars));
    });
    const histories = [];
    for (const stock of stocks) {
      const history = expectOk(await fetchStockDailyHistory(
        { code: stock.code, exchange: stock.exchange, adjustment: 'qfq' },
        { fetchImpl, now: NOW, providerCooldown: cooldown },
      ));
      expect(history.provider).toBe('腾讯行情');
      expect(history.code).toBe(stock.code);
      expect(history.bars).toEqual(stock.bars);
      histories.push(history);
    }
    expect(histories.map((history) => history.code)).toEqual(stocks.map((stock) => stock.code));
    expect(requested).toEqual([
      'eastmoney', 'tencent',
      'eastmoney', 'tencent',
      'tencent',
      'tencent',
    ]);
  });

  it('默认进程内单例可通过 resetStockProviderCooldown 清除（不向磁盘写状态）', async () => {
    const fetchImpl = routedFetch({
      eastmoney: () => { throw new Error('Failed to fetch'); },
      tencent: () => jsonResponse(tencentPayload('600000', 'SSE', 'qfqday', tencentBars)),
    });
    for (let index = 0; index < STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD; index += 1) {
      expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW }));
    }
    fetchImpl.mockClear();
    expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW }));
    expect(fetchImpl).toHaveBeenCalledTimes(1); // 默认单例已短路东财

    resetStockProviderCooldown();
    fetchImpl.mockClear();
    expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: NOW }));
    expect(fetchImpl).toHaveBeenCalledTimes(2); // 重置后重新尝试东财
  });
});
