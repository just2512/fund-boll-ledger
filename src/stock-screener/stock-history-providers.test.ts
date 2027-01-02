import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DailyBar } from '../etf-screener/history';
import {
  EASTMONEY_STOCK_KLINE_URL,
  STOCK_HISTORY_PROVIDERS,
  STOCK_HISTORY_PROVIDER_COOLDOWN_MS,
  STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD,
  TENCENT_STOCK_KLINE_URL,
  createStockProviderCooldown,
  eastmoneyStockKlineUrl,
  fetchStockHistoryPayload,
  getDefaultStockProviderCooldown,
  parseEastmoneyStockKlinePayload,
  parseTencentStockKlinePayload,
  resetStockProviderCooldown,
  tencentStockKlineUrl,
} from './stock-history-providers';
import { StockHistoryError } from './stock-history-validation';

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

type TencentKey = 'day' | 'qfqday' | 'hfqday';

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
  symbol: string,
  key: TencentKey,
  bars: readonly DailyBar[],
  overrides: {
    code?: number;
    msg?: string;
    qtCode?: string;
    extraEntry?: Record<string, unknown>;
    rows?: unknown[][];
  } = {},
): Record<string, unknown> {
  const code = symbol.slice(2);
  const entry: Record<string, unknown> = {
    [key]: overrides.rows ?? tencentRows(bars),
    qt: {
      [symbol]: ['1', '测试股份', overrides.qtCode ?? code, '10.00'],
    },
    ...(overrides.extraEntry ?? {}),
  };
  return {
    code: overrides.code ?? 0,
    msg: overrides.msg ?? '',
    data: { [symbol]: entry },
  };
}

