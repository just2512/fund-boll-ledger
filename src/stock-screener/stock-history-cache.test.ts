import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DailyBar } from '../etf-screener/history';
import {
  createHistoryCacheRecord,
  type HistoryCacheIdentity,
  type HistoryCacheRecord,
} from '../etf-screener/history';
import {
  createHistoryCacheRepository,
  historyCacheIdentityKey,
  type HistoryCacheDriver,
  type HistoryCacheRepository,
} from '../etf-screener/history-cache-storage';
import {
  STOCK_QFQ_ADJUSTMENT_VERIFICATION,
  createStockProviderCooldown,
  eastmoneyStockKlineUrl,
  fetchStockDailyHistory,
  resetStockProviderCooldown,
  tencentStockKlineUrl,
} from './stock-history';
import { STOCK_HISTORY_PROVIDERS } from './stock-history-providers';
import type { StockHistoryResult } from './stock-history-contract';
import { STOCK_HISTORY_MIN_BARS } from './stock-history-validation';
import {
  STOCK_HISTORY_CACHE_SCHEMA_VERSION,
  stockHistoryCacheIdentity,
} from './stock-history-cache';

const TODAY = '2026-12-31';
const DAY1_NOW = () => new Date('2026-12-30T08:00:00.000Z');
const DAY2_NOW = () => new Date('2026-12-31T08:00:00.000Z');
const QFQ_REQUEST = { code: '600000', exchange: 'SSE' as const, adjustment: 'qfq' as const };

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
type FetchMock = ReturnType<typeof vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>>;

