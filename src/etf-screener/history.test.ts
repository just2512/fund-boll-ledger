import { describe, it, expect } from 'vitest';
import { isIsoDate } from '../iso-date';
import {
  nextPageEndFromBars,
  mergeKlinePages,
  detectOverlapChanges,
  makeHistoryCacheKey,
  requiredPageCount,
  createHistoryCacheRecord,
  validateHistoryCacheRecord,
  hasCompleteOhlcv,
  hasCompleteOhlcvHistory,
  type HistoryCacheIdentity,
  type DailyBar,
} from './history';

function bars(pairs: Array<[string, number]>): DailyBar[] {
  return pairs.map(([date, close]) => ({ date, close }));
}

describe('分页 end 计算（§5.2 / §5.3）', () => {
  it('下一页 end = 本页最早交易日的前一天', () => {
    // 本页 20 根，最早 2022-09-20
    const page = bars([['2022-10-24', 3.9], ['2022-09-20', 3.1]]);
    expect(nextPageEndFromBars(page)).toBe('20220919');
  });

  it('空页返回 null', () => {
    expect(nextPageEndFromBars([])).toBeNull();
  });

  it('拒绝格式正确但日历上不存在的日期', () => {
    expect(() => nextPageEndFromBars(bars([['2026-02-30', 1.0]]))).toThrow('无效日期：2026-02-30');
    expect(() => nextPageEndFromBars(bars([['2026-13-01', 1.0]]))).toThrow('无效日期：2026-13-01');
    expect(() => nextPageEndFromBars(bars([['2026-02-27', 1.0], ['2026-02-30', 1.1]]))).toThrow('无效日期：2026-02-30');
  });


  it('跨月 / 跨年边界正确', () => {
    expect(nextPageEndFromBars(bars([['2022-01-04', 1.0]]))).toBe('20220103');
    expect(nextPageEndFromBars(bars([['2022-01-01', 1.0]]))).toBe('20211231');
  });
});

describe('多页合并（§5.3）', () => {
  it('相邻页重叠的同一根 close 一致 → 去重并升序', () => {
    const page1 = bars([['2022-10-24', 3.9], ['2022-10-21', 3.8]]);
    const page2 = bars([['2022-10-21', 3.8], ['2022-10-20', 3.7]]); // 重叠 10-21
    const merged = mergeKlinePages([page1, page2]);
    expect(merged).toEqual(bars([
      ['2022-10-20', 3.7], ['2022-10-21', 3.8], ['2022-10-24', 3.9],
    ]));
  });

  it('重叠处收盘价冲突 → 抛错（禁止逐根拼接不同来源/口径）', () => {
    const page1 = bars([['2022-10-21', 3.8]]);
    const page2 = bars([['2022-10-21', 3.9]]);
    expect(() => mergeKlinePages([page1, page2])).toThrow(/冲突/);
  });

  it('非正收盘价 → 抛错', () => {
    expect(() => mergeKlinePages([bars([['2022-10-21', 0]])])).toThrow(/无效收盘价/);
  });
});

describe('重叠校验（§5.4）', () => {
  it('同源无变化 → 空数组', () => {
    const existing = bars([['2022-10-21', 3.8], ['2022-10-20', 3.7]]);
    const incoming = bars([['2022-10-21', 3.8], ['2022-10-19', 3.6]]);
    expect(detectOverlapChanges(existing, incoming)).toEqual([]);
  });

  it('共有日期收盘价变化 → 记录样本', () => {
    const existing = bars([['2022-10-21', 3.8]]);
    const incoming = bars([['2022-10-21', 3.9]]);
    expect(detectOverlapChanges(existing, incoming)).toEqual([
      { date: '2022-10-21', oldClose: 3.8, newClose: 3.9 },
    ]);
  });
});

