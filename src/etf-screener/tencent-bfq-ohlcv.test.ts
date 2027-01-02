import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  fetchConfirmedTechnicalHistory,
  fetchNoAdjustTechnicalHistoryFromProvider,
  type DailyClose,
} from '../market-data';
import {
  hasCompleteOhlcv,
  hasCompleteOhlcvHistory,
  type DailyBar,
} from './history';
import {
  evaluateEtfProductionStrategies,
  hasRequiredEtfProductionStrategyHistory,
} from './etf-production-strategies';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: vi.fn(() => false), invoke: vi.fn() }));

const FIXTURE_DIR = new URL('./__fixtures__/tencent-bfq/', import.meta.url);

interface FixtureMeta {
  file: string;
  symbol: string;
  period: 'day' | 'week' | 'month';
  count: number;
  sourceUrl: string;
  capturedAt: string;
  httpStatus: number;
  bytes: number;
  rawResponseSha256: string;
  rowCount: number;
  columnCount: number;
}

const provenance = JSON.parse(readFileSync(new URL('provenance.json', FIXTURE_DIR), 'utf8')) as {
  capturedAt: string;
  source: string;
  fixtures: FixtureMeta[];
};

function fixtureMeta(name: string): FixtureMeta {
  const meta = provenance.fixtures.find((item) => item.file.startsWith(name));
  if (!meta) throw new Error(`missing fixture ${name}`);
  return meta;
}

function fixtureText(name: string): string {
  const meta = fixtureMeta(name);
  const raw = readFileSync(new URL(meta.file, FIXTURE_DIR));
  expect(raw.length).toBe(meta.bytes);
  expect(createHash('sha256').update(raw).digest('hex')).toBe(meta.rawResponseSha256);
  return raw.toString('utf8');
}

function quoteFor(code: string, tradingDate = '2026-12-25', quotedAt = '2026-12-25 15:00:00（北京时间）') {
  return {
    code,
    name: code + 'ETF',
    price: '4.000',
    previousClose: '4.000',
    changePercent: 0,
    tradingDate,
    quotedAt,
    source: '东方财富' as const,
    fetchedAt: '2026-12-25T07:00:00.000Z',
  };
}

function dailyBar(bar: DailyClose): DailyBar {
  return {
    date: bar.date,
    close: Number(bar.close),
    open: bar.open,
    high: bar.high,
    low: bar.low,
    volume: bar.volume,
    amount: bar.amount,
  };
}