function routedFetch(handlers: { eastmoney?: Handler; tencent?: Handler }): FetchMock {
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

function tencentOnly(bars: readonly DailyBar[], code = '600000', exchange: 'SSE' | 'SZSE' = 'SSE') {
  return routedFetch({
    eastmoney: () => { throw new Error('unreachable'); },
    tencent: () => jsonResponse(tencentPayload(code, exchange, 'qfqday', bars)),
  });
}

function memoryStore(): {
  values: Map<string, unknown>;
  driver: HistoryCacheDriver;
  repository: HistoryCacheRepository;
} {
  const values = new Map<string, unknown>();
  const driver: HistoryCacheDriver = {
    get: vi.fn(async (key: string) => values.get(key)),
    put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
  };
  return { values, driver, repository: createHistoryCacheRepository(driver) };
}

function expectOk(result: StockHistoryResult) {
  if (!result.ok) throw new Error(`expected ok, got: ${result.reason} ${result.error}`);
  return result.history;
}

function expectFailure(result: StockHistoryResult) {
  if (result.ok) throw new Error('expected failure');
  return result;
}

function tencentIdentity(overrides: Partial<{ code: string; exchange: 'SH' | 'SZ'; adjustment: 'none' | 'qfq' | 'hfq' }> = {}): HistoryCacheIdentity {
  return {
    assetType: 'stock',
    code: overrides.code ?? '600000',
    exchange: overrides.exchange ?? 'SH',
    provider: 'tencent',
    adjustment: overrides.adjustment ?? 'qfq',
    timeframe: '1d',
    schemaVersion: STOCK_HISTORY_CACHE_SCHEMA_VERSION,
    parserVersion: 'tencent-newfqkline-stock-v1',
  };
}

function cachedRecord(
  bars: readonly DailyBar[],
  options: {
    identity?: HistoryCacheIdentity;
    fetchedAt?: string;
    probeAt?: string;
    probeTradingDate?: string;
  } = {},
): HistoryCacheRecord {
  const identity = options.identity ?? tencentIdentity();
  return createHistoryCacheRecord({
    identity,
    fetchedAt: options.fetchedAt ?? '2026-12-30T08:00:00.000Z',
    bars,
    historyComplete: true,
    lastSuccessfulProbeAt: options.probeAt ?? '2026-12-30T08:00:00.000Z',
    lastSuccessfulProbeTradingDate: options.probeTradingDate ?? '2026-12-30',
  });
}

describe('股票历史缓存身份', () => {
  it('身份字段完整：assetType=stock、SH/SZ 映射、Provider 稳定 id、1d、schemaVersion、parserVersion', () => {
    const [eastmoneyProvider, tencentProvider] = STOCK_HISTORY_PROVIDERS;
    expect(STOCK_HISTORY_CACHE_SCHEMA_VERSION).toBeGreaterThanOrEqual(1);
    expect(stockHistoryCacheIdentity(QFQ_REQUEST, eastmoneyProvider)).toEqual({
      assetType: 'stock',
      code: '600000',
      exchange: 'SH',
      provider: 'eastmoney',
      adjustment: 'qfq',
      timeframe: '1d',
      schemaVersion: STOCK_HISTORY_CACHE_SCHEMA_VERSION,
      parserVersion: 'eastmoney-stock-kline-v1',
    });
    expect(stockHistoryCacheIdentity(
      { code: '000001', exchange: 'SZSE', adjustment: 'none' },
      tencentProvider,
    )).toEqual({
      assetType: 'stock',
      code: '000001',
      exchange: 'SZ',
      provider: 'tencent',
      adjustment: 'none',
      timeframe: '1d',
      schemaVersion: STOCK_HISTORY_CACHE_SCHEMA_VERSION,
      parserVersion: 'tencent-newfqkline-stock-v1',
    });
  });

  it('Provider / parserVersion / adjustment / exchange / schemaVersion 任一变化都分键', () => {
    const [eastmoneyProvider, tencentProvider] = STOCK_HISTORY_PROVIDERS;
    const base = stockHistoryCacheIdentity(QFQ_REQUEST, tencentProvider);
    const keys = new Set<string>([
      historyCacheIdentityKey(base),
      historyCacheIdentityKey(stockHistoryCacheIdentity(QFQ_REQUEST, eastmoneyProvider)),
      historyCacheIdentityKey(stockHistoryCacheIdentity(
        { ...QFQ_REQUEST, adjustment: 'none' }, tencentProvider,
      )),
      historyCacheIdentityKey(stockHistoryCacheIdentity(
        { ...QFQ_REQUEST, adjustment: 'hfq' }, tencentProvider,
      )),
      historyCacheIdentityKey(stockHistoryCacheIdentity(
        { code: '000001', exchange: 'SZSE', adjustment: 'qfq' }, tencentProvider,
      )),
      historyCacheIdentityKey(stockHistoryCacheIdentity(QFQ_REQUEST, {
        id: tencentProvider.id,
        parserVersion: 'tencent-newfqkline-stock-v2',
      })),
      historyCacheIdentityKey({ ...base, schemaVersion: base.schemaVersion + 1 }),
    ]);
    expect(keys.size).toBe(7);
    expect(historyCacheIdentityKey(base)).toBe(
      `stock|600000|SH|tencent|qfq|1d|${STOCK_HISTORY_CACHE_SCHEMA_VERSION}|tencent-newfqkline-stock-v1`,
    );
  });
});

describe('股票历史缓存冷/暖请求', () => {
  it('冷请求成功写入完整缓存；同一交易日第二次请求不访问 Provider/网络，结果、来源、复权与 bars 一致且 fetchedAt 不伪造', async () => {
    const { values, driver, repository } = memoryStore();
    const bars = makeBars(130);
    const coldFetch = tencentOnly(bars);
    const cold = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl: coldFetch,
      now: () => new Date('2026-12-31T08:00:00.000Z'),
      cacheRepository: repository,
    }));
    expect(coldFetch).toHaveBeenCalledTimes(2);
    expect(driver.put).toHaveBeenCalledTimes(1);

    const key = historyCacheIdentityKey(stockHistoryCacheIdentity(QFQ_REQUEST, STOCK_HISTORY_PROVIDERS[1]));
    const saved = values.get(key) as HistoryCacheRecord;
    expect(saved).toMatchObject({
      assetType: 'stock',
      code: '600000',
      exchange: 'SH',
      provider: 'tencent',
      adjustment: 'qfq',
      timeframe: '1d',
      schemaVersion: STOCK_HISTORY_CACHE_SCHEMA_VERSION,
      parserVersion: 'tencent-newfqkline-stock-v1',
      historyComplete: true,
      barCount: 130,
      fetchedAt: '2026-12-31T08:00:00.000Z',
      lastSuccessfulProbeAt: '2026-12-31T08:00:00.000Z',
      lastSuccessfulProbeTradingDate: TODAY,
      firstBarDate: bars[0].date,
      lastBarDate: bars[129].date,
    });
    expect(saved.bars).toEqual(bars);

    const warmFetch = vi.fn(async () => { throw new Error('warm request must not reach network'); });
    const warm = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl: warmFetch,
      now: () => new Date('2026-12-31T09:30:00.000Z'),
      cacheRepository: repository,
    }));
    expect(warmFetch).not.toHaveBeenCalled();
    expect(driver.put).toHaveBeenCalledTimes(1);
    // 冷启动：读东财/腾讯两个身份均 miss（2 次）；暖请求：读东财 miss + 腾讯 hit（2 次）。
    expect(driver.get).toHaveBeenCalledTimes(4);
    expect(warm.provider).toBe(cold.provider);
    expect(warm.provider).toBe('腾讯行情');
    expect(warm.parserVersion).toBe(cold.parserVersion);
    expect(warm.sourceUrl).toBe(cold.sourceUrl);
    expect(warm.sourceUrl).toBe(tencentStockKlineUrl('600000', 'SSE', 'qfq'));
    expect(warm.adjustment).toBe('qfq');
    expect(warm.adjustmentVerification).toBe(STOCK_QFQ_ADJUSTMENT_VERIFICATION);
    expect(warm.bars).toEqual(cold.bars);
    expect(warm.bars).toEqual(bars);
    expect(warm.barCount).toBe(130);
    expect(warm.firstBarDate).toBe(cold.firstBarDate);
    expect(warm.lastBarDate).toBe(cold.lastBarDate);
    expect(warm.fetchedAt).toBe(cold.fetchedAt);
    expect(warm.fetchedAt).toBe('2026-12-31T08:00:00.000Z');
  });

  it('东方财富独立身份同日命中：不回退腾讯、不发网络请求', async () => {
    const { repository } = memoryStore();
    const bars = makeBars(130, '2024-01-01', 8);
    const coldFetch = routedFetch({
      eastmoney: () => jsonResponse(eastmoneyPayload('600000', bars)),
    });
    const cold = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl: coldFetch,
      now: DAY2_NOW,
      cacheRepository: repository,
    }));
    expect(cold.provider).toBe('东方财富');
    expect(cold.sourceUrl).toBe(eastmoneyStockKlineUrl('600000', 'SSE', 'qfq'));
    expect(coldFetch).toHaveBeenCalledTimes(1);

    const warmFetch = routedFetch({});
    const warm = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl: warmFetch,
      now: DAY2_NOW,
      cacheRepository: repository,
    }));
    expect(warmFetch).not.toHaveBeenCalled();
    expect(warm.provider).toBe('东方财富');
    expect(warm.bars).toEqual(bars);
    expect(warm.fetchedAt).toBe(cold.fetchedAt);
  });

  it('不传 cacheRepository 且环境无 IndexedDB 时行为与原实现一致（每次请求 Provider）', async () => {
    expect(typeof globalThis.indexedDB).toBe('undefined');
    const bars = makeBars(130);
    const fetchImpl = tencentOnly(bars);
    expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: DAY2_NOW }));
    expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: DAY2_NOW }));
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });
});