describe('缓存键（§5.4）', () => {
  it('包含全部关键维度且稳定', () => {
    const key = makeHistoryCacheKey({
      assetType: 'etf', code: '510300', exchange: 'SH', historySource: '东方财富', adjustment: 'none',
      timeframe: '1d', schemaVersion: 1, parserVersion: 'kline-v1', lastBarDate: '2026-12-04',
    });
    expect(key).toBe('etf|510300|SH|东方财富|none|1d|v1|kline-v1|2026-12-04');
  });

  it('rejects delimiter injection that could make distinct cache dimensions collide', () => {
    const base = {
      assetType: 'etf' as const, code: '510300', exchange: 'SH' as const,
      historySource: '东方财富', adjustment: 'none' as const, timeframe: '1d' as const,
      schemaVersion: 1, parserVersion: 'kline-v1', lastBarDate: '2026-12-04',
    };
    expect(() => makeHistoryCacheKey({ ...base, historySource: 'source|qfq' })).toThrow('不能包含分隔符');
    expect(() => makeHistoryCacheKey({ ...base, parserVersion: 'parser|v2' })).toThrow('不能包含分隔符');
  });

  it('rejects malformed code, schema version and impossible bar date', () => {
    const base = {
      assetType: 'etf' as const, code: '510300', exchange: 'SH' as const,
      historySource: '东方财富', adjustment: 'none' as const, timeframe: '1d' as const,
      schemaVersion: 1, parserVersion: 'kline-v1', lastBarDate: '2026-12-04',
    };
    expect(() => makeHistoryCacheKey({ ...base, code: '51030' })).toThrow('六位证券代码');
    expect(() => makeHistoryCacheKey({ ...base, schemaVersion: 0 })).toThrow('正整数');
    expect(() => makeHistoryCacheKey({ ...base, lastBarDate: '2026-02-30' })).toThrow('有效 YYYY-MM-DD');
  });

  it('rejects runtime enum values outside the cache identity contract', () => {
    const base = { assetType: 'etf' as const, code: '510300', exchange: 'SH' as const, historySource: '东方财富', adjustment: 'none' as const, timeframe: '1d' as const, schemaVersion: 1, parserVersion: 'kline-v1', lastBarDate: '2026-12-04' };
    expect(() => makeHistoryCacheKey({ ...base, assetType: 'fund' as never })).toThrow('assetType');
    expect(() => makeHistoryCacheKey({ ...base, exchange: 'BJ' as never })).toThrow('exchange');
    expect(() => makeHistoryCacheKey({ ...base, adjustment: 'forward' as never })).toThrow('adjustment');
    expect(() => makeHistoryCacheKey({ ...base, timeframe: '1mo3' as never })).toThrow('timeframe');
  });
  it('assetType / timeframe / adjustment 任一不同都不得命中共键（v1.2 §C）', () => {
    const base = { code: '600000', exchange: 'SH' as const, historySource: '东方财富', schemaVersion: 1, parserVersion: 'kline-v1', lastBarDate: '2026-12-04' };
    const a = makeHistoryCacheKey({ ...base, assetType: 'stock', timeframe: '1d', adjustment: 'none' });
    const b = makeHistoryCacheKey({ ...base, assetType: 'etf', timeframe: '1d', adjustment: 'none' });
    const c = makeHistoryCacheKey({ ...base, assetType: 'stock', timeframe: '1w', adjustment: 'none' });
    const d = makeHistoryCacheKey({ ...base, assetType: 'stock', timeframe: '1d', adjustment: 'qfq' });
    expect(new Set([a, b, c, d]).size).toBe(4);
  });
});

describe('分页页数规划（§5.3）', () => {
  it('月线 100 根需约 1200 根日线，最多 1000/页 → 2 页', () => {
    expect(requiredPageCount(1200, 1000)).toBe(2);
  });

  it('数量恰好整除单页 -> 页数正确', () => {
    expect(requiredPageCount(2000, 1000)).toBe(2);
    expect(requiredPageCount(2001, 1000)).toBe(3);
  });

  it('非法参数抛错', () => {
    expect(() => requiredPageCount(0, 0)).toThrow();
  });
});

