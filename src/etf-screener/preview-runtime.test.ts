import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createHistoryCacheRecord,
  type DailyBar,
  type HistoryCacheRecord,
} from './history';
import { historyCacheIdentityKey, type HistoryCacheRepository } from './history-cache-storage';
import { FALLBACK_PARSER_VERSION, cacheIdentity } from './manual-scan';
import type { ScanUniverseItem } from './official-scan-universe';
import type { EastmoneyEtfScanQuote } from './eastmoney-scan-source';
import {
  PREVIEW_CANCELLED_MESSAGE,
  canStartConfirmedRefresh,
  canStartManualPreview,
  isPreviewUsableQuote,
  loadPreviewQuotes,
  previewWriteBlocked,
  resolvePreviewDisplaySnapshot,
  runManualIntradayPreview,
  type PreviewRuntimeDependencies,
} from './preview-runtime';

function genBarsEnding(endDate: string, count: number): DailyBar[] {
  const bars: DailyBar[] = [];
  const day = new Date(`${endDate}T00:00:00.000Z`);
  while (bars.length < count) {
    const weekday = day.getUTCDay();
    if (weekday !== 0 && weekday !== 6) {
      bars.unshift({ date: day.toISOString().slice(0, 10), close: 4 + bars.length * 0.001 });
    }
    day.setUTCDate(day.getUTCDate() - 1);
  }
  return bars;
}

function item(code: string, exchange: 'SH' | 'SZ', name = `ETF-${code}`): ScanUniverseItem {
  return {
    code,
    name,
    exchange,
    assetClass: 'unknown',
    marketScope: 'unknown',
    instrumentStatus: 'unknown',
  };
}

const ITEMS = [
  item('510300', 'SH', '沪深300ETF'),
  item('159915', 'SZ', '创业板ETF'),
  item('510500', 'SH', '中证500ETF'),
  item('159901', 'SZ', '深证100ETF'),
  item('512100', 'SH', '中证1000ETF'),
];

function quote(overrides: Partial<EastmoneyEtfScanQuote> & { code: string }): EastmoneyEtfScanQuote {
  return {
    tradingDate: '2026-12-30',
    quoteTime: '2026-12-30 10:30:00（北京时间）',
    price: 4.2,
    source: '东方财富',
    ...overrides,
  };
}

function cacheRepository(entries: Array<{ target: ScanUniverseItem; bars: DailyBar[]; source?: string }>): {
  repository: HistoryCacheRepository;
  save: ReturnType<typeof vi.fn>;
  records: Map<string, HistoryCacheRecord>;
} {
  const records = new Map<string, HistoryCacheRecord>();
  for (const entry of entries) {
    const identity = entry.source === undefined
      ? cacheIdentity(entry.target)
      : cacheIdentity(entry.target, entry.source, FALLBACK_PARSER_VERSION[entry.source as keyof typeof FALLBACK_PARSER_VERSION]);
    const record = createHistoryCacheRecord({
      identity,
      fetchedAt: '2026-12-29T08:00:00.000Z',
      bars: entry.bars,
    });
    records.set(historyCacheIdentityKey(identity), record);
  }
  const validations = new Map([...records.entries()].map(([key, record]) => [key, { valid: true as const, record }]));
  const save = vi.fn(async () => { throw new Error('preview must not write history cache'); });
  const repository: HistoryCacheRepository = {
    load: vi.fn(async (identity) => validations.get(historyCacheIdentityKey(identity)) ?? { valid: false as const, reason: 'cache_missing' }),
    save,
    loadMany: vi.fn(async (identities: readonly { assetType: string }[]) => {
      const found = new Map<string, { valid: true; record: HistoryCacheRecord }>();
      for (const identity of identities) {
        const key = historyCacheIdentityKey(identity as never);
        const validation = validations.get(key);
        if (validation) found.set(key, validation);
      }
      return found;
    }),
  };
  return { repository, save, records };
}