describe('股票历史缓存：新交易日同源探测与更新', () => {
  it('新交易日执行同源探测并推进成功探测日期；数据无新变化时更新 fetchedAt/probeDate', async () => {
    const { values, driver, repository } = memoryStore();
    const bars = makeBars(130);
    expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl: tencentOnly(bars),
      now: DAY1_NOW,
      cacheRepository: repository,
    }));
    expect(driver.put).toHaveBeenCalledTimes(1);

    const day2Fetch = tencentOnly(bars);
    const day2 = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl: day2Fetch,
      now: DAY2_NOW,
      cacheRepository: repository,
    }));
    // 东财无缓存 miss 尝试一次网络 + 腾讯 stale 探测一次
    expect(day2Fetch).toHaveBeenCalledTimes(2);
    expect(day2.bars).toEqual(bars);
    expect(day2.provider).toBe('腾讯行情');
    expect(day2.fetchedAt).toBe('2026-12-31T08:00:00.000Z');
    expect(driver.put).toHaveBeenCalledTimes(2);

    const key = historyCacheIdentityKey(stockHistoryCacheIdentity(QFQ_REQUEST, STOCK_HISTORY_PROVIDERS[1]));
    const saved = values.get(key) as HistoryCacheRecord;
    expect(saved.lastSuccessfulProbeTradingDate).toBe(TODAY);
    expect(saved.lastSuccessfulProbeAt).toBe('2026-12-31T08:00:00.000Z');
    expect(saved.fetchedAt).toBe('2026-12-31T08:00:00.000Z');
    expect(saved.lastBarDate).toBe(bars[129].date);
    expect(saved.barCount).toBe(130);
  });

  it('新交易日出现新 K 线：同源重叠校验通过后合并更新并返回新序列', async () => {
    const { values, driver, repository } = memoryStore();
    const day1Bars = makeBars(130);
    expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl: tencentOnly(day1Bars),
      now: DAY1_NOW,
      cacheRepository: repository,
    }));

    const newBar: DailyBar = {
      date: '2026-12-31',
      close: 11.5,
      open: 11.4,
      high: 11.6,
      low: 11.3,
      volume: 5000,
      amount: 5_000_000,
    };
    const day2Bars = [...day1Bars, newBar];
    const day2 = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl: tencentOnly(day2Bars),
      now: DAY2_NOW,
      cacheRepository: repository,
    }));
    expect(day2.bars).toHaveLength(131);
    expect(day2.lastBarDate).toBe('2026-12-31');
    expect(day2.bars[130]).toEqual(newBar);
    expect(driver.put).toHaveBeenCalledTimes(2);

    const key = historyCacheIdentityKey(stockHistoryCacheIdentity(QFQ_REQUEST, STOCK_HISTORY_PROVIDERS[1]));
    const saved = values.get(key) as HistoryCacheRecord;
    expect(saved.barCount).toBe(131);
    expect(saved.lastBarDate).toBe('2026-12-31');
    expect(saved.lastSuccessfulProbeTradingDate).toBe(TODAY);
    expect(saved.cacheKey).toContain('2026-12-31');
  });

  it('新交易日同源探测失败：不返回过期缓存冒充新鲜，全部失败时明确 ok:false 且不写缓存', async () => {
    const { values, driver, repository } = memoryStore();
    const bars = makeBars(130);
    expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl: tencentOnly(bars),
      now: DAY1_NOW,
      cacheRepository: repository,
    }));
    const key = historyCacheIdentityKey(stockHistoryCacheIdentity(QFQ_REQUEST, STOCK_HISTORY_PROVIDERS[1]));
    const before = values.get(key) as HistoryCacheRecord;
    expect(driver.put).toHaveBeenCalledTimes(1);

    const failingFetch = routedFetch({
      eastmoney: () => { throw new Error('unreachable'); },
      tencent: () => new Response('', { status: 503 }),
    });
    const failure = expectFailure(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl: failingFetch,
      now: DAY2_NOW,
      cacheRepository: repository,
    }));
    expect(failure.reason).toBe('PROVIDER_HTTP_ERROR');
    expect(failure.error).toContain('tencent: 腾讯股票历史 HTTP 503');
    expect(failingFetch).toHaveBeenCalledTimes(2);
    expect(driver.put).toHaveBeenCalledTimes(1);
    expect(values.get(key)).toEqual(before);
    expect(before.lastSuccessfulProbeTradingDate).toBe('2026-12-30');
  });

  it('东财 stale 缓存探测失败时回退腾讯并各自维护缓存，不返回东财旧缓存', async () => {
    const { values, repository } = memoryStore();
    const eastmoneyBars = makeBars(130, '2024-01-01', 8);
    const tencentBars = makeBars(130, '2025-01-01', 20);
    expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl: routedFetch({ eastmoney: () => jsonResponse(eastmoneyPayload('600000', eastmoneyBars)) }),
      now: DAY1_NOW,
      cacheRepository: repository,
    }));

    const day2Fetch = routedFetch({
      eastmoney: () => { throw new Error('connect timeout'); },
      tencent: () => jsonResponse(tencentPayload('600000', 'SSE', 'qfqday', tencentBars)),
    });
    const day2 = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl: day2Fetch,
      now: DAY2_NOW,
      cacheRepository: repository,
    }));
    expect(day2.provider).toBe('腾讯行情');
    expect(day2.bars).toEqual(tencentBars);
    expect(day2Fetch).toHaveBeenCalledTimes(2);

    const eastmoneyKey = historyCacheIdentityKey(stockHistoryCacheIdentity(QFQ_REQUEST, STOCK_HISTORY_PROVIDERS[0]));
    const tencentKey = historyCacheIdentityKey(stockHistoryCacheIdentity(QFQ_REQUEST, STOCK_HISTORY_PROVIDERS[1]));
    expect((values.get(eastmoneyKey) as HistoryCacheRecord).lastSuccessfulProbeTradingDate).toBe('2026-12-30');
    expect((values.get(tencentKey) as HistoryCacheRecord).lastSuccessfulProbeTradingDate).toBe(TODAY);
    expect((values.get(tencentKey) as HistoryCacheRecord).bars).toEqual(tencentBars);
  });

  it('新数据与旧缓存重叠冲突：整只以本次全量结果覆盖，不静默拼接冲突数据', async () => {
    const { values, repository } = memoryStore();
    const day1Bars = makeBars(130);
    expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl: tencentOnly(day1Bars),
      now: DAY1_NOW,
      cacheRepository: repository,
    }));

    const revisedBars = day1Bars.map((bar, index) => (index === 50
      ? {
        ...bar,
        close: Number((bar.close + 0.5).toFixed(2)),
        high: Number((bar.high! + 0.5).toFixed(2)),
      }
      : bar));
    const day2 = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl: tencentOnly(revisedBars),
      now: DAY2_NOW,
      cacheRepository: repository,
    }));
    expect(day2.bars).toEqual(revisedBars);
    expect(day2.bars[50].close).toBe(revisedBars[50].close);

    const key = historyCacheIdentityKey(stockHistoryCacheIdentity(QFQ_REQUEST, STOCK_HISTORY_PROVIDERS[1]));
    const saved = values.get(key) as HistoryCacheRecord;
    expect(saved.bars).toEqual(revisedBars);
    expect(saved.barCount).toBe(130);
    expect(saved.lastSuccessfulProbeTradingDate).toBe(TODAY);
  });
});