const cacheIdentity = (overrides: Partial<HistoryCacheIdentity> = {}): HistoryCacheIdentity => ({
  assetType: 'etf', code: '510300', exchange: 'SH', provider: 'eastmoney',
  adjustment: 'none', timeframe: '1d', schemaVersion: 1, parserVersion: 'kline-v1', ...overrides,
});
const cacheBars = [{ date: '2026-12-03', close: 4.21 }, { date: '2026-12-04', close: 4.23 }];
const makeRecord = (overrides: Partial<HistoryCacheIdentity> = {}) => createHistoryCacheRecord({
  identity: cacheIdentity(overrides), fetchedAt: '2026-12-07T00:00:00.000Z', bars: cacheBars,
});
describe('P2 history cache manifest', () => {
  it('stores all identity dimensions and last-bar date in its cache key', () => {
    expect(makeRecord()).toMatchObject({
      cacheKey: 'etf|510300|SH|eastmoney|none|1d|v1|kline-v1|2026-12-04',
      barCount: 2, firstBarDate: '2026-12-03', lastBarDate: '2026-12-04',
    });
  });
  it.each([
    ['assetType', { assetType: 'stock' as const }], ['exchange', { exchange: 'SZ' as const }],
    ['code', { code: '159915' }], ['provider', { provider: 'other' }],
    ['adjustment', { adjustment: 'qfq' as const }], ['timeframe', { timeframe: '1w' as const }],
    ['schemaVersion', { schemaVersion: 2 }], ['parserVersion', { parserVersion: 'v2' }],
  ])('rejects cache reuse when %s differs', (field, mismatch) => {
    expect(validateHistoryCacheRecord(makeRecord(), cacheIdentity(mismatch as Partial<HistoryCacheIdentity>)))
      .toMatchObject({ valid: false, reason: `identity_mismatch:${field}` });
  });
  it('rejects missing legacy metadata, invalid bounds, count, key and malformed bars', () => {
    expect(validateHistoryCacheRecord({ code: '510300', bars: cacheBars }, cacheIdentity()))
      .toMatchObject({ valid: false, reason: 'identity_mismatch:assetType' });
    expect(validateHistoryCacheRecord({ ...makeRecord(), barCount: 9 }, cacheIdentity()))
      .toMatchObject({ valid: false, reason: 'bar_count_mismatch' });
    expect(validateHistoryCacheRecord({ ...makeRecord(), lastBarDate: '2026-12-05' }, cacheIdentity()))
      .toMatchObject({ valid: false, reason: 'date_bounds_mismatch' });
    expect(validateHistoryCacheRecord({ ...makeRecord(), cacheKey: 'bad' }, cacheIdentity()))
      .toMatchObject({ valid: false, reason: 'cache_key_mismatch' });
    expect(validateHistoryCacheRecord({ ...makeRecord(), barCount: 1, firstBarDate: '2026-13-40', lastBarDate: '2026-13-40', bars: [{ date: '2026-13-40', close: 1 }] }, cacheIdentity()))
      .toMatchObject({ valid: false, reason: 'bar_invalid:0' });
  });
  it('keeps validated bars shared with the input record to avoid duplicating preload memory', () => {
    const saved = makeRecord();
    const validation = validateHistoryCacheRecord(saved, cacheIdentity());
    expect(validation).toMatchObject({ valid: true });
    if (validation.valid) expect(validation.record.bars).toBe(saved.bars);
  });
  it('validates cached bar dates with the same calendar rules as isIsoDate', () => {
    const dates = [
      '2024-02-29', '2023-02-29', '2026-02-29', '2026-04-30', '2026-04-31',
      '2026-12-31', '2000-02-29', '1900-02-29', '0000-02-29', '9999-12-31',
      '2026-00-10', '2026-13-01', '2026-01-00', '2026-1-01', '2026-01-1',
      '2026/01/01', 'abcd-ef-gh',
    ];
    for (const date of dates) {
      const candidate = {
        ...makeRecord(),
        barCount: 1,
        firstBarDate: date,
        lastBarDate: date,
        cacheKey: ['etf', '510300', 'SH', 'eastmoney', 'none', '1d', 'v1', 'kline-v1', date].join('|'),
        bars: [{ date, close: 4.2 }],
      };
      const validation = validateHistoryCacheRecord(candidate, cacheIdentity());
      expect(validation.valid, date).toBe(isIsoDate(date));
      if (!validation.valid) expect(validation.reason, date).toBe('bar_invalid:0');
    }
  });
  it('validates complete OHLCV boundaries without accepting partial or inconsistent fields', () => {
    const base = { date: '2026-12-03', close: 4.2, open: 4.1, high: 4.3, low: 4.0, volume: 0, amount: 0 };
    const candidate = (bar: Record<string, unknown>) => ({
      ...makeRecord(),
      barCount: 1,
      firstBarDate: '2026-12-03',
      lastBarDate: '2026-12-03',
      cacheKey: ['etf', '510300', 'SH', 'eastmoney', 'none', '1d', 'v1', 'kline-v1', '2026-12-03'].join('|'),
      bars: [bar],
    });
    const cases: Array<[Record<string, unknown>, boolean]> = [
      [base, true],
      [{ ...base, high: 4.2 }, true],
      [{ ...base, low: 4.1 }, true],
      [{ ...base, high: 4.19 }, false],
      [{ ...base, low: 4.25 }, false],
      [{ date: '2026-12-03', close: 4.2 }, true],
      [{ ...base, open: undefined }, false],
      [{ ...base, open: 0 }, false],
      [{ ...base, volume: -1 }, false],
      [{ ...base, amount: -1 }, false],
      [{ ...base, volume: Number.NaN }, false],
    ];
    for (const [bar, expected] of cases) {
      const validation = validateHistoryCacheRecord(candidate(bar), cacheIdentity());
      expect(validation.valid, JSON.stringify(bar)).toBe(expected);
      if (!validation.valid) expect(validation.reason).toBe('bar_invalid:0');
    }
  });
  it('refuses empty, unordered, non-positive and invalid timestamp records', () => {
    expect(() => createHistoryCacheRecord({ identity: cacheIdentity(), fetchedAt: '2026-12-07T00:00:00.000Z', bars: [] })).toThrow(/空历史序列/);
    expect(() => createHistoryCacheRecord({ identity: cacheIdentity(), fetchedAt: 'bad', bars: cacheBars })).toThrow(/ISO 8601/);
    expect(() => createHistoryCacheRecord({ identity: cacheIdentity(), fetchedAt: '2026-12-07T00:00:00.000Z', bars: [{ date: '2026-12-03', close: 0 }] })).toThrow(/收盘价无效/);
    expect(() => createHistoryCacheRecord({ identity: cacheIdentity(), fetchedAt: '2026-12-07T00:00:00.000Z', bars: [...cacheBars].reverse() })).toThrow(/严格升序/);
  });
});