function dependencies(overrides: Partial<PreviewRuntimeDependencies> & {
  repository?: HistoryCacheRepository;
  quotes?: ReadonlyMap<string, EastmoneyEtfScanQuote>;
} = {}): PreviewRuntimeDependencies {
  return {
    loadUniverse: vi.fn(async () => ({ rows: ITEMS })),
    loadQuotes: vi.fn(async () => overrides.quotes ?? new Map()),
    getHistoryCacheRepository: vi.fn(() => overrides.repository ?? cacheRepository([]).repository),
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('P7 盘中预览运行时（只读缓存 + 可信报价）', () => {
  it('同日最新报价构造 provisional 行；日期不一致/无报价/无效价/无缓存行分别 unavailable', async () => {
    const historicalBars = genBarsEnding('2026-12-29', 2000);
    const { repository, save, records } = cacheRepository([
      { target: ITEMS[0], bars: historicalBars },
      { target: ITEMS[1], bars: historicalBars },
      { target: ITEMS[3], bars: historicalBars },
    ]);
    const before = JSON.stringify(records.values().next().value?.bars);
    const quotes = new Map<string, EastmoneyEtfScanQuote>([
      ['SH:510300', quote({ code: '510300', price: 4.25 })],
      ['SZ:159915', quote({ code: '159915', tradingDate: '2026-12-29', quoteTime: '2026-12-29 15:00:00（北京时间）', price: 3.2 })],
      // C (510500) 无报价；D (159901) 价格非法；E (512100) 有效报价但无缓存。
      ['SZ:159901', quote({ code: '159901', price: 0 })],
      ['SH:512100', quote({ code: '512100', price: 5.0 })],
    ]);
    const deps = dependencies({ repository, quotes });
    const snapshot = await runManualIntradayPreview(new AbortController().signal, deps);

    expect(snapshot.mode).toBe('preview');
    expect(snapshot.asOf).toBe('2026-12-30');
    expect(snapshot.rows.map((row) => row.code)).toEqual(['510300', '159915', '510500', '159901', '512100']);

    const [ready, mismatch, noQuote, invalidPrice, noCache] = snapshot.rows;
    expect(ready.periods.daily.status).toBe('ready');
    expect(ready.periods.daily.provisional).toBe(true);
    expect(ready.periods.daily.lastBarDate).toBe('2026-12-30');
    expect(ready.periods.daily.close).toBe(4.25);
    expect(ready.tradingDate).toBe('2026-12-30');
    expect(mismatch.periods.daily.status).toBe('unavailable');
    expect(mismatch.periods.daily.reason).toContain('拒绝混合日期');
    expect(noQuote.periods.daily.status).toBe('unavailable');
    expect(noQuote.periods.daily.reason).toContain('无可用盘中报价');
    expect(invalidPrice.periods.daily.status).toBe('unavailable');
    expect(invalidPrice.periods.daily.reason).toContain('无可用盘中报价');
    expect(noCache.periods.daily.status).toBe('unavailable');
    expect(noCache.periods.daily.reason).toContain('无有效已确认历史缓存');

    // 运行时绝不写缓存，也不修改已确认缓存中的日线。
    expect(save).not.toHaveBeenCalled();
    expect(JSON.stringify(records.values().next().value?.bars)).toBe(before);
  });

  it('支持只读 repository.load 路径（无 loadMany）并优先选择最深的完整确认缓存', async () => {
    const eastmoneyBars = genBarsEnding('2026-12-29', 120);
    const fallbackBars = genBarsEnding('2026-12-29', 200);
    const { repository, save } = cacheRepository([
      { target: ITEMS[0], bars: eastmoneyBars },
      { target: ITEMS[0], bars: fallbackBars, source: 'BaoStock' },
    ]);
    delete repository.loadMany;
    const quotes = new Map<string, EastmoneyEtfScanQuote>([
      ['SH:510300', quote({ code: '510300', price: 4.3 })],
    ]);
    const snapshot = await runManualIntradayPreview(new AbortController().signal, dependencies({
      repository,
      quotes,
      loadUniverse: vi.fn(async () => ({ rows: [ITEMS[0]] })),
    }));
    expect(snapshot.rows[0].periods.daily.status).toBe('ready');
    expect(snapshot.rows[0].historySource).toBe('BaoStock');
    expect(snapshot.rows[0].periods.daily.barCount).toBe(201);
    expect(save).not.toHaveBeenCalled();
  });

  it('没有可用报价或全部行不可用时抛出清晰错误', async () => {
    const deps = dependencies({ quotes: new Map() });
    await expect(runManualIntradayPreview(new AbortController().signal, deps))
      .rejects.toThrow('ETF 盘中预览全部不可用：没有可信交易日期与有效最新价的报价');

    const quotes = new Map<string, EastmoneyEtfScanQuote>([
      ['SH:510300', quote({ code: '510300', price: 4.2 })],
    ]);
    const noCache = cacheRepository([]).repository;
    await expect(runManualIntradayPreview(new AbortController().signal, dependencies({
      repository: noCache,
      quotes,
      loadUniverse: vi.fn(async () => ({ rows: [ITEMS[0]] })),
    }))).rejects.toThrow('ETF 盘中预览全部不可用');
  });

  it('空官方池拒绝生成空预览', async () => {
    await expect(runManualIntradayPreview(new AbortController().signal, dependencies({
      loadUniverse: vi.fn(async () => ({ rows: [] })),
    }))).rejects.toThrow('沪深交易所官方 ETF 池为空');
  });

  it('AbortSignal 取消保持取消语义（预取消与请求中取消）', async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const loadUniverse = vi.fn(async () => ({ rows: ITEMS }));
    await expect(runManualIntradayPreview(preAborted.signal, dependencies({ loadUniverse })))
      .rejects.toThrow(PREVIEW_CANCELLED_MESSAGE);
    expect(loadUniverse).not.toHaveBeenCalled();

    const controller = new AbortController();
    const pending = runManualIntradayPreview(controller.signal, dependencies({
      loadQuotes: vi.fn((_items, signal) => new Promise<ReadonlyMap<string, EastmoneyEtfScanQuote>>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('transport aborted')), { once: true });
      })),
    }));
    controller.abort();
    await expect(pending).rejects.toThrow(PREVIEW_CANCELLED_MESSAGE);
  });

  it('缓存读取期间取消仍保持取消语义', async () => {
    const controller = new AbortController();
    let resolveAll!: () => void;
    const repository: HistoryCacheRepository = {
      load: vi.fn(async () => ({ valid: false as const, reason: 'cache_missing' })),
      save: vi.fn(async () => undefined),
      loadMany: vi.fn(() => new Promise<undefined>((resolve) => { resolveAll = () => resolve(undefined); })),
    };
    const pending = runManualIntradayPreview(controller.signal, dependencies({
      repository,
      quotes: new Map([['SH:510300', quote({ code: '510300', price: 4.2 })]]),
    }));
    await vi.waitFor(() => expect(resolveAll).toBeTypeOf('function'));
    controller.abort();
    resolveAll();
    await expect(pending).rejects.toThrow(PREVIEW_CANCELLED_MESSAGE);
  });

  it('默认报价回退：东方财富 f43 有效价优先，缺失/无效价走腾讯并拒绝无可信时间的行', async () => {
    const timestamp = Math.floor(Date.UTC(2026, 11, 30, 2, 0, 0) / 1000);
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('ulist.np/get')) {
        return new Response(JSON.stringify({
          data: { diff: [
            { f12: '510300', f13: '1', f14: '沪深300ETF', f124: timestamp, f43: 4.123 },
            { f12: '159915', f13: '0', f14: '创业板ETF', f124: timestamp, f43: 'bad' },
          ] },
        }), { status: 200 });
      }
      if (url.includes('qt.gtimg.cn')) {
        const match = url.match(/q=([^&]+)/);
        const symbols = decodeURIComponent(match?.[1] ?? '').split(',').filter(Boolean);
        const lines = symbols.map((symbol) => {
          const code = symbol.slice(2);
          const fields = Array.from({ length: 33 }, () => '');
          fields[2] = code;
          fields[3] = '3.210';
          fields[4] = '3.100';
          // 510500 缺可信时间，必须被拒绝（不得用当前时间或百度兜底伪造）。
          fields[30] = symbol === 'sh510500' ? '' : '20261230103000';
          return `v_${symbol}="${fields.join('~')}";`;
        }).join('\n');
        return new Response(lines, { status: 200 });
      }
      throw new Error(`unexpected url: ${url}`);
    }));

    const targets = [ITEMS[0], ITEMS[1], ITEMS[2]];
    const quotes = await loadPreviewQuotes(targets, new AbortController().signal);
    expect(quotes.get('SH:510300')?.price).toBe(4.123);
    expect(quotes.get('SH:510300')?.source).toBeUndefined();
    expect(quotes.get('SZ:159915')).toMatchObject({
      code: '159915',
      price: 3.21,
      tradingDate: '2026-12-30',
      source: '腾讯行情',
    });
    expect(quotes.get('SZ:159915')?.quoteTime).toContain('2026-12-30');
    expect(quotes.has('SH:510500')).toBe(false);
    expect(quotes.size).toBe(2);

    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain('ulist.np/get');
    expect(urls[0]).toContain('f43');
    expect(urls[1]).toContain('qt.gtimg.cn');
    const tencentSymbols = (urls[1].match(/q=([^&]+)/)?.[1] ?? '').split(',');
    expect(tencentSymbols).not.toContain('sh510300');
    expect(tencentSymbols).toEqual(expect.arrayContaining(['sz159915', 'sh510500']));
    expect(urls.some((url) => url.includes('baidu'))).toBe(false);
  });

  it('东方财富批量失败时不影响腾讯回退覆盖可核验标的', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('ulist.np/get')) throw new Error('transport failure');
      if (url.includes('qt.gtimg.cn')) {
        const symbols = decodeURIComponent(url.match(/q=([^&]+)/)?.[1] ?? '').split(',').filter(Boolean);
        const lines = symbols.map((symbol) => {
          const code = symbol.slice(2);
          const fields = Array.from({ length: 33 }, () => '');
          fields[2] = code;
          fields[3] = '4.500';
          fields[4] = '4.400';
          fields[30] = '20261230110000';
          return `v_${symbol}="${fields.join('~')}";`;
        }).join('\n');
        return new Response(lines, { status: 200 });
      }
      throw new Error(`unexpected url: ${url}`);
    }));

    const quotes = await loadPreviewQuotes([ITEMS[0], ITEMS[1]], new AbortController().signal);
    expect(quotes.get('SH:510300')).toMatchObject({ price: 4.5, source: '腾讯行情', tradingDate: '2026-12-30' });
    expect(quotes.get('SZ:159915')).toMatchObject({ price: 4.5, source: '腾讯行情', tradingDate: '2026-12-30' });
    expect(urls).toHaveLength(2);
  });

  it('报价可用性判定要求可信日期、可信时间与有限正数价格', async () => {
    expect(isPreviewUsableQuote(quote({ code: '510300' }))).toBe(true);
    expect(isPreviewUsableQuote(quote({ code: '510300', price: 0 }))).toBe(false);
    expect(isPreviewUsableQuote(quote({ code: '510300', price: Number.NaN }))).toBe(false);
    expect(isPreviewUsableQuote(quote({ code: '510300', tradingDate: '' }))).toBe(false);
    expect(isPreviewUsableQuote(quote({ code: '510300', quoteTime: '' }))).toBe(false);
    expect(isPreviewUsableQuote(quote({ code: '510300', tradingDate: '2026-02-30' }))).toBe(false);
  });

  it('UI 纯助手：预览禁用加入、退出恢复 confirmed、扫描与预览互斥', async () => {
    const confirmed = { mode: 'confirmed' as const, asOf: '2026-12-29' };
    const preview = { mode: 'preview' as const, asOf: '2026-12-30' };
    expect(resolvePreviewDisplaySnapshot(confirmed, preview)).toBe(preview);
    expect(resolvePreviewDisplaySnapshot(confirmed, null)).toBe(confirmed);
    expect(resolvePreviewDisplaySnapshot(null, null)).toBeNull();

    expect(previewWriteBlocked(true, false)).toBe(true);
    expect(previewWriteBlocked(false, true)).toBe(true);
    expect(previewWriteBlocked(false, false)).toBe(false);

    expect(canStartConfirmedRefresh({ scanning: false, previewing: false, hasPreview: true })).toBe(false);
    expect(canStartConfirmedRefresh({ scanning: false, previewing: false, hasPreview: false })).toBe(true);
    expect(canStartConfirmedRefresh({ scanning: false, previewing: true, hasPreview: false })).toBe(false);
    expect(canStartManualPreview({ previewing: false, scanning: true })).toBe(false);
    expect(canStartManualPreview({ previewing: false, scanning: false })).toBe(true);
  });
});