describe('股票历史缓存：损坏/身份不匹配/数据不足自动恢复', () => {
  it('缓存记录损坏（barCount 不符 / 坏 bar / 非对象）时重新请求并覆盖恢复', async () => {
    const bars = makeBars(130);
    const key = historyCacheIdentityKey(tencentIdentity());
    const corruptions: Array<(record: HistoryCacheRecord) => unknown> = [
      (record) => ({ ...record, barCount: 999 }),
      (record) => ({ ...record, bars: [{ ...record.bars[0], close: -1 }, ...record.bars.slice(1)] }),
      (record) => ({ ...record, bars: [...record.bars].reverse() }),
      () => 'corrupted',
    ];
    for (const corrupt of corruptions) {
      const { values, driver, repository } = memoryStore();
      values.set(key, corrupt(cachedRecord(bars, { probeTradingDate: TODAY, probeAt: '2026-12-31T08:00:00.000Z' })));
      const fetchImpl = tencentOnly(bars);
      const history = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
        fetchImpl,
        now: DAY2_NOW,
        cacheRepository: repository,
        // 本用例重复注入东财传输失败以遍历损坏场景，显式关闭 Provider 退避以保持每轮都请求。
        providerCooldown: null,
      }));
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(driver.put).toHaveBeenCalledTimes(1);
      expect(history.bars).toEqual(bars);
      const restored = values.get(key) as HistoryCacheRecord;
      expect(restored.barCount).toBe(130);
      expect(restored.lastSuccessfulProbeTradingDate).toBe(TODAY);
      expect(restored.bars).toEqual(bars);
    }
  });

  it('缓存条数不足（<120）或含未来日期：视为无效 miss，重新请求并写回完整有效记录', async () => {
    const key = historyCacheIdentityKey(tencentIdentity());
    const cases: HistoryCacheRecord[] = [
      cachedRecord(makeBars(STOCK_HISTORY_MIN_BARS - 1), {
        probeTradingDate: TODAY,
        probeAt: '2026-12-31T08:00:00.000Z',
      }),
      cachedRecord([...makeBars(130), {
        date: '2027-01-02', close: 12, open: 11.9, high: 12.1, low: 11.8, volume: 100, amount: 1000,
      }], {
        probeTradingDate: '2027-01-02',
        probeAt: '2027-01-02T08:00:00.000Z',
      }),
    ];
    for (const record of cases) {
      const { values, driver, repository } = memoryStore();
      values.set(key, record);
      const bars = makeBars(130);
      const fetchImpl = tencentOnly(bars);
      const history = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
        fetchImpl,
        now: DAY2_NOW,
        cacheRepository: repository,
      }));
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(driver.put).toHaveBeenCalledTimes(1);
      expect(history.bars).toEqual(bars);
      expect((values.get(key) as HistoryCacheRecord).bars).toEqual(bars);
    }
  });

  it('身份不匹配（错 Provider 记录挂在腾讯键下）：校验拒绝为 miss，重新请求并写回正确身份', async () => {
    const bars = makeBars(130);
    const tencentKey = historyCacheIdentityKey(tencentIdentity());
    const wrongRecord = createHistoryCacheRecord({
      identity: {
        ...tencentIdentity(),
        provider: 'eastmoney',
        parserVersion: 'eastmoney-stock-kline-v1',
      },
      fetchedAt: '2026-12-31T08:00:00.000Z',
      bars,
      historyComplete: true,
      lastSuccessfulProbeAt: '2026-12-31T08:00:00.000Z',
      lastSuccessfulProbeTradingDate: TODAY,
    });
    const { values, driver, repository } = memoryStore();
    values.set(tencentKey, wrongRecord);
    const fetchImpl = tencentOnly(bars);
    const history = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl,
      now: DAY2_NOW,
      cacheRepository: repository,
    }));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(driver.put).toHaveBeenCalledTimes(1);
    expect(history.provider).toBe('腾讯行情');
    expect((values.get(tencentKey) as HistoryCacheRecord).provider).toBe('tencent');
  });

  it('parserVersion 改变：旧 parser 的同日缓存不复用，按新身份重新请求并写入新键', async () => {
    const bars = makeBars(130);
    const oldIdentity = { ...tencentIdentity(), parserVersion: 'tencent-newfqkline-stock-v0' };
    const oldKey = historyCacheIdentityKey(oldIdentity);
    const { values, driver, repository } = memoryStore();
    const oldRecord = cachedRecord(bars, {
      identity: oldIdentity,
      probeTradingDate: TODAY,
      probeAt: '2026-12-31T08:00:00.000Z',
    });
    values.set(oldKey, oldRecord);
    const fetchImpl = tencentOnly(bars);
    const history = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl,
      now: DAY2_NOW,
      cacheRepository: repository,
    }));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(driver.put).toHaveBeenCalledTimes(1);
    expect(history.parserVersion).toBe('tencent-newfqkline-stock-v1');
    expect(values.get(oldKey)).toEqual(oldRecord);
    const newKey = historyCacheIdentityKey(tencentIdentity());
    expect((values.get(newKey) as HistoryCacheRecord).parserVersion).toBe('tencent-newfqkline-stock-v1');
  });

  it('缓存读取抛错按 miss 处理，仍正常请求并返回结果', async () => {
    const bars = makeBars(130);
    const repository: HistoryCacheRepository = {
      load: vi.fn(async () => { throw new Error('indexeddb unavailable'); }),
      save: vi.fn(async () => {}),
    };
    const fetchImpl = tencentOnly(bars);
    const history = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl,
      now: DAY2_NOW,
      cacheRepository: repository,
    }));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(repository.save).toHaveBeenCalledTimes(1);
    expect(history.bars).toEqual(bars);
  });
});