describe('history cache page-resume metadata', () => {
  const identity: HistoryCacheIdentity = {
    assetType: 'etf', code: '510300', exchange: 'SH', provider: 'eastmoney',
    adjustment: 'none', timeframe: '1d', schemaVersion: 1, parserVersion: 'eastmoney-kline-v1',
  };
  const cachedBars = [
    { date: '2026-12-03', close: 4.21 },
    { date: '2026-12-04', close: 4.23 },
  ];

  it('persists an incomplete cache with a valid older-page cursor', () => {
    const partial = createHistoryCacheRecord({
      identity, fetchedAt: '2026-12-07T00:00:00.000Z', bars: cachedBars,
      historyComplete: false, nextPageEnd: '20261202',
    });
    expect(partial).toMatchObject({ historyComplete: false, nextPageEnd: '20261202' });
    expect(validateHistoryCacheRecord(partial, identity)).toMatchObject({
      valid: true, record: { historyComplete: false, nextPageEnd: '20261202' },
    });
    expect(() => createHistoryCacheRecord({
      identity, fetchedAt: '2026-12-07T00:00:00.000Z', bars: cachedBars,
      historyComplete: false, nextPageEnd: '20261204',
    })).toThrow('有效分页游标');
  });

  it('continues to read legacy completed cache records without page metadata', () => {
    const legacy = createHistoryCacheRecord({
      identity, fetchedAt: '2026-12-07T00:00:00.000Z', bars: cachedBars,
    }) as unknown as Record<string, unknown>;
    delete legacy.historyComplete;
    expect(validateHistoryCacheRecord(legacy, identity))
      .toMatchObject({ valid: true, record: { historyComplete: true } });
  });
});


