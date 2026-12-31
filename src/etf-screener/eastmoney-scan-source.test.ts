import { describe, expect, it, vi } from 'vitest';
import { eastmoneyEtfScanQuoteKey, fetchEastmoneyEtfDailyHistory, fetchEastmoneyEtfScanInput, fetchEastmoneyEtfScanQuote, fetchEastmoneyEtfScanQuotes, parseEastmoneyScanDailyPage, parseEastmoneyScanQuote, parseEastmoneyScanQuoteBatch } from './eastmoney-scan-source';

describe('Eastmoney ETF scan response parsing', () => {
  it('exposes quote and incremental daily-history requests separately', async () => {
    const requests: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      const href = String(url);
      requests.push(href);
      if (href.includes('/stock/get?')) {
        return new Response(JSON.stringify({ data: { f57: '510300', f58: '沪深300ETF', f86: '1796468400' } }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: { code: '510300', klines: ['2026-12-04,4.20,4.20', '2026-12-07,4.30,4.30'] } }), { status: 200 });
    }));
    const quote = await fetchEastmoneyEtfScanQuote('510300', 'SH');
    const daily = await fetchEastmoneyEtfDailyHistory('510300', 'SH', undefined, '2026-12-04');
    expect(quote.code).toBe('510300');
    expect(daily.map((bar) => bar.date)).toEqual(['2026-12-04', '2026-12-07']);
    expect(requests).toHaveLength(2);
    expect(new URL(requests[1]).searchParams.get('beg')).toBe('20261204');
    expect(new URL(requests[1]).searchParams.get('fqt')).toBe('0');
    vi.unstubAllGlobals();
  });
  it('requires quote code and a trusted source timestamp', () => {
    const parsed = parseEastmoneyScanQuote({
      data: { f57: '510300', f58: '沪深300ETF', f86: '1796622000' },
    }, '510300');
    expect(parsed.code).toBe('510300');
    expect(parsed.name).toBe('沪深300ETF');
    expect(parsed.tradingDate).toMatch(/^2026-\d{2}-\d{2}$/);
    expect(parsed.quoteTime).toContain('北京时间');
  });

  it('rejects quote data for another security', () => {
    expect(() => parseEastmoneyScanQuote({
      data: { f57: '510500', f86: '1796622000' },
    }, '510300')).toThrow('代码不匹配');
  });

  it('parses close plus source OHLCV fields from daily K lines without unit conversion', () => {
    const bars = parseEastmoneyScanDailyPage({
      data: {
        code: '510300',
        klines: [
          '2026-12-03,4.50,4.55,4.60,4.48,1000,4550000,0,0,0,0',
          '2026-12-04,4.55,4.58,4.61,4.53,1200,5496000,0,0,0,0',
        ],
      },
    }, '510300');
    expect(bars).toEqual([
      { date: '2026-12-03', close: 4.55, open: 4.5, high: 4.6, low: 4.48, volume: 1000, amount: 4550000 },
      { date: '2026-12-04', close: 4.58, open: 4.55, high: 4.61, low: 4.53, volume: 1200, amount: 5496000 },
    ]);
  });

  it('keeps close-only bars when OHLCV fields are missing or malformed', () => {
    const bars = parseEastmoneyScanDailyPage({
      data: {
        code: '510300',
        klines: [
          '2026-12-03,4.50,4.55',
          '2026-12-04,bad,4.58,4.61,4.53,1200,5496000,0,0,0,0',
          '2026-12-07,4.55,4.60,4.50,4.70,1200,5496000,0,0,0,0',
        ],
      },
    }, '510300');
    expect(bars).toEqual([
      { date: '2026-12-03', close: 4.55 },
      { date: '2026-12-04', close: 4.58 },
      { date: '2026-12-07', close: 4.60 },
    ]);
  });

  it('rejects malformed daily bars instead of silently dropping them', () => {
    expect(() => parseEastmoneyScanDailyPage({ data: { code: '510300', klines: ['bad,row'] } }, '510300')).toThrow('无效日期或收盘价');
  });

  it('rejects impossible calendar dates in daily K lines', () => {
    expect(() => parseEastmoneyScanDailyPage({
      data: { code: '510300', klines: ['2026-02-30,4.50,4.55,4.60,4.48,1000,4550000,0,0,0,0'] },
    }, '510300')).toThrow('无效日期或收盘价');
  });

  it('rejects conflicting duplicate dates across history pages instead of silently overwriting a close', async () => {
    let requests = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      requests += 1;
      const klines = requests === 1
        ? Array.from({ length: 1000 }, (_, index) => {
            const date = new Date(Date.UTC(2023, 0, 1 + index)).toISOString().slice(0, 10);
            const close = index === 0 ? '4.55' : '4.50';
            return `${date},4.50,${close},4.60,4.48,1000,4550000,0,0,0,0`;
          })
        : ['2023-01-01,4.50,4.56,4.60,4.48,1000,4550000,0,0,0,0'];
      return new Response(JSON.stringify({ data: { code: '510300', klines } }), { status: 200 });
    }));
    await expect(fetchEastmoneyEtfDailyHistory('510300', 'SH')).rejects.toThrow('日期 2023-01-01 收盘价冲突');
    expect(requests).toBe(2);
    vi.unstubAllGlobals();
  });

  it('rejects conflicting OHLCV fields on a duplicate page date while keeping identical overlap valid', async () => {
    let requests = 0;
    const klines = Array.from({ length: 1000 }, (_, index) => {
      const date = new Date(Date.UTC(2023, 0, 1 + index)).toISOString().slice(0, 10);
      return `${date},4.50,4.55,4.60,4.48,1000,4550000,0,0,0,0`;
    });
    vi.stubGlobal('fetch', vi.fn(async () => {
      requests += 1;
      if (requests === 1) return new Response(JSON.stringify({ data: { code: '510300', klines } }), { status: 200 });
      if (requests === 2) return new Response(JSON.stringify({
        data: { code: '510300', klines: ['2023-01-01,4.50,4.55,4.60,4.48,1001,4550000,0,0,0,0'] },
      }), { status: 200 });
      return new Response(JSON.stringify({ data: { code: '510300', klines: [] } }), { status: 200 });
    }));
    try {
      await expect(fetchEastmoneyEtfDailyHistory('510300', 'SH')).rejects.toThrow('OHLCV 冲突');
      expect(requests).toBe(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rejects history for another security', () => {
    expect(() => parseEastmoneyScanDailyPage({
      data: { code: '159915', klines: [] },
    }, '510300')).toThrow('代码不匹配');
  });
  it('reports user cancellation separately from request timeout', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      }),
    ));
    const controller = new AbortController();
    const pending = fetchEastmoneyEtfScanInput('510300', 'SH', '沪深300ETF', controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow('ETF 扫描已取消');
    vi.unstubAllGlobals();
  });
  it('continues after a short non-empty page and stops only at an empty page', async () => {
    const makeBars = (start: string, count: number, seed: number) => Array.from({ length: count }, (_, index) => {
      const date = new Date(`${start}T00:00:00.000Z`);
      date.setUTCDate(date.getUTCDate() + index);
      const dateText = date.toISOString().slice(0, 10);
      const close = (4.5 + (seed + index) * 0.001).toFixed(3);
      return `${dateText},4.500,${close},4.600,4.400,1000,4500000,0,0,0,0`;
    });
    const pages = [
      makeBars('2023-01-01', 1000, 0),
      makeBars('2022-06-15', 200, 1000),
      [],
    ];
    let requests = 0;
    const fetchMock = vi.fn(async () => {
      const klines = pages[requests] ?? [];
      requests += 1;
      return new Response(JSON.stringify({ data: { code: '510300', klines } }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const checkpoints: Array<{ historyComplete: boolean; nextPageEnd?: string; bars: number }> = [];
      const bars = await fetchEastmoneyEtfDailyHistory('510300', 'SH', undefined, {
        onCheckpoint: (checkpoint) => {
          checkpoints.push({
            historyComplete: checkpoint.historyComplete,
            nextPageEnd: checkpoint.nextPageEnd,
            bars: checkpoint.bars.length,
          });
        },
      });
      expect(requests).toBe(3);
      expect(checkpoints).toEqual([
        { historyComplete: false, nextPageEnd: expect.any(String), bars: 1000 },
        { historyComplete: false, nextPageEnd: expect.any(String), bars: 1200 },
        { historyComplete: true, nextPageEnd: undefined, bars: 1200 },
      ]);
      expect(bars).toHaveLength(1200);
      expect(bars[0].date).toBe('2022-06-15');
      expect(bars.at(-1)?.date).toBe('2025-09-26');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('stops at the 2,500-bar production cap and marks the terminal checkpoint complete', async () => {
    const fullHistory: string[] = [];
    const cursor = new Date('2016-12-31T00:00:00.000Z');
    while (fullHistory.length < 2500) {
      const day = cursor.getUTCDay();
      if (day !== 0 && day !== 6) {
        const date = cursor.toISOString().slice(0, 10);
        fullHistory.push(`${date},4.50,4.55,4.60,4.48,1000,4550000,0,0,0,0`);
      }
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }

    const requests: Array<{ end: string | null; lmt: number; returned: number }> = [];
    const checkpoints: Array<{ historyComplete: boolean; nextPageEnd?: string; bars: number }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      const params = new URL(String(url)).searchParams;
      const end = params.get('end');
      const lmt = Number(params.get('lmt'));
      const endDate = end === '20500101'
        ? '9999-12-31'
        : end && /^\d{8}$/.test(end)
          ? `${end.slice(0, 4)}-${end.slice(4, 6)}-${end.slice(6, 8)}`
          : '';
      const klines = fullHistory.filter((line) => line.slice(0, 10) <= endDate).slice(-lmt);
      requests.push({ end, lmt, returned: klines.length });
      return new Response(JSON.stringify({ data: { code: '510300', klines } }), { status: 200 });
    }));

    try {
      const bars = await fetchEastmoneyEtfDailyHistory('510300', 'SH', undefined, {
        onCheckpoint: (checkpoint) => {
          checkpoints.push({
            historyComplete: checkpoint.historyComplete,
            nextPageEnd: checkpoint.nextPageEnd,
            bars: checkpoint.bars.length,
          });
        },
      });

      expect(bars).toHaveLength(2500);
      expect(requests).toHaveLength(3);
      expect(requests.map((request) => request.lmt)).toEqual([1000, 1000, 500]);
      expect(requests.map((request) => request.returned)).toEqual([1000, 1000, 500]);
      expect(checkpoints).toEqual([
        { historyComplete: false, nextPageEnd: expect.any(String), bars: 1000 },
        { historyComplete: false, nextPageEnd: expect.any(String), bars: 2000 },
        { historyComplete: true, nextPageEnd: undefined, bars: 2500 },
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('applies the 12-second deadline to each page instead of the whole multi-page backfill', async () => {
    vi.useFakeTimers();
    const pages = [
      ['2026-12-03,4.10,4.15'],
      [],
    ];
    let requests = 0;
    vi.stubGlobal('fetch', vi.fn((_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const pageIndex = requests++;
        const timer = setTimeout(() => resolve(new Response(JSON.stringify({
          data: { code: '510300', klines: pages[pageIndex] ?? [] },
        }), { status: 200 })), 8000);
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        }, { once: true });
      }),
    ));

    try {
      const pending = fetchEastmoneyEtfDailyHistory('510300', 'SH');
      const assertion = expect(pending).resolves.toHaveLength(1);
      await vi.advanceTimersByTimeAsync(8000);
      // The shared provider gate spaces the next page start by 150 ms.
      await vi.advanceTimersByTimeAsync(8150);
      await assertion;
      expect(requests).toBe(2);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('times out a stalled history page while preserving the previous verified checkpoint', async () => {
    vi.useFakeTimers();
    let requests = 0;
    let secondRequestStarted!: () => void;
    const started = new Promise<void>((resolve) => { secondRequestStarted = resolve; });
    vi.stubGlobal('fetch', vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      requests += 1;
      if (requests === 1) {
        return Promise.resolve(new Response(JSON.stringify({
          data: { code: '510300', klines: ['2026-12-04,4.10,4.20'] },
        }), { status: 200 }));
      }
      secondRequestStarted();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    }));

    try {
      const checkpoints: Array<{ historyComplete: boolean; nextPageEnd?: string; bars: number }> = [];
      const pending = fetchEastmoneyEtfDailyHistory('510300', 'SH', undefined, {
        onCheckpoint: (checkpoint) => {
          checkpoints.push({
            historyComplete: checkpoint.historyComplete,
            nextPageEnd: checkpoint.nextPageEnd,
            bars: checkpoint.bars.length,
          });
        },
      });
      const assertion = expect(pending).rejects.toThrow('请求超时');
      // The second page is queued behind the shared 150 ms provider start interval.
      await vi.advanceTimersByTimeAsync(150);
      await started;
      await vi.advanceTimersByTimeAsync(12000);
      await assertion;
      expect(checkpoints).toHaveLength(1);
      expect(checkpoints[0]).toMatchObject({ historyComplete: false, bars: 1 });
      expect(checkpoints[0].nextPageEnd).toBe('20261203');
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it.each([
    { label: 'impossible calendar date', bars: [{ date: '2026-02-30', close: 4.1 }], cursor: '20260228', message: '第 1 根日线无效' },
    { label: 'non-positive close', bars: [{ date: '2026-12-02', close: 0 }], cursor: '20261201', message: '第 1 根日线无效' },
    { label: 'non-finite close', bars: [{ date: '2026-12-02', close: Number.NaN }], cursor: '20261201', message: '第 1 根日线无效' },
    { label: 'unordered dates', bars: [{ date: '2026-12-03', close: 4.2 }, { date: '2026-12-02', close: 4.1 }], cursor: '20261201', message: '严格升序' },
    { label: 'duplicate dates', bars: [{ date: '2026-12-02', close: 4.1 }, { date: '2026-12-02', close: 4.2 }], cursor: '20261201', message: '严格升序' },
    { label: 'cursor not older than cached history', bars: [{ date: '2026-12-02', close: 4.1 }], cursor: '20261202', message: '必须早于缓存' },
  ])('rejects an invalid resume checkpoint: $label', async ({ bars, cursor, message }) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(fetchEastmoneyEtfDailyHistory('510300', 'SH', undefined, {
        resume: { bars, nextPageEnd: cursor },
      })).rejects.toThrow(message);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('resumes an interrupted full-history backfill from the saved older-page cursor', async () => {
    const recent = [
      { date: '2026-12-02', close: 4.1 },
      { date: '2026-12-03', close: 4.15 },
      { date: '2026-12-04', close: 4.2 },
    ];
    const olderRows = ['2026-11-27,4.00,4.00', '2026-11-30,4.05,4.05'];
    const urls: string[] = [];
    let requestIndex = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      urls.push(String(url));
      const payload = requestIndex++ === 0
        ? { data: { code: '510300', klines: olderRows } }
        : { data: { code: '510300', klines: [] } };
      return new Response(JSON.stringify(payload), { status: 200 });
    }));
    const checkpoints: Array<{ complete: boolean; cursor?: string }> = [];
    try {
      const result = await fetchEastmoneyEtfDailyHistory('510300', 'SH', undefined, {
        resume: { bars: recent, nextPageEnd: '20261201' },
        onCheckpoint: (checkpoint) => {
          checkpoints.push({
            complete: checkpoint.historyComplete,
            cursor: checkpoint.nextPageEnd,
          });
        },
      });
      expect(new URL(urls[0]).searchParams.get('end')).toBe('20261201');
      expect(requestIndex).toBe(2);
      expect(result.map((bar) => bar.date)).toEqual([
        '2026-11-27', '2026-11-30', '2026-12-02', '2026-12-03', '2026-12-04',
      ]);
      expect(checkpoints).toEqual([
        { complete: false, cursor: '20261126' },
        { complete: true, cursor: undefined },
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('maps batch quotes by exchange and security code and ignores unrelated rows', () => {
    const quotes = parseEastmoneyScanQuoteBatch({
      data: {
        diff: [
          { f12: '510300', f13: '1', f14: '沪深300ETF', f124: 1796468400 },
          { f12: '159915', f13: '0', f14: '创业板ETF', f124: 1796468400 },
          { f12: '000001', f13: '1', f14: 'unrequested', f124: 1796468400 },
        ],
      },
    }, [
      { code: '510300', exchange: 'SH' },
      { code: '159915', exchange: 'SZ' },
    ]);

    expect([...quotes.keys()]).toEqual(['SH:510300', 'SZ:159915']);
    expect(quotes.get('SH:510300')).toMatchObject({
      code: '510300', name: '沪深300ETF',
      tradingDate: expect.stringMatching(/^2026-/),
    });
    expect(quotes.get('SZ:159915')?.quoteTime).toContain('北京时间');
    expect(eastmoneyEtfScanQuoteKey({ code: '510300', exchange: 'SH' })).toBe('SH:510300');
  });

  it('omits a requested batch row with no trusted f124 so only that symbol falls back', () => {
    const quotes = parseEastmoneyScanQuoteBatch({
      data: { diff: [
        { f12: '510300', f13: '1', f14: 'valid', f124: 1796468400 },
        { f12: '159915', f13: '0', f14: 'missing-time' },
      ] },
    }, [
      { code: '510300', exchange: 'SH' },
      { code: '159915', exchange: 'SZ' },
    ]);

    expect(quotes.has('SH:510300')).toBe(true);
    expect(quotes.has('SZ:159915')).toBe(false);
  });

  it('keeps 49 valid quotes when one of 50 batch rows is not an object', () => {
    const targets = Array.from({ length: 50 }, (_, index) => ({
      code: String(510000 + index),
      exchange: 'SH' as const,
    }));
    const diff: unknown[] = targets.map((target) => ({
      f12: target.code, f13: '1', f14: `ETF-${target.code}`, f124: 1796468400,
    }));
    diff[17] = null;

    const quotes = parseEastmoneyScanQuoteBatch({ data: { diff } }, targets);
    expect(quotes.size).toBe(49);
    expect(quotes.has('SH:510017')).toBe(false);
    expect(quotes.has('SH:510000')).toBe(true);
    expect(quotes.has('SH:510049')).toBe(true);
  });

  it('keeps 49 valid quotes when one of 50 batch rows has an invalid security identifier', () => {
    const targets = Array.from({ length: 50 }, (_, index) => ({
      code: String(510000 + index),
      exchange: 'SH' as const,
    }));
    const diff: unknown[] = targets.map((target) => ({
      f12: target.code, f13: '1', f14: `ETF-${target.code}`, f124: 1796468400,
    }));
    diff[17] = { f12: 'bad-code', f13: '1', f14: 'invalid', f124: 1796468400 };

    const quotes = parseEastmoneyScanQuoteBatch({ data: { diff } }, targets);
    expect(quotes.size).toBe(49);
    expect(quotes.has('SH:510017')).toBe(false);
    expect(quotes.has('SH:510000')).toBe(true);
    expect(quotes.has('SH:510049')).toBe(true);
  });

  it('skips invalid security identifiers and unknown markets without mapping them', () => {
    const targets = [
      { code: '510300', exchange: 'SH' as const },
      { code: '159915', exchange: 'SZ' as const },
      { code: '510500', exchange: 'SH' as const },
      { code: '510700', exchange: 'SH' as const },
    ];
    const diff = targets.map((target) => ({
      f12: target.code, f13: target.exchange === 'SH' ? '1' : '0', f14: 'ETF', f124: 1796468400,
    }));
    diff[2] = { ...diff[2], f12: '51050', f13: '1' };
    diff[3] = { ...diff[3], f13: '9' };
    const quotes = parseEastmoneyScanQuoteBatch({ data: { diff: [
      ...diff,
      { f12: '510700', f13: ['1'], f14: 'array-market', f124: 1796468400 },
      { f12: ['510700'], f13: '1', f14: 'array-code', f124: 1796468400 },
      { f12: '159915', f13: '1', f14: 'wrong-exchange', f124: 1796468400 },
      { f12: '159915', f13: '', f14: 'empty-market', f124: 1796468400 },
    ] } }, targets);

    expect([...quotes.keys()]).toEqual(['SH:510300', 'SZ:159915']);
    expect(quotes.has('SH:510500')).toBe(false);
    expect(quotes.has('SH:510700')).toBe(false);
  });

  it('excludes a duplicate security entirely and blocks later re-insertion', () => {
    const targets = [
      { code: '510300', exchange: 'SH' as const },
      { code: '510500', exchange: 'SH' as const },
      { code: '159915', exchange: 'SZ' as const },
    ];
    const row = (code: string, market: string, f124: unknown = 1796468400) => ({
      f12: code, f13: market, f14: `ETF-${code}`, f124,
    });
    const quotes = parseEastmoneyScanQuoteBatch({ data: { diff: [
      row('510300', '1'),
      row('510500', '1'),
      row('510300', '1', 1796468401),
      row('510300', '1', 1796468402),
      row('159915', '0'),
    ] } }, targets);

    expect([...quotes.keys()]).toEqual(['SH:510500', 'SZ:159915']);
    expect(quotes.has('SH:510300')).toBe(false);
  });

  it('excludes a duplicate security when the first duplicate row has an invalid timestamp', () => {
    const targets = [
      { code: '510300', exchange: 'SH' as const },
      { code: '510500', exchange: 'SH' as const },
    ];
    const quotes = parseEastmoneyScanQuoteBatch({ data: { diff: [
      { f12: '510300', f13: '1', f14: 'bad-time', f124: null },
      { f12: '510300', f13: '1', f14: 'later-valid', f124: 1796468400 },
      { f12: '510500', f13: '1', f14: 'valid', f124: 1796468400 },
    ] } }, targets);

    expect([...quotes.keys()]).toEqual(['SH:510500']);
    expect(quotes.has('SH:510300')).toBe(false);
  });

  it('excludes only rows with invalid timestamps from a partial batch', () => {
    const targets = [
      { code: '510300', exchange: 'SH' as const },
      { code: '510500', exchange: 'SH' as const },
      { code: '159915', exchange: 'SZ' as const },
      { code: '510700', exchange: 'SH' as const },
    ];
    const quotes = parseEastmoneyScanQuoteBatch({ data: { diff: [
      { f12: '510300', f13: '1', f14: 'valid', f124: 1796468400 },
      { f12: '510500', f13: '1', f14: 'bad-text', f124: 'not-a-timestamp' },
      { f12: '159915', f13: '0', f14: 'null-time', f124: null },
      { f12: '510700', f13: '1', f14: 'valid', f124: 1796468400 },
    ] } }, targets);

    expect([...quotes.keys()]).toEqual(['SH:510300', 'SH:510700']);
  });

  it('still rejects malformed top-level batch payloads and duplicate request targets', () => {
    expect(() => parseEastmoneyScanQuoteBatch(null, [])).toThrow('响应无效');
    expect(() => parseEastmoneyScanQuoteBatch({ data: [] }, [])).toThrow('缺少 data');
    expect(() => parseEastmoneyScanQuoteBatch({ data: {} }, [])).toThrow('data.diff');
    expect(() => parseEastmoneyScanQuoteBatch({ data: { diff: {} } }, [])).toThrow('data.diff');
    expect(() => parseEastmoneyScanQuoteBatch({ data: { diff: [] } }, [
      { code: '510300', exchange: 'SH' },
      { code: '510300', exchange: 'SH' },
    ])).toThrow('请求包含重复证券');
  });

  it('publishes partial valid quotes through onBatch and omits rejected symbols', async () => {
    const targets = [
      { code: '510300', exchange: 'SH' as const },
      { code: '159915', exchange: 'SZ' as const },
      { code: '510500', exchange: 'SH' as const },
    ];
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      data: {
        diff: [
          { f12: '510300', f13: '1', f14: 'valid-sh', f124: 1796468400 },
          { f12: '510500', f13: '9', f14: 'unknown-market', f124: 1796468400 },
          { f12: '159915', f13: '0', f14: 'valid-sz', f124: 1796468400 },
        ],
      },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const published: ReadonlyMap<string, unknown>[] = [];
      const quotes = await fetchEastmoneyEtfScanQuotes(targets, undefined, (batch) => published.push(batch));

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(published).toHaveLength(1);
      expect([...published[0].keys()]).toEqual(['SH:510300', 'SZ:159915']);
      expect([...quotes.keys()]).toEqual(['SH:510300', 'SZ:159915']);
      expect(quotes.has('SH:510500')).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('requests quote batches of at most 50 concurrently within the shared limit', async () => {
    const targets = Array.from({ length: 51 }, (_, index) => ({
      code: String(510000 + index).padStart(6, '0'),
      exchange: index % 2 === 0 ? 'SH' as const : 'SZ' as const,
    }));
    const urls: string[] = [];
    let activeRequests = 0;
    let maxConcurrentRequests = 0;
    const requests = vi.fn(async (url: string | URL | Request) => {
      urls.push(String(url));
      activeRequests += 1;
      maxConcurrentRequests = Math.max(maxConcurrentRequests, activeRequests);
      try {
        const params = new URL(String(url)).searchParams;
        const secids = (params.get('secids') ?? '').split(',').filter(Boolean);
        const diff = secids.map((secid) => {
          const [market, code] = secid.split('.');
          return {
            f12: code,
            f13: market,
            f14: `ETF-${code}`,
            f124: 1796468400,
          };
        });
        // Keep both responses in flight long enough to prove overlap despite
        // the existing 150ms request-start spacing.
        await new Promise((resolve) => setTimeout(resolve, 400));
        // Omit the final security to exercise the existing per-symbol fallback.
        return new Response(JSON.stringify({
          data: { diff: secids.length === 1 ? diff.slice(0, -1) : diff },
        }), { status: 200 });
      } finally {
        activeRequests -= 1;
      }
    });
    vi.stubGlobal('fetch', requests);
    try {
      const published: ReadonlyMap<string, unknown>[] = [];
      const quotes = await fetchEastmoneyEtfScanQuotes(targets, undefined, (batch) => published.push(batch));
      expect(published).toHaveLength(2);
      expect(published.reduce((sum, batch) => sum + batch.size, 0)).toBe(50);
      expect(urls).toHaveLength(2);
      expect(maxConcurrentRequests).toBeGreaterThan(1);
      expect(maxConcurrentRequests).toBeLessThanOrEqual(4);
      expect(new URL(urls[0]).searchParams.get('secids')?.split(',')).toHaveLength(50);
      expect(new URL(urls[1]).searchParams.get('secids')?.split(',')).toHaveLength(1);
      expect(new URL(urls[0]).searchParams.get('fields')).toBe('f12,f13,f14,f124');
      expect(quotes.size).toBe(50);
      expect(quotes.has(eastmoneyEtfScanQuoteKey(targets[0]))).toBe(true);
      expect(quotes.has(eastmoneyEtfScanQuoteKey(targets[50]))).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('suppresses repeated bulk quote waves after complete outage, then probes again after cooldown', async () => {
    let now = Date.now() + 1000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const requests = vi.fn()
      .mockRejectedValueOnce(new Error('curl.exe exit code 56: schannel server closed abruptly'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { diff: [
        { f12: '510300', f13: '1', f14: '沪深300ETF', f124: 1796468400 },
        { f12: '159915', f13: '0', f14: '创业板ETF', f124: 1796468400 },
      ] } }), { status: 200 }));
    vi.stubGlobal('fetch', requests);
    const targets = [
      { code: '510300', exchange: 'SH' as const },
      { code: '159915', exchange: 'SZ' as const },
    ];

    try {
      const first = await fetchEastmoneyEtfScanQuotes(targets);
      expect(first.size).toBe(0);
      expect(requests).toHaveBeenCalledTimes(1);

      now += 60_000;
      const second = await fetchEastmoneyEtfScanQuotes(targets);
      expect(second.size).toBe(0);
      expect(requests).toHaveBeenCalledTimes(1);

      now += 5 * 60 * 1000;
      const third = await fetchEastmoneyEtfScanQuotes(targets);
      expect(third.size).toBe(2);
      expect(requests).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      nowSpy.mockRestore();
    }
  });

  it('does not trip the bulk quote cooldown when only some batches fail', async () => {
    const targets = Array.from({ length: 51 }, (_, index) => ({
      code: String(510000 + index).padStart(6, '0'),
      exchange: index % 2 === 0 ? 'SH' as const : 'SZ' as const,
    }));
    const requests = vi.fn(async (url: string | URL | Request) => {
      const secids = new URL(String(url)).searchParams.get('secids')!.split(',');
      if (secids.length === 1) throw new Error('temporary transport failure');
      const diff = secids.map((secid) => {
        const [market, code] = secid.split('.');
        return { f12: code, f13: market, f14: `ETF-${code}`, f124: 1796468400 };
      });
      return new Response(JSON.stringify({ data: { diff } }), { status: 200 });
    });
    vi.stubGlobal('fetch', requests);
    try {
      const first = await fetchEastmoneyEtfScanQuotes(targets);
      expect(first.size).toBe(50);
      expect(requests).toHaveBeenCalledTimes(2);

      const second = await fetchEastmoneyEtfScanQuotes(targets);
      expect(second.size).toBe(50);
      expect(requests).toHaveBeenCalledTimes(4);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('propagates cancellation during quote batching instead of treating it as a partial batch', async () => {
    const controller = new AbortController();
    vi.stubGlobal('fetch', vi.fn((_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      }),
    ));
    try {
      const pending = fetchEastmoneyEtfScanQuotes([{ code: '510300', exchange: 'SH' }], controller.signal);
      controller.abort();
      await expect(pending).rejects.toThrow('ETF 扫描已取消');
    } finally {
      vi.unstubAllGlobals();
    }
  });

});