describe('股票历史缓存：Provider / 复权 / 交易所隔离', () => {
  it('Provider 隔离：腾讯同日缓存只以腾讯自身身份返回，不冒充东财；东财缓存独立挂东财键', async () => {
    const { values, repository } = memoryStore();
    const tencentBars = makeBars(130, '2025-01-01', 10);
    expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl: tencentOnly(tencentBars),
      now: DAY2_NOW,
      cacheRepository: repository,
    }));
    const eastmoneyBars = makeBars(130, '2024-01-01', 30);
    const eastmoneyFetch = routedFetch({
      eastmoney: () => jsonResponse(eastmoneyPayload('600000', eastmoneyBars)),
    });
    const reused = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl: eastmoneyFetch,
      now: DAY2_NOW,
      cacheRepository: repository,
    }));
    expect(eastmoneyFetch).not.toHaveBeenCalled();
    expect(reused.provider).toBe('腾讯行情');
    expect(reused.parserVersion).toBe('tencent-newfqkline-stock-v1');
    expect(reused.sourceUrl).toBe(tencentStockKlineUrl('600000', 'SSE', 'qfq'));
    expect(reused.bars).toEqual(tencentBars);

    // 独立仓库：东财冷启动成功后同日命中，缓存写东财键、Provider 为东财自身。
    const eastmoneyStore = memoryStore();
    const coldEastmoney = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl: eastmoneyFetch,
      now: DAY2_NOW,
      cacheRepository: eastmoneyStore.repository,
    }));
    expect(coldEastmoney.provider).toBe('东方财富');
    expect(eastmoneyFetch).toHaveBeenCalledTimes(1);
    const eastmoneyKey = historyCacheIdentityKey(stockHistoryCacheIdentity(QFQ_REQUEST, STOCK_HISTORY_PROVIDERS[0]));
    const tencentKey = historyCacheIdentityKey(stockHistoryCacheIdentity(QFQ_REQUEST, STOCK_HISTORY_PROVIDERS[1]));
    expect((eastmoneyStore.values.get(eastmoneyKey) as HistoryCacheRecord).provider).toBe('eastmoney');
    expect(eastmoneyStore.values.has(tencentKey)).toBe(false);
    const warmEastmoneyFetch = routedFetch({});
    const warmEastmoney = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl: warmEastmoneyFetch,
      now: DAY2_NOW,
      cacheRepository: eastmoneyStore.repository,
    }));
    expect(warmEastmoneyFetch).not.toHaveBeenCalled();
    expect(warmEastmoney.provider).toBe('东方财富');
    expect(warmEastmoney.bars).toEqual(eastmoneyBars);
    expect((values.get(tencentKey) as HistoryCacheRecord).provider).toBe('tencent');
    expect(values.has(eastmoneyKey)).toBe(false);
  });

  it('adjustment 隔离：qfq 缓存不被 none/hfq 复用（含 hfq unknown 语义不变）', async () => {
    const { values, driver, repository } = memoryStore();
    const bars = makeBars(130);
    expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl: tencentOnly(bars),
      now: DAY2_NOW,
      cacheRepository: repository,
      providerCooldown: null,
    }));
    expect(driver.put).toHaveBeenCalledTimes(1);

    for (const adjustment of ['none', 'hfq'] as const) {
      const key = adjustment === 'none' ? 'day' : 'hfqday';
      const fetchImpl = routedFetch({
        eastmoney: () => { throw new Error('unreachable'); },
        tencent: () => jsonResponse(tencentPayload('600000', 'SSE', key, bars)),
      });
      const history = expectOk(await fetchStockDailyHistory(
        { ...QFQ_REQUEST, adjustment },
        { fetchImpl, now: DAY2_NOW, cacheRepository: repository, providerCooldown: null },
      ));
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(history.adjustment).toBe(adjustment);
      expect(history.adjustmentVerification.status).toBe('unknown');
      expect(history.sourceUrl).toBe(tencentStockKlineUrl('600000', 'SSE', adjustment));
    }
    expect(driver.put).toHaveBeenCalledTimes(3);
    const keys = [...values.keys()];
    expect(keys).toHaveLength(3);
    expect(keys.some((key) => key.includes('|none|'))).toBe(true);
    expect(keys.some((key) => key.includes('|hfq|'))).toBe(true);
    expect(keys.some((key) => key.includes('|qfq|'))).toBe(true);

    // 同一交易日再次请求 none：只命中 none 自身缓存
    const noneWarmFetch = routedFetch({});
    const warm = expectOk(await fetchStockDailyHistory(
      { ...QFQ_REQUEST, adjustment: 'none' },
      { fetchImpl: noneWarmFetch, now: DAY2_NOW, cacheRepository: repository },
    ));
    expect(noneWarmFetch).not.toHaveBeenCalled();
    expect(warm.adjustment).toBe('none');
  });

  it('SSE / SZSE 隔离：SH 与 SZ 各自独立缓存并在同日命中', async () => {
    const { values, repository } = memoryStore();
    const sseBars = makeBars(130, '2025-01-01', 10);
    const szseBars = makeBars(130, '2025-01-01', 20);
    expectOk(await fetchStockDailyHistory(
      { code: '600000', exchange: 'SSE', adjustment: 'qfq' },
      { fetchImpl: tencentOnly(sseBars, '600000', 'SSE'), now: DAY2_NOW, cacheRepository: repository },
    ));
    expectOk(await fetchStockDailyHistory(
      { code: '000001', exchange: 'SZSE', adjustment: 'qfq' },
      { fetchImpl: tencentOnly(szseBars, '000001', 'SZSE'), now: DAY2_NOW, cacheRepository: repository },
    ));
    const keys = [...values.keys()];
    expect(keys).toHaveLength(2);
    expect(keys.filter((key) => key.includes('|SH|'))).toHaveLength(1);
    expect(keys.filter((key) => key.includes('|SZ|'))).toHaveLength(1);
    expect(keys.some((key) => key.startsWith('stock|600000|SH|'))).toBe(true);
    expect(keys.some((key) => key.startsWith('stock|000001|SZ|'))).toBe(true);

    const warmFetch = routedFetch({});
    const sseWarm = expectOk(await fetchStockDailyHistory(
      { code: '600000', exchange: 'SSE', adjustment: 'qfq' },
      { fetchImpl: warmFetch, now: DAY2_NOW, cacheRepository: repository },
    ));
    const szseWarm = expectOk(await fetchStockDailyHistory(
      { code: '000001', exchange: 'SZSE', adjustment: 'qfq' },
      { fetchImpl: warmFetch, now: DAY2_NOW, cacheRepository: repository },
    ));
    expect(warmFetch).not.toHaveBeenCalled();
    expect(sseWarm.bars).toEqual(sseBars);
    expect(szseWarm.bars).toEqual(szseBars);
  });
});