function eastmoneyPayload(
  dataCode: string,
  bars: readonly DailyBar[],
  overrides: { rc?: number; klines?: unknown[] } = {},
): Record<string, unknown> {
  return {
    rc: overrides.rc ?? 0,
    data: {
      code: dataCode,
      klines: overrides.klines ?? bars.map((bar) => [
        bar.date, bar.open, bar.close, bar.high, bar.low, bar.volume, bar.amount,
      ].join(',')),
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const SSE_QFQ = { code: '600000', exchange: 'SSE' as const, adjustment: 'qfq' as const };

describe('股票历史 URL 构造与复权参数绑定', () => {
  it('东方财富 secid/fqt 按交易所与复权口径映射', () => {
    const sseQfq = new URL(eastmoneyStockKlineUrl('600000', 'SSE', 'qfq'));
    expect(eastmoneyStockKlineUrl('600000', 'SSE', 'qfq')).toContain(EASTMONEY_STOCK_KLINE_URL);
    expect(sseQfq.searchParams.get('secid')).toBe('1.600000');
    expect(sseQfq.searchParams.get('fqt')).toBe('1');
    expect(sseQfq.searchParams.get('klt')).toBe('101');
    expect(sseQfq.searchParams.get('fields2')).toBe('f51,f52,f53,f54,f55,f56,f57');

    const szseNone = new URL(eastmoneyStockKlineUrl('000001', 'SZSE', 'none'));
    expect(szseNone.searchParams.get('secid')).toBe('0.000001');
    expect(szseNone.searchParams.get('fqt')).toBe('0');

    const sseHfq = new URL(eastmoneyStockKlineUrl('600519', 'SSE', 'hfq'));
    expect(sseHfq.searchParams.get('fqt')).toBe('2');
  });

  it('腾讯 newfqkline param 按交易所与复权口径映射（none→bfq）', () => {
    const qfq = new URL(tencentStockKlineUrl('600000', 'SSE', 'qfq'));
    expect(qfq.href).toContain(TENCENT_STOCK_KLINE_URL);
    expect(qfq.searchParams.get('param')).toBe('sh600000,day,,,2000,qfq');

    const none = new URL(tencentStockKlineUrl('000001', 'SZSE', 'none'));
    expect(none.searchParams.get('param')).toBe('sz000001,day,,,2000,bfq');

    const hfq = new URL(tencentStockKlineUrl('300750', 'SZSE', 'hfq'));
    expect(hfq.searchParams.get('param')).toBe('sz300750,day,,,2000,hfq');
  });

  it('Provider 优先级保持东方财富优先、腾讯回退', () => {
    expect(STOCK_HISTORY_PROVIDERS.map((provider) => provider.id)).toEqual(['eastmoney', 'tencent']);
    expect(STOCK_HISTORY_PROVIDERS.map((provider) => provider.provider)).toEqual(['东方财富', '腾讯行情']);
  });

  it('来源 URL 的复权参数与请求口径不一致时拒绝', () => {
    const [eastmoney, tencent] = STOCK_HISTORY_PROVIDERS;
    expect(() => eastmoney.assertSourceAdjustment(eastmoney.buildUrl('600000', 'SSE', 'qfq'), 'qfq')).not.toThrow();
    expect(() => eastmoney.assertSourceAdjustment(eastmoney.buildUrl('600000', 'SSE', 'qfq'), 'none'))
      .toThrowError(StockHistoryError);
    expect(() => eastmoney.assertSourceAdjustment('https://example.com/not-a-url', 'qfq')).toThrowError(StockHistoryError);

    expect(() => tencent.assertSourceAdjustment(tencent.buildUrl('000001', 'SZSE', 'none'), 'none')).not.toThrow();
    expect(() => tencent.assertSourceAdjustment(tencent.buildUrl('000001', 'SZSE', 'none'), 'qfq'))
      .toThrowError(/复权参数/);
    try {
      tencent.assertSourceAdjustment(tencent.buildUrl('000001', 'SZSE', 'none'), 'qfq');
    } catch (error) {
      expect(error).toBeInstanceOf(StockHistoryError);
      expect((error as StockHistoryError).code).toBe('ADJUSTMENT_MISMATCH');
    }
  });
});

describe('腾讯 newfqkline 股票解析', () => {
  it('qfq 响应解析为纯 DailyBar 字段并换算成交额（万元→元）', () => {
    const bars = makeBars(3);
    const parsed = parseTencentStockKlinePayload(tencentPayload('sh600000', 'qfqday', bars), SSE_QFQ);
    expect(parsed).toHaveLength(3);
    expect(Object.keys(parsed[0])).toEqual(['date', 'close', 'open', 'high', 'low', 'volume', 'amount']);
    expect(parsed[0]).toEqual(bars[0]);
    expect(parsed[0].amount).toBe(1_000_000);
    expect(parsed[2].amount).toBe(1_020_000);
    expect(parsed[2].volume).toBe(1002);
  });

  it('none 使用 day 键、hfq 使用 hfqday 键', () => {
    const bars = makeBars(2);
    const none = parseTencentStockKlinePayload(
      tencentPayload('sz000001', 'day', bars),
      { code: '000001', exchange: 'SZSE', adjustment: 'none' },
    );
    expect(none).toHaveLength(2);
    const hfq = parseTencentStockKlinePayload(
      tencentPayload('sh600519', 'hfqday', bars),
      { code: '600519', exchange: 'SSE', adjustment: 'hfq' },
    );
    expect(hfq).toHaveLength(2);
  });

  it('拒绝业务错误、消息、缺代码与代码回显不匹配', () => {
    const bars = makeBars(2);
    expect(() => parseTencentStockKlinePayload(
      tencentPayload('sh600000', 'qfqday', bars, { code: 1 }),
      SSE_QFQ,
    )).toThrowError(/code=1/);
    expect(() => parseTencentStockKlinePayload(
      tencentPayload('sh600000', 'qfqday', bars, { msg: 'bad params' }),
      SSE_QFQ,
    )).toThrowError(/msg=/);
    expect(() => parseTencentStockKlinePayload(
      { code: 0, msg: '', data: { sz000001: { qfqday: [] } } },
      SSE_QFQ,
    )).toThrowError(/缺少代码 sh600000/);
    try {
      parseTencentStockKlinePayload(
        tencentPayload('sh600000', 'qfqday', bars, { qtCode: '600519' }),
        SSE_QFQ,
      );
      throw new Error('should reject');
    } catch (error) {
      expect((error as StockHistoryError).code).toBe('CODE_MISMATCH');
    }
  });

  it('复权标记强校验：请求 qfq 时拒绝 hfqday/day，请求 none 时拒绝 qfqday/hfqday', () => {
    const bars = makeBars(2);
    const cases: Array<[TencentKey, 'none' | 'qfq' | 'hfq']> = [
      ['hfqday', 'qfq'],
      ['day', 'qfq'],
      ['qfqday', 'none'],
      ['hfqday', 'none'],
      ['qfqday', 'hfq'],
    ];
    for (const [responseKey, adjustment] of cases) {
      const payload = tencentPayload('sh600000', responseKey, bars);
      try {
        parseTencentStockKlinePayload(payload, { code: '600000', exchange: 'SSE', adjustment });
        throw new Error(`should reject ${responseKey} for ${adjustment}`);
      } catch (error) {
        expect(error, `${responseKey} vs ${adjustment}`).toBeInstanceOf(StockHistoryError);
        expect((error as StockHistoryError).code).toBe('ADJUSTMENT_MISMATCH');
      }
    }
    const wrongPayload = tencentPayload('sh600000', 'hfqday', bars);
    expect(() => parseTencentStockKlinePayload(wrongPayload, SSE_QFQ)).toThrowError(/复权标记不符/);
  });

  it('空列表/字段不足/日期或 OHLCV 非法被拒绝', () => {
    const bars = makeBars(2);
    try {
      parseTencentStockKlinePayload(tencentPayload('sh600000', 'qfqday', bars, { rows: [] }), SSE_QFQ);
      throw new Error('should reject');
    } catch (error) {
      expect((error as StockHistoryError).code).toBe('INSUFFICIENT_HISTORY');
    }
    const shortRow = tencentRows(bars);
    shortRow[0] = shortRow[0].slice(0, 8);
    expect(() => parseTencentStockKlinePayload(
      tencentPayload('sh600000', 'qfqday', bars, { rows: shortRow }),
      SSE_QFQ,
    )).toThrowError(/字段不足/);

    const badDate = tencentRows(bars);
    badDate[0][0] = '2025-02-30';
    try {
      parseTencentStockKlinePayload(tencentPayload('sh600000', 'qfqday', bars, { rows: badDate }), SSE_QFQ);
      throw new Error('should reject');
    } catch (error) {
      expect((error as StockHistoryError).code).toBe('INVALID_DATE');
    }

    const zeroClose = tencentRows(bars);
    zeroClose[0][2] = '0.00';
    try {
      parseTencentStockKlinePayload(tencentPayload('sh600000', 'qfqday', bars, { rows: zeroClose }), SSE_QFQ);
      throw new Error('should reject');
    } catch (error) {
      expect((error as StockHistoryError).code).toBe('INVALID_OHLCV');
    }

    const badHigh = tencentRows(bars);
    badHigh[0][3] = '1.00';
    try {
      parseTencentStockKlinePayload(tencentPayload('sh600000', 'qfqday', bars, { rows: badHigh }), SSE_QFQ);
      throw new Error('should reject');
    } catch (error) {
      expect((error as StockHistoryError).code).toBe('INVALID_OHLCV');
    }

    const negativeVolume = tencentRows(bars);
    negativeVolume[0][5] = '-1.00';
    try {
      parseTencentStockKlinePayload(tencentPayload('sh600000', 'qfqday', bars, { rows: negativeVolume }), SSE_QFQ);
      throw new Error('should reject');
    } catch (error) {
      expect((error as StockHistoryError).code).toBe('INVALID_OHLCV');
    }

    const missingAmount = tencentRows(bars);
    missingAmount[0][8] = '';
    try {
      parseTencentStockKlinePayload(tencentPayload('sh600000', 'qfqday', bars, { rows: missingAmount }), SSE_QFQ);
      throw new Error('should reject');
    } catch (error) {
      expect((error as StockHistoryError).code).toBe('INVALID_OHLCV');
    }
  });
});

describe('东方财富 kline 股票解析（复用既有解析器 + 严格校验）', () => {
  it('解析完整 OHLCV 日线', () => {
    const bars = makeBars(3);
    const parsed = parseEastmoneyStockKlinePayload(eastmoneyPayload('600000', bars), SSE_QFQ);
    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toEqual(bars[0]);
    expect(Object.keys(parsed[0])).toEqual(['date', 'close', 'open', 'high', 'low', 'volume', 'amount']);
  });

  it('拒绝 rc 异常、代码不匹配、缺字段（close-only）与非法行', () => {
    const bars = makeBars(2);
    expect(() => parseEastmoneyStockKlinePayload(eastmoneyPayload('600000', bars, { rc: 102 }), SSE_QFQ))
      .toThrowError(/rc=102/);

    try {
      parseEastmoneyStockKlinePayload(eastmoneyPayload('600519', bars), SSE_QFQ);
      throw new Error('should reject');
    } catch (error) {
      expect((error as StockHistoryError).code).toBe('CODE_MISMATCH');
    }

    // 仅 date,open,close,high,low（无 volume/amount）→ 既有解析器输出 close-only → 股票级校验拒绝
    const closeOnly = { rc: 0, data: { code: '600000', klines: bars.map((bar) => `${bar.date},${bar.open},${bar.close},${bar.high},${bar.low}`) } };
    try {
      parseEastmoneyStockKlinePayload(closeOnly, SSE_QFQ);
      throw new Error('should reject');
    } catch (error) {
      expect((error as StockHistoryError).code).toBe('INVALID_OHLCV');
    }

    expect(() => parseEastmoneyStockKlinePayload({ rc: 0, data: null }, SSE_QFQ)).toThrowError(/代码不匹配/);
    expect(() => parseEastmoneyStockKlinePayload('not-an-object', SSE_QFQ)).toThrowError(StockHistoryError);

    const badClose = { rc: 0, data: { code: '600000', klines: ['2025-01-01,10,0,10,10,100,1000'] } };
    try {
      parseEastmoneyStockKlinePayload(badClose, SSE_QFQ);
      throw new Error('should reject');
    } catch (error) {
      expect((error as StockHistoryError).code).toBe('INVALID_PROVIDER_PAYLOAD');
      expect((error as StockHistoryError).message).toContain('无效日期或收盘价');
    }
  });
});

describe('Provider 载荷获取：复用限流/重试/超时/取消语义', () => {
  const provider = STOCK_HISTORY_PROVIDERS[1];
  const url = tencentStockKlineUrl('600000', 'SSE', 'qfq');

  it('解析 JSON 载荷；非 2xx 返回 PROVIDER_HTTP_ERROR', async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse({ ok: true }));
    await expect(fetchStockHistoryPayload(provider, url, { fetchImpl })).resolves.toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]![0]).toBe(url);
    expect(fetchImpl.mock.calls[0]![1]).toMatchObject({ cache: 'no-store' });

    const failing = vi.fn(async () => new Response('', { status: 503 }));
    try {
      await fetchStockHistoryPayload(provider, url, { fetchImpl: failing });
      throw new Error('should reject');
    } catch (error) {
      expect((error as StockHistoryError).code).toBe('PROVIDER_HTTP_ERROR');
      expect((error as StockHistoryError).message).toContain('HTTP 503');
    }
  });

  it('非 JSON 响应返回 INVALID_PROVIDER_PAYLOAD', async () => {
    const fetchImpl = vi.fn(async () => new Response('<html>bad</html>', { status: 200 }));
    try {
      await fetchStockHistoryPayload(provider, url, { fetchImpl });
      throw new Error('should reject');
    } catch (error) {
      expect((error as StockHistoryError).code).toBe('INVALID_PROVIDER_PAYLOAD');
    }
  });

  it('请求超时返回 PROVIDER_TIMEOUT', async () => {
    const fetchImpl = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    try {
      await fetchStockHistoryPayload(provider, url, { fetchImpl, timeoutMs: 20 });
      throw new Error('should reject');
    } catch (error) {
      expect((error as StockHistoryError).code).toBe('PROVIDER_TIMEOUT');
    }
  });

  it('预取消与进行中取消返回 ABORTED', async () => {
    const controller = new AbortController();
    controller.abort();
    const neverCalled = vi.fn(async () => jsonResponse({}));
    try {
      await fetchStockHistoryPayload(provider, url, { fetchImpl: neverCalled, signal: controller.signal });
      throw new Error('should reject');
    } catch (error) {
      expect((error as StockHistoryError).code).toBe('ABORTED');
    }
    expect(neverCalled).not.toHaveBeenCalled();

    const midFlight = new AbortController();
    const hangingFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    setTimeout(() => midFlight.abort(), 10);
    try {
      await fetchStockHistoryPayload(provider, url, { fetchImpl: hangingFetch, signal: midFlight.signal, timeoutMs: 5000 });
      throw new Error('should reject');
    } catch (error) {
      expect((error as StockHistoryError).code).toBe('ABORTED');
    }
  });
});