describe('OHLCV retention and conflict detection', () => {
  const ohlcvBar = (date: string, close: number, overrides: Partial<DailyBar> = {}): DailyBar => ({
    date, close, open: close - 0.05, high: close + 0.1, low: close - 0.1, volume: 1000, amount: 4_550_000, ...overrides,
  });

  it('preserves OHLCV fields through page merging', () => {
    const merged = mergeKlinePages([
      [ohlcvBar('2026-12-03', 4.55)],
      [ohlcvBar('2026-12-03', 4.55), ohlcvBar('2026-12-04', 4.58)],
    ]);
    expect(merged).toEqual([
      ohlcvBar('2026-12-03', 4.55),
      ohlcvBar('2026-12-04', 4.58),
    ]);
    expect(hasCompleteOhlcvHistory(merged)).toBe(true);
  });

  it('rejects same-date OHLCV conflicts even when close is unchanged', () => {
    expect(() => mergeKlinePages([
      [ohlcvBar('2026-12-03', 4.55)],
      [ohlcvBar('2026-12-03', 4.55, { high: 4.7 })],
    ])).toThrow(/OHLCV 冲突/);
    expect(() => mergeKlinePages([
      [ohlcvBar('2026-12-03', 4.55)],
      [{ date: '2026-12-03', close: 4.55 }],
    ])).toThrow(/OHLCV 冲突/);
  });

  it('detects OHLCV-only overlap changes while keeping close-only conflict shape', () => {
    const existing = [ohlcvBar('2026-12-03', 4.55)];
    const incoming = [ohlcvBar('2026-12-03', 4.55, { volume: 1200 })];
    expect(detectOverlapChanges(existing, incoming)).toEqual([
      { date: '2026-12-03', oldClose: 4.55, newClose: 4.55, changedFields: ['volume'] },
    ]);
    expect(detectOverlapChanges([{ date: '2026-12-03', close: 4.55 }], [{ date: '2026-12-03', close: 4.56 }])).toEqual([
      { date: '2026-12-03', oldClose: 4.55, newClose: 4.56 },
    ]);
  });

  it('persists OHLCV in cache records while old close-only caches remain valid but not OHLCV-complete', () => {
    const ohlcvRecord = createHistoryCacheRecord({
      identity: cacheIdentity(), fetchedAt: '2026-12-07T00:00:00.000Z',
      bars: [ohlcvBar('2026-12-03', 4.55), ohlcvBar('2026-12-04', 4.58)],
    });
    expect(ohlcvRecord.bars).toEqual([ohlcvBar('2026-12-03', 4.55), ohlcvBar('2026-12-04', 4.58)]);
    expect(validateHistoryCacheRecord(ohlcvRecord, cacheIdentity())).toEqual({ valid: true, record: ohlcvRecord });
    expect(hasCompleteOhlcv(ohlcvRecord.bars[0])).toBe(true);

    const legacy = createHistoryCacheRecord({
      identity: cacheIdentity(), fetchedAt: '2026-12-07T00:00:00.000Z', bars: cacheBars,
    });
    expect(validateHistoryCacheRecord(legacy, cacheIdentity())).toEqual({ valid: true, record: legacy });
    expect(hasCompleteOhlcvHistory(legacy.bars)).toBe(false);
  });

  it('rejects partial or invalid OHLCV cache bars', () => {
    expect(() => createHistoryCacheRecord({
      identity: cacheIdentity(), fetchedAt: '2026-12-07T00:00:00.000Z',
      bars: [{ date: '2026-12-03', close: 4.55, open: 4.5 }],
    })).toThrow(/OHLCV 无效/);
    expect(() => createHistoryCacheRecord({
      identity: cacheIdentity(), fetchedAt: '2026-12-07T00:00:00.000Z',
      bars: [ohlcvBar('2026-12-03', 4.55, { high: 4.4 })],
    })).toThrow(/OHLCV 无效/);
    const record = createHistoryCacheRecord({
      identity: cacheIdentity(), fetchedAt: '2026-12-07T00:00:00.000Z',
      bars: [ohlcvBar('2026-12-03', 4.55)],
    });
    const corrupted = { ...record, bars: [{ date: '2026-12-03', close: 4.55, open: 4.5 }] };
    expect(validateHistoryCacheRecord(corrupted, cacheIdentity())).toMatchObject({ valid: false, reason: 'bar_invalid:0' });
  });
});