describe('股票历史缓存：取消、失败与静默降级', () => {
  it('预取消请求不读缓存、不请求网络、不写缓存', async () => {
    const { driver, repository } = memoryStore();
    const fetchImpl = tencentOnly(makeBars(130));
    const controller = new AbortController();
    controller.abort();
    const failure = expectFailure(await fetchStockDailyHistory(
      { ...QFQ_REQUEST, signal: controller.signal },
      { fetchImpl, now: DAY2_NOW, cacheRepository: repository },
    ));
    expect(failure.reason).toBe('ABORTED');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(driver.get).not.toHaveBeenCalled();
    expect(driver.put).not.toHaveBeenCalled();
  });

  it('网络进行中取消：不写缓存、不吞取消', async () => {
    const { driver, repository } = memoryStore();
    const controller = new AbortController();
    const hanging = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    setTimeout(() => controller.abort(), 10);
    const failure = expectFailure(await fetchStockDailyHistory(
      { ...QFQ_REQUEST, signal: controller.signal },
      { fetchImpl: hanging, now: DAY2_NOW, timeoutMs: 5000, cacheRepository: repository },
    ));
    expect(failure.reason).toBe('ABORTED');
    expect(driver.put).not.toHaveBeenCalled();
  });

  it('缓存读取期间取消：立即返回 ABORTED，不再请求 Provider 也不写缓存', async () => {
    const controller = new AbortController();
    const save = vi.fn(async () => {});
    const repository: HistoryCacheRepository = {
      load: vi.fn(async () => {
        controller.abort();
        return { valid: false as const, reason: 'cache_missing' };
      }),
      save,
    };
    const fetchImpl = tencentOnly(makeBars(130));
    const failure = expectFailure(await fetchStockDailyHistory(
      { ...QFQ_REQUEST, signal: controller.signal },
      { fetchImpl, now: DAY2_NOW, cacheRepository: repository },
    ));
    expect(failure.reason).toBe('ABORTED');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('Provider 失败/数据不足不写缓存', async () => {
    const { driver, repository } = memoryStore();
    const shortBars = makeBars(STOCK_HISTORY_MIN_BARS - 1);
    const fetchImpl = routedFetch({
      eastmoney: () => jsonResponse(eastmoneyPayload('600000', shortBars)),
      tencent: () => jsonResponse(tencentPayload('600000', 'SSE', 'qfqday', shortBars)),
    });
    const failure = expectFailure(await fetchStockDailyHistory(QFQ_REQUEST, {
      fetchImpl,
      now: DAY2_NOW,
      cacheRepository: repository,
    }));
    expect(failure.reason).toBe('INSUFFICIENT_HISTORY');
    expect(driver.put).not.toHaveBeenCalled();
  });

  it('缓存写入失败不影响成功返回', async () => {
    const bars = makeBars(130);
    const save = vi.fn(async () => { throw new Error('quota exceeded'); });
    const repository: HistoryCacheRepository = {
      load: vi.fn(async () => ({ valid: false as const, reason: 'cache_missing' })),
      save,
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const fetchImpl = tencentOnly(bars);
      const history = expectOk(await fetchStockDailyHistory(QFQ_REQUEST, {
        fetchImpl,
        now: DAY2_NOW,
        cacheRepository: repository,
      }));
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(save).toHaveBeenCalledTimes(1);
      expect(history.bars).toEqual(bars);
      expect(history.provider).toBe('腾讯行情');
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('cacheRepository: null 显式关闭缓存', async () => {
    const bars = makeBars(130);
    const fetchImpl = tencentOnly(bars);
    expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: DAY2_NOW, cacheRepository: null }));
    expectOk(await fetchStockDailyHistory(QFQ_REQUEST, { fetchImpl, now: DAY2_NOW, cacheRepository: null }));
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });
});

describe('股票历史缓存与 Provider 退避互不影响', () => {
  it('东财传输故障冷却后回退腾讯并写腾讯身份缓存；跳过期间不改变缓存身份，同日暖缓存 0 网络', async () => {
    const { values, repository } = memoryStore();
    const cooldown = createStockProviderCooldown({ nowMs: () => 1_000_000 });
    const stocks = [
      { code: '600000', exchange: 'SSE' as const },
      { code: '600001', exchange: 'SSE' as const },
      { code: '600002', exchange: 'SSE' as const },
    ];
    const barsByCode = new Map(stocks.map((stock, index) => [stock.code, makeBars(130, '2025-01-01', 10 + index)]));
    const requested: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('push2his.eastmoney.com')) {
        requested.push('eastmoney');
        throw new Error('Failed to fetch');
      }
      requested.push('tencent');
      const code = /sh(\d{6})/.exec(decodeURIComponent(url))![1]!;
      const bars = barsByCode.get(code)!;
      return jsonResponse(tencentPayload(code, 'SSE', 'qfqday', bars));
    });
    for (const stock of stocks) {
      const history = expectOk(await fetchStockDailyHistory(
        { ...stock, adjustment: 'qfq' },
        { fetchImpl, now: DAY2_NOW, cacheRepository: repository, providerCooldown: cooldown },
      ));
      expect(history.provider).toBe('腾讯行情');
      expect(history.parserVersion).toBe('tencent-newfqkline-stock-v1');
      expect(history.bars).toEqual(barsByCode.get(stock.code));
      expect(values.get(historyCacheIdentityKey(stockHistoryCacheIdentity({ ...stock, adjustment: 'qfq' }, STOCK_HISTORY_PROVIDERS[1]))))
        .toMatchObject({ provider: 'tencent', barCount: 130, lastSuccessfulProbeTradingDate: TODAY });
      expect(values.has(historyCacheIdentityKey(stockHistoryCacheIdentity({ ...stock, adjustment: 'qfq' }, STOCK_HISTORY_PROVIDERS[0]))))
        .toBe(false);
    }
    // 前两只各尝试东财后回退腾讯；第三只东财冷却被跳过，仅请求腾讯。
    expect(requested).toEqual(['eastmoney', 'tencent', 'eastmoney', 'tencent', 'tencent']);
    expect(cooldown.isOpen('eastmoney')).toBe(true);

    // 同日暖缓存：完全 0 网络返回腾讯缓存，身份/来源/解析版本不变。
    const warmFetch = vi.fn(async () => { throw new Error('warm must not reach network'); });
    for (const stock of stocks) {
      const warm = expectOk(await fetchStockDailyHistory(
        { ...stock, adjustment: 'qfq' },
        { fetchImpl: warmFetch, now: DAY2_NOW, cacheRepository: repository, providerCooldown: cooldown },
      ));
      expect(warm.provider).toBe('腾讯行情');
      expect(warm.sourceUrl).toBe(tencentStockKlineUrl(stock.code, stock.exchange, 'qfq'));
      expect(warm.bars).toEqual(barsByCode.get(stock.code));
    }
    expect(warmFetch).not.toHaveBeenCalled();
    expect(values.size).toBe(3);
  });
});