function stubFetch(handler: (url: string) => Response | Promise<Response>) {
  const fetchMock = vi.fn<typeof fetch>(async (input) => handler(decodeURIComponent(String(input))));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Tencent newfqkline bfq OHLCV history', () => {
  it('keeps real Tencent raw fixtures verifiable by URL, captured time and SHA256', () => {
    expect(provenance.fixtures).toHaveLength(5);
    for (const meta of provenance.fixtures) {
      expect(meta.sourceUrl).toContain('ifzq.gtimg.cn/appstock/app/newfqkline/get');
      expect(decodeURIComponent(meta.sourceUrl)).toContain(`,${meta.period},,,${meta.count},bfq`);
      expect(meta.httpStatus).toBe(200);
      expect(meta.columnCount).toBe(11);
      expect(meta.capturedAt).toMatch(/^2026-12-\d{2}T/);
      fixtureText(meta.file);
    }
  });

  it('maps real SH daily bfq rows to unadjusted OHLCV with amount converted from yuan-wan', async () => {
    const raw = fixtureText('day-sh510300');
    const fetchMock = stubFetch(() => new Response(raw, { status: 200 }));
    const result = await fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' },
      quoteFor('510300'),
      '腾讯行情',
      undefined,
      '2000-01-01',
    );

    expect(String(fetchMock.mock.calls[0]![0])).toContain('ifzq.gtimg.cn/appstock/app/newfqkline/get');
    expect(decodeURIComponent(String(fetchMock.mock.calls[0]![0]))).toContain('sh510300,day,,,2000,bfq');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.validity).toBe('VALID');
    if (result.validity !== 'VALID') return;
    expect(result.series.source).toBe('腾讯行情');
    expect(result.series.bars).toHaveLength(30);
    expect(result.sourceBars).toHaveLength(30);
    expect(result.sourceBars.every((bar) => hasCompleteOhlcv(dailyBar(bar)))).toBe(true);
    expect(Object.keys(result.sourceBars[0]!)).toEqual(['date', 'close', 'open', 'high', 'low', 'volume', 'amount']);

    const first = result.sourceBars[0]!;
    expect(first).toEqual({
      date: '2026-11-16',
      open: 4.068,
      close: 4.054,
      high: 4.075,
      low: 4.036,
      volume: 19985629,
      amount: 8_100_953_800,
    });
    // Source amount column 8 is 810095.38 (万元) × 10000; it is not derived from close × volume.
    expect(first.amount).not.toBe(Math.round(4.054 * 19_985_629));

    const last = result.sourceBars.at(-1)!;
    expect(last).toEqual({
      date: '2026-12-25',
      open: 4.002,
      close: 3.978,
      high: 4.026,
      low: 3.978,
      volume: 9364673,
      amount: 3_743_613_600,
    });
  });

  it('parses the real 589670 first-listing response and keeps its pre-close single bar unconfirmed', async () => {
    const raw = fixtureText('day-sh589670-20261230');
    stubFetch(() => new Response(raw, { status: 200 }));

    const intraday = await fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '589670', market: '沪市' },
      quoteFor('589670', '2026-12-30', '2026-12-30 10:04:05（北京时间）'),
      '腾讯行情',
      undefined,
      '2000-01-01',
    );
    expect(intraday.validity).toBe('INSUFFICIENT');
    expect(intraday.sourceBars).toEqual([{
      date: '2026-12-30',
      open: 0.971,
      close: 0.955,
      high: 0.981,
      low: 0.955,
      volume: 538926,
      amount: 52_360_000,
    }]);
    expect(hasCompleteOhlcv(dailyBar(intraday.sourceBars[0]!))).toBe(true);

    const closed = await fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '589670', market: '沪市' },
      quoteFor('589670', '2026-12-30', '2026-12-30 15:00:00（北京时间）'),
      '腾讯行情',
      undefined,
      '2000-01-01',
    );
    expect(closed.validity).toBe('VALID');
    if (closed.validity !== 'VALID') return;
    expect(closed.series.bars).toEqual([{ date: '2026-12-30', close: 0.955 }]);
  });

  it('maps real SZ daily bfq rows with the same share-hand and yuan-wan units', async () => {
    const raw = fixtureText('day-sz159915');
    const fetchMock = stubFetch(() => new Response(raw, { status: 200 }));
    const result = await fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '159915', market: '深市' },
      quoteFor('159915'),
      '腾讯行情',
      undefined,
      '2000-01-01',
    );

    expect(decodeURIComponent(String(fetchMock.mock.calls[0]![0]))).toContain('sz159915,day,,,2000,bfq');
    expect(result.validity).toBe('VALID');
    if (result.validity !== 'VALID') return;
    expect(result.sourceBars.every((bar) => hasCompleteOhlcv(dailyBar(bar)))).toBe(true);
    expect(result.sourceBars[0]).toEqual({
      date: '2026-11-16',
      open: 2.413,
      close: 2.334,
      high: 2.414,
      low: 2.325,
      volume: 47249794,
      amount: 11_185_140_200,
    });
  });

  it('parses real weekly and monthly bfq fixtures and excludes the in-progress period', async () => {
    const weekRaw = fixtureText('week-sh510300');
    const monthRaw = fixtureText('month-sh510300');
    const urls: string[] = [];
    stubFetch((url) => {
      urls.push(url);
      if (url.includes('push2his.eastmoney.com')) return new Response('', { status: 503 });
      if (url.includes('newfqkline/get') && url.includes(',week,')) return new Response(weekRaw, { status: 200 });
      if (url.includes('newfqkline/get') && url.includes(',month,')) return new Response(monthRaw, { status: 200 });
      return new Response('', { status: 404 });
    });

    const week = await fetchConfirmedTechnicalHistory(
      { code: '510300', market: '沪市' },
      'weekly',
      quoteFor('510300', '2026-12-25', '2026-12-25 14:30:00（北京时间）'),
    );
    expect(week.validity).toBe('VALID');
    if (week.validity === 'VALID') {
      expect(week.series.source).toBe('腾讯行情');
      expect(week.series.excludedInProgressBar).toBe(true);
      expect(week.series.bars.map((bar) => bar.date)).toEqual(['2026-11-27', '2026-12-04', '2026-12-11', '2026-12-18']);
    }

    const month = await fetchConfirmedTechnicalHistory(
      { code: '510300', market: '沪市' },
      'monthly',
      quoteFor('510300', '2026-12-25', '2026-12-25 14:30:00（北京时间）'),
    );
    expect(month.validity).toBe('VALID');
    if (month.validity === 'VALID') {
      expect(month.series.source).toBe('腾讯行情');
      expect(month.series.excludedInProgressBar).toBe(true);
      expect(month.series.bars.map((bar) => bar.date)).toEqual(['2026-08-31', '2026-09-30', '2026-10-30', '2026-11-30']);
    }
    expect(urls.some((url) => url.includes('newfqkline/get') && url.includes(',week,'))).toBe(true);
    expect(urls.some((url) => url.includes('newfqkline/get') && url.includes(',month,'))).toBe(true);
    expect(urls.every((url) => !url.includes('newfqkline/get') || url.includes(',bfq'))).toBe(true);
  });

  it('excludes the latest 2026-12-25 daily bar when the quote is before the daily close', async () => {
    const raw = fixtureText('day-sh510300');
    stubFetch((url) => {
      if (url.includes('push2his.eastmoney.com')) return new Response('', { status: 503 });
      if (url.includes('newfqkline/get')) return new Response(raw, { status: 200 });
      return new Response('', { status: 404 });
    });
    const result = await fetchConfirmedTechnicalHistory(
      { code: '510300', market: '沪市' },
      'daily',
      quoteFor('510300', '2026-12-25', '2026-12-25 14:30:00（北京时间）'),
    );
    expect(result.validity).toBe('VALID');
    if (result.validity !== 'VALID') return;
    expect(result.series.excludedInProgressBar).toBe(true);
    expect(result.series.bars).toHaveLength(29);
    expect(result.series.bars.at(-1)?.date).toBe('2026-12-24');
    expect(result.series.bars.every((bar) => bar.date !== '2026-12-25')).toBe(true);
  });

  it('turns MaVolume and TurtleTrade from UNKNOWN MISSING_FIELD into judgeable results with real OHLCV', async () => {
    const raw = fixtureText('day-sh510300');
    stubFetch(() => new Response(raw, { status: 200 }));
    const result = await fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' },
      quoteFor('510300'),
      '腾讯行情',
      undefined,
      '2000-01-01',
    );
    expect(result.validity).toBe('VALID');
    if (result.validity !== 'VALID') return;

    const daily = result.sourceBars.map(dailyBar);
    expect(hasCompleteOhlcvHistory(daily)).toBe(true);
    const closeOnly = daily.map((bar): DailyBar => ({ date: bar.date, close: bar.close }));
    const quote = quoteFor('510300');

    expect(hasRequiredEtfProductionStrategyHistory(closeOnly, quote)).toBe(false);
    // The real fixture contains 30 confirmed bars; the newly wired 40-bar HighTightFlag
    // raises the all-strategy history gate to 40 bars while still allowing per-strategy evaluation.
    expect(hasRequiredEtfProductionStrategyHistory(daily, quote)).toBe(false);

    // MA alignment is close-based, so close-only history keeps it judgeable;
    // the OHLCV-dependent strategies stay UNKNOWN MISSING_FIELD.
    const unknown = evaluateEtfProductionStrategies({ daily: closeOnly, instrumentStatus: 'unknown', asOfDate: '2026-12-25' });
    expect(unknown).toHaveLength(4);
    for (const strategy of unknown.filter((item) => item.strategyId !== 'ma-alignment')) {
      expect(strategy.status).toBe('UNKNOWN');
      expect(strategy.reason ?? '').toContain('MISSING_FIELD');
    }
    expect(['MATCH', 'NO_MATCH']).toContain(
      unknown.find((item) => item.strategyId === 'ma-alignment')?.status,
    );
    const judgeable = evaluateEtfProductionStrategies({ daily, instrumentStatus: 'unknown', asOfDate: '2026-12-25' });
    expect(judgeable).toHaveLength(4);
    for (const strategy of judgeable.filter((item) => item.strategyId !== 'sequoia-high-tight-flag')) {
      expect(['MATCH', 'NO_MATCH']).toContain(strategy.status);
      expect(strategy.reason ?? '').not.toContain('MISSING_FIELD');
    }
    expect(judgeable.find((item) => item.strategyId === 'sequoia-high-tight-flag')).toMatchObject({
      status: 'UNKNOWN',
      reason: 'INSUFFICIENT_HISTORY:required=40,available=30',
    });
  });

  it('rejects qfq/hfq payloads instead of treating adjusted rows as unadjusted history', async () => {
    for (const adjustedKey of ['qfqday', 'hfqday'] as const) {
      const adjusted = JSON.stringify({
        code: 0,
        msg: '',
        data: {
          sh510300: {
            [adjustedKey]: [['2026-12-24', '4.006', '4.006', '4.015', '3.992', '20809346.00', {}, '3.07', '833467.25', '0.000', '0.000']],
          },
        },
      });
      const urls: string[] = [];
      stubFetch((url) => {
        urls.push(url);
        if (url.includes('newfqkline/get')) return new Response(adjusted, { status: 200 });
        return new Response('', { status: 503 });
      });
      await expect(fetchNoAdjustTechnicalHistoryFromProvider(
        { code: '510300', market: '沪市' },
        quoteFor('510300'),
        '腾讯行情',
        undefined,
        '2000-01-01',
      )).rejects.toThrow(/复权数据/);
      expect(urls).toHaveLength(2);
      expect(urls[0]).toContain('newfqkline/get');
      expect(urls[1]).toContain('kline/kline');
    }
  });

  it('ignores unknown columns 6/7/9/10 in a real-derived payload', async () => {
    const real = JSON.parse(fixtureText('day-sh510300')) as {
      data: { sh510300: { day: Array<Array<unknown>> } };
    };
    const mutated = structuredClone(real);
    for (const row of mutated.data.sh510300.day) {
      row[6] = { tampered: true };
      row[7] = 'unknown-7';
      row[9] = 'unknown-9';
      row[10] = 'unknown-10';
    }
    stubFetch(() => new Response(JSON.stringify(mutated), { status: 200 }));
    const result = await fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' },
      quoteFor('510300'),
      '腾讯行情',
      undefined,
      '2000-01-01',
    );
    expect(result.validity).toBe('VALID');
    if (result.validity !== 'VALID') return;
    expect(result.sourceBars[0]).toEqual({
      date: '2026-11-16',
      open: 4.068,
      close: 4.054,
      high: 4.075,
      low: 4.036,
      volume: 19985629,
      amount: 8_100_953_800,
    });
    expect(Object.keys(result.sourceBars[0]!)).toEqual(['date', 'close', 'open', 'high', 'low', 'volume', 'amount']);
  });

  it('falls back to the legacy close-only endpoint when a required field is missing or empty', async () => {
    const real = JSON.parse(fixtureText('day-sh510300')) as {
      code: number; msg: string; data: { sh510300: { day: unknown[][] } };
    };
    const broken = structuredClone(real);
    broken.data.sh510300.day[0]![8] = '';
    const legacy = {
      code: 0,
      msg: '',
      data: {
        sh510300: {
          day: real.data.sh510300.day.map((row) => [row[0], row[1], row[2], row[3], row[4], '1000']),
        },
      },
    };
    const urls: string[] = [];
    stubFetch((url) => {
      urls.push(url);
      if (url.includes('newfqkline/get')) return new Response(JSON.stringify(broken), { status: 200 });
      if (url.includes('kline/kline')) return new Response(JSON.stringify(legacy), { status: 200 });
      return new Response('', { status: 404 });
    });

    const result = await fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' },
      quoteFor('510300'),
      '腾讯行情',
      undefined,
      '2000-01-01',
    );
    expect(result.validity).toBe('VALID');
    if (result.validity !== 'VALID') return;
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain('newfqkline/get');
    expect(urls[1]).toContain('kline/kline');
    // The anomalous bfq row must never be published as complete OHLCV; MACD keeps close-only.
    expect(result.sourceBars.every((bar) => bar.open === undefined && bar.volume === undefined && bar.amount === undefined)).toBe(true);
    expect(hasCompleteOhlcvHistory(result.sourceBars.map((bar) => ({ date: bar.date, close: Number(bar.close) })))).toBe(false);
  });

  it('rejects partial or malformed bfq rows and business errors when the legacy path also fails', async () => {
    const cases: Array<{ payload: string; expected: RegExp }> = [
      { payload: JSON.stringify({ code: 1, msg: 'bad params', data: [] }), expected: /业务状态异常：code=1 bad params/ },
      { payload: JSON.stringify({ code: 0, msg: 'param error', data: [] }), expected: /业务状态异常：code=0 param error/ },
      { payload: JSON.stringify({ code: 0, msg: '', data: [] }), expected: /响应结构无效/ },
      {
        payload: JSON.stringify({ code: 0, msg: '', data: { sz159915: { day: [['2026-12-24', '4.006', '4.006', '4.015', '3.992', '1', {}, '0', '1', '0', '0']] } } }),
        expected: /未返回历史日线/,
      },
      {
        payload: JSON.stringify({ code: 0, msg: '', data: { sh510300: { week: [['2026-12-24', '4.006', '4.006', '4.015', '3.992', '1', {}, '0', '1', '0', '0']] } } }),
        expected: /未返回日线列表/,
      },
      {
        payload: JSON.stringify({ code: 0, msg: '', data: { sh510300: { day: [['2026-12-24', '4.006', '4.006', '4.015', '3.992', '1', {}]] } } }),
        expected: /字段不足/,
      },
      {
        payload: JSON.stringify({ code: 0, msg: '', data: { sh510300: { day: [['2026-12-24', '4.006', '4.006', '4.015', '3.992', '', {}, '0', '1', '0', '0']] } } }),
        expected: /成交量数值无效/,
      },
      {
        payload: JSON.stringify({ code: 0, msg: '', data: { sh510300: { day: [['2026-12-24', '4.006', '4.006', '4.000', '3.992', '1', {}, '0', '1', '0', '0']] } } }),
        expected: /OHLC 关系无效/,
      },
      {
        payload: JSON.stringify({ code: 0, msg: '', data: { sh510300: { day: [
          ['2026-12-23', '4.006', '4.006', '4.015', '3.992', '1', {}, '0', '1', '0', '0'],
          ['2026-12-23', '4.006', '4.006', '4.015', '3.992', '1', {}, '0', '1', '0', '0'],
        ] } } }),
        expected: /日期重复/,
      },
    ];
    for (const testCase of cases) {
      const urls: string[] = [];
      stubFetch((url) => {
        urls.push(url);
        if (url.includes('newfqkline/get')) return new Response(testCase.payload, { status: 200 });
        return new Response('', { status: 503 });
      });
      await expect(fetchNoAdjustTechnicalHistoryFromProvider(
        { code: '510300', market: '沪市' },
        quoteFor('510300'),
        '腾讯行情',
        undefined,
        '2000-01-01',
      )).rejects.toThrow(testCase.expected);
      expect(urls).toHaveLength(2);
      expect(urls[1]).toContain('kline/kline');
    }
  });

  it('does not fall back to the legacy endpoint on ordinary HTTP failure', async () => {
    const urls: string[] = [];
    stubFetch((url) => {
      urls.push(url);
      if (url.includes('newfqkline/get')) return new Response('', { status: 503 });
      return new Response('', { status: 200 });
    });
    await expect(fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' },
      quoteFor('510300'),
      '腾讯行情',
      undefined,
      '2000-01-01',
    )).rejects.toThrow();
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('newfqkline/get');
  });
});