describe('cache record validation fast-path parity', () => {
  const identity = cacheIdentity();
  const threeBars = [
    { date: '2026-12-03', close: 4.21 },
    { date: '2026-12-04', close: 4.23 },
    { date: '2026-12-07', close: 4.25 },
  ];
  const recordFromBars = (bars: DailyBar[]) => createHistoryCacheRecord({
    identity, fetchedAt: '2026-12-07T00:00:00.000Z', bars,
  });
  const singleBarCandidate = (bar: Record<string, unknown>) => ({
    ...makeRecord(),
    barCount: 1,
    firstBarDate: '2026-12-03',
    lastBarDate: '2026-12-03',
    cacheKey: 'etf|510300|SH|eastmoney|none|1d|v1|kline-v1|2026-12-03',
    bars: [bar],
  });

  it('reports the exact corrupt bar index and keeps bar_invalid ahead of ordering errors', () => {
    const record = recordFromBars(threeBars);
    const lastCorrupt = { ...record, bars: [threeBars[0], threeBars[1], { date: '2026-12-07', close: 0 }] };
    expect(validateHistoryCacheRecord(lastCorrupt, identity)).toEqual({ valid: false, reason: 'bar_invalid:2' });

    const malformedAndOutOfOrder = {
      ...record,
      bars: [threeBars[0], { date: '2026-12-03', close: -1 }, threeBars[2]],
    };
    expect(validateHistoryCacheRecord(malformedAndOutOfOrder, identity))
      .toEqual({ valid: false, reason: 'bar_invalid:1' });

    const reordered = { ...record, bars: [threeBars[0], threeBars[2], threeBars[1]] };
    expect(validateHistoryCacheRecord(reordered, identity))
      .toEqual({ valid: false, reason: 'bars_not_strictly_ascending' });
  });

  it.each([
    ['null', null],
    ['array', []],
    ['string', '2026-12-04'],
    ['number', 42],
    ['undefined', undefined],
  ])('rejects a non-object bar entry (%s) at its exact index', (_label, badBar) => {
    const record = recordFromBars(threeBars);
    const corrupted = { ...record, bars: [record.bars[0], badBar, record.bars[2]] };
    expect(validateHistoryCacheRecord(corrupted, identity))
      .toEqual({ valid: false, reason: 'bar_invalid:1' });
  });

  it('accepts close-only and complete OHLCV bars but rejects every partial or invalid field set', () => {
    const base = { date: '2026-12-03', close: 4.2, open: 4.1, high: 4.3, low: 4.0, volume: 0, amount: 0 };
    const fields = ['open', 'high', 'low', 'volume', 'amount'] as const;
    for (let mask = 0; mask < 32; mask += 1) {
      const bar: Record<string, unknown> = { date: base.date, close: base.close };
      fields.forEach((field, fieldIndex) => {
        if (mask & (1 << fieldIndex)) bar[field] = base[field];
      });
      const validation = validateHistoryCacheRecord(singleBarCandidate(bar), identity);
      expect(validation.valid, `mask ${mask}`).toBe(mask === 0 || mask === 31);
      if (!validation.valid) expect(validation.reason, `mask ${mask}`).toBe('bar_invalid:0');
    }

    const accepted = [
      { ...base, high: base.close },
      { ...base, low: base.open },
      { date: base.date, close: 4.2, open: 4.2, high: 4.2, low: 4.0, volume: 0, amount: 0 },
      { date: base.date, close: 4.2, open: 4.2, high: 4.2, low: 4.2, volume: 0, amount: 0 },
      { ...base, volume: -0, amount: -0 },
    ];
    for (const bar of accepted) {
      expect(validateHistoryCacheRecord(singleBarCandidate(bar), identity).valid, JSON.stringify(bar)).toBe(true);
    }

    const rejected = [
      { ...base, high: 4.19 },
      { ...base, low: 4.21 },
      { ...base, high: 3.9, low: 4.1 },
      { ...base, open: 0 },
      { ...base, high: 0 },
      { ...base, low: 0 },
      { ...base, open: -0.1 },
      { ...base, volume: -1 },
      { ...base, amount: -1 },
      { ...base, volume: Number.NaN },
      { ...base, amount: Number.POSITIVE_INFINITY },
      { ...base, low: Number.NEGATIVE_INFINITY },
      { ...base, open: '4.1' },
      { ...base, high: null },
      { ...base, volume: undefined },
      { ...base, amount: '0' },
      { ...base, high: Number.NaN },
    ];
    for (const bar of rejected) {
      expect(validateHistoryCacheRecord(singleBarCandidate(bar), identity), JSON.stringify(bar))
        .toEqual({ valid: false, reason: 'bar_invalid:0' });
    }
  });

  it('compares dates as calendar ordinals across month, year and leap boundaries', () => {
    const candidate = (dates: string[]) => {
      const bars = dates.map((date) => ({ date, close: 1 }));
      const first = dates[0]!;
      const last = dates[dates.length - 1]!;
      return {
        ...makeRecord(),
        bars,
        barCount: bars.length,
        firstBarDate: first,
        lastBarDate: last,
        cacheKey: ['etf', '510300', 'SH', 'eastmoney', 'none', '1d', 'v1', 'kline-v1', last].join('|'),
      };
    };
    for (const dates of [
      ['2025-12-31', '2026-01-01'],
      ['2024-02-28', '2024-02-29', '2024-03-01'],
      ['0000-02-29', '0000-03-01'],
      ['9999-12-30', '9999-12-31'],
    ]) {
      expect(validateHistoryCacheRecord(candidate(dates), identity), dates.join(','))
        .toMatchObject({ valid: true });
    }
    for (const dates of [
      ['2026-01-01', '2025-12-31'],
      ['2024-03-01', '2024-02-29'],
      ['2026-12-03', '2026-12-03'],
      ['2026-12-03', '2026-12-04', '2026-12-03'],
    ]) {
      expect(validateHistoryCacheRecord(candidate(dates), identity), dates.join(','))
        .toEqual({ valid: false, reason: 'bars_not_strictly_ascending' });
    }
  });

  it('keeps the original error priority between header, bar and suffix checks', () => {
    const base = makeRecord();
    const corruptBars = {
      ...base,
      bars: [{ date: '2026-12-03', close: 1 }, { date: '2026-12-04', close: 0 }],
    };
    expect(validateHistoryCacheRecord(corruptBars, cacheIdentity({ code: '510301' })))
      .toEqual({ valid: false, reason: 'identity_mismatch:code' });
    expect(validateHistoryCacheRecord({ ...corruptBars, fetchedAt: 'bad' }, identity))
      .toEqual({ valid: false, reason: 'fetched_at_invalid' });
    expect(validateHistoryCacheRecord({ ...corruptBars, barCount: 9 }, identity))
      .toEqual({ valid: false, reason: 'bar_count_mismatch' });
    expect(validateHistoryCacheRecord({
      ...corruptBars, firstBarDate: 'bad', cacheKey: 'bad', historyComplete: false,
    }, identity)).toEqual({ valid: false, reason: 'bar_invalid:1' });

    expect(validateHistoryCacheRecord({ ...base, firstBarDate: '2026-12-01', historyComplete: 'yes' }, identity))
      .toEqual({ valid: false, reason: 'date_bounds_mismatch' });
    expect(validateHistoryCacheRecord({ ...base, historyComplete: 'yes', cacheKey: 'bad' }, identity))
      .toEqual({ valid: false, reason: 'history_complete_invalid' });
    expect(validateHistoryCacheRecord({ ...base, historyComplete: false, cacheKey: 'bad' }, identity))
      .toEqual({ valid: false, reason: 'page_cursor_invalid' });
    expect(validateHistoryCacheRecord({
      ...base, lastSuccessfulProbeAt: '2026-12-07T00:00:00.000Z', cacheKey: 'bad',
    }, identity)).toEqual({ valid: false, reason: 'probe_fields_incomplete' });
    expect(validateHistoryCacheRecord({
      ...base, lastSuccessfulProbeAt: 'bad', lastSuccessfulProbeTradingDate: '2026-12-04', cacheKey: 'bad',
    }, identity)).toEqual({ valid: false, reason: 'probe_at_invalid' });
    expect(validateHistoryCacheRecord({
      ...base,
      lastSuccessfulProbeAt: '2026-12-07T00:00:00.000Z',
      lastSuccessfulProbeTradingDate: '2026-12-03',
      cacheKey: 'bad',
    }, identity)).toEqual({ valid: false, reason: 'probe_date_invalid' });
    expect(validateHistoryCacheRecord({
      ...base,
      lastSuccessfulProbeAt: '2026-12-07T00:00:00.000Z',
      lastSuccessfulProbeTradingDate: '2026-12-04',
      cacheKey: 'bad',
    }, identity)).toEqual({ valid: false, reason: 'cache_key_mismatch' });
  });
});