describe('Provider 级传输故障退避状态与故障分类', () => {
  const [eastmoney] = STOCK_HISTORY_PROVIDERS;
  const url = eastmoneyStockKlineUrl('600000', 'SSE', 'qfq');

  function createFakeClock(startMs = 1_000_000) {
    let current = startMs;
    return {
      nowMs: () => current,
      advance: (ms: number) => { current += ms; },
    };
  }

  it('连续传输失败达到阈值后进入冷却；成功响应清除退避与连续计数', async () => {
    const clock = createFakeClock();
    const cooldown = createStockProviderCooldown({ nowMs: clock.nowMs });
    const failing = vi.fn(async () => { throw new Error('Failed to fetch'); });
    for (let index = 0; index < STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD; index += 1) {
      await expect(fetchStockHistoryPayload(eastmoney, url, { fetchImpl: failing, providerCooldown: cooldown }))
        .rejects.toMatchObject({ code: 'PROVIDER_HTTP_ERROR' });
      if (index < STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD - 1) {
        expect(cooldown.isOpen('eastmoney')).toBe(false);
      }
    }
    expect(cooldown.isOpen('eastmoney')).toBe(true);
    expect(cooldown.activeSkip('eastmoney')).toMatchObject({ code: 'PROVIDER_HTTP_ERROR' });

    // cooldown 到期自动解除，允许探测。
    clock.advance(STOCK_HISTORY_PROVIDER_COOLDOWN_MS);
    expect(cooldown.isOpen('eastmoney')).toBe(false);

    const succeeding = vi.fn(async () => jsonResponse({ ok: true }));
    await expect(fetchStockHistoryPayload(eastmoney, url, { fetchImpl: succeeding, providerCooldown: cooldown }))
      .resolves.toEqual({ ok: true });
    expect(cooldown.isOpen('eastmoney')).toBe(false);

    // 成功后再次失败只累计 1 次，不达阈值不会立即冷却。
    await expect(fetchStockHistoryPayload(eastmoney, url, { fetchImpl: failing, providerCooldown: cooldown }))
      .rejects.toMatchObject({ code: 'PROVIDER_HTTP_ERROR' });
    expect(cooldown.isOpen('eastmoney')).toBe(false);
  });

  it('明确的账户/TLS 传输标记计入；HTTP 状态错误（含重试耗尽文案）与解析错误不计入', async () => {
    const explicitMarker = vi.fn(async () => {
      throw new Error('请求失败：EASTMONEY_TLS_BACKEND_UNAVAILABLE: push2his 需要已安装的 OpenSSL curl.exe');
    });
    const markerCooldown = createStockProviderCooldown({ nowMs: () => 1_000_000 });
    for (let index = 0; index < STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD; index += 1) {
      await expect(fetchStockHistoryPayload(eastmoney, url, { fetchImpl: explicitMarker, providerCooldown: markerCooldown }))
        .rejects.toMatchObject({ code: 'PROVIDER_HTTP_ERROR' });
    }
    expect(markerCooldown.isOpen('eastmoney')).toBe(true);

    const nonTransport = createStockProviderCooldown({ nowMs: () => 1_000_000 });
    const attempts = STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD + 2;
    // fetchWithTransientRetry 在 HTTP 状态失败时抛出的错误文案。
    for (let index = 0; index < attempts; index += 1) {
      await expect(fetchStockHistoryPayload(eastmoney, url, {
        fetchImpl: async () => { throw new Error('东方财富股票历史 HTTP 503'); },
        providerCooldown: nonTransport,
      })).rejects.toMatchObject({ code: 'PROVIDER_HTTP_ERROR' });
    }
    // 注入 fetchImpl 直接返回非 2xx 响应。
    for (let index = 0; index < attempts; index += 1) {
      await expect(fetchStockHistoryPayload(eastmoney, url, {
        fetchImpl: async () => new Response('', { status: 503 }),
        providerCooldown: nonTransport,
      })).rejects.toMatchObject({ code: 'PROVIDER_HTTP_ERROR' });
    }
    // 响应到达但不是 JSON。
    for (let index = 0; index < attempts; index += 1) {
      await expect(fetchStockHistoryPayload(eastmoney, url, {
        fetchImpl: async () => new Response('<html>bad</html>', { status: 200 }),
        providerCooldown: nonTransport,
      })).rejects.toMatchObject({ code: 'INVALID_PROVIDER_PAYLOAD' });
    }
    expect(nonTransport.isOpen('eastmoney')).toBe(false);
  });

  it('请求超时计入 Provider 传输失败；取消不计入也不重置', async () => {
    const timeoutCooldown = createStockProviderCooldown({ nowMs: () => 1_000_000 });
    const hanging = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    for (let index = 0; index < STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD; index += 1) {
      // 等共享 150ms 起点间隔过去，确保超时发生在请求阶段而非本地限流排队阶段。
      await new Promise((resolve) => setTimeout(resolve, 200));
      await expect(fetchStockHistoryPayload(eastmoney, url, {
        fetchImpl: hanging,
        timeoutMs: 20,
        providerCooldown: timeoutCooldown,
      })).rejects.toMatchObject({ code: 'PROVIDER_TIMEOUT' });
    }
    expect(timeoutCooldown.isOpen('eastmoney')).toBe(true);
    expect(timeoutCooldown.activeSkip('eastmoney')).toMatchObject({ code: 'PROVIDER_TIMEOUT' });

    const abortCooldown = createStockProviderCooldown({ nowMs: () => 1_000_000 });
    const aborted = new AbortController();
    aborted.abort();
    const neverCalled = vi.fn(async () => jsonResponse({}));
    for (let index = 0; index < STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD + 1; index += 1) {
      await expect(fetchStockHistoryPayload(eastmoney, url, {
        fetchImpl: neverCalled,
        signal: aborted.signal,
        providerCooldown: abortCooldown,
      })).rejects.toMatchObject({ code: 'ABORTED' });
    }
    expect(neverCalled).not.toHaveBeenCalled();
    expect(abortCooldown.isOpen('eastmoney')).toBe(false);

    for (let index = 0; index < STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD + 1; index += 1) {
      const controller = new AbortController();
      const midFlight = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }));
      setTimeout(() => controller.abort(), 5);
      await expect(fetchStockHistoryPayload(eastmoney, url, {
        fetchImpl: midFlight,
        signal: controller.signal,
        timeoutMs: 5000,
        providerCooldown: abortCooldown,
      })).rejects.toMatchObject({ code: 'ABORTED' });
    }
    expect(abortCooldown.isOpen('eastmoney')).toBe(false);
  });

  it('providerCooldown: null 显式关闭退避，不触碰默认进程内单例', async () => {
    resetStockProviderCooldown();
    const failing = vi.fn(async () => { throw new Error('Failed to fetch'); });
    for (let index = 0; index < STOCK_HISTORY_PROVIDER_COOLDOWN_THRESHOLD + 1; index += 1) {
      await expect(fetchStockHistoryPayload(eastmoney, url, {
        fetchImpl: failing,
        providerCooldown: null,
      })).rejects.toMatchObject({ code: 'PROVIDER_HTTP_ERROR' });
    }
    expect(getDefaultStockProviderCooldown().isOpen('eastmoney')).toBe(false);
  });
});
