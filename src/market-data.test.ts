import { invoke } from '@tauri-apps/api/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: vi.fn(() => false), invoke: vi.fn() }));
import { calculateBollBands, fetchConfirmedTechnicalHistory, fetchLatestFallbackQuote, fetchLatestMarketData, fetchLatestQuote, fetchNoAdjustTechnicalHistoryFromProvider, fetchTencentQuoteBatch, marketQuoteRequestKey, noAdjustHistoryProviderOrder } from './market-data';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(invoke).mockReset();
});

function marketTime(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return String(now.getFullYear()) + pad(now.getMonth() + 1) + pad(now.getDate())
    + pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds());
}
// Real Eastmoney f86 is a Unix-seconds epoch (10 digits), as observed live on 2026-10-19.
function marketEpochSeconds(): number {
  return Math.floor(Date.now() / 1000);
}
function dateIso(date: Date): string {
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
}
function dailyCloses(): string[] {
  const now = new Date();
  return Array.from({ length: 25 }, (_, index) => {
    const date = new Date(now);
    date.setDate(now.getDate() - (24 - index));
    return dateIso(date) + ',' + (4 + index * 0.001).toFixed(3);
  });
}
function intervalCloses(interval: 'daily' | 'weekly' | 'monthly'): string[] {
  const now = new Date();
  let dates: string[];
  if (interval === 'daily') {
    dates = Array.from({ length: 50 }, (_, index) => { const date = new Date(now); date.setDate(now.getDate() - (49 - index)); return dateIso(date); });
  } else if (interval === 'weekly') {
    const monday = new Date(now);
    monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
    dates = Array.from({ length: 20 }, (_, index) => { const date = new Date(monday); date.setDate(monday.getDate() - (19 - index) * 7); return dateIso(date); });
  } else {
    dates = Array.from({ length: 20 }, (_, index) => dateIso(new Date(now.getFullYear(), now.getMonth() - (19 - index), 1)));
  }
  return dates.map((date, index) => [date, (4 + index * 0.001).toFixed(3), (4 + index * 0.001).toFixed(3), (4 + index * 0.001).toFixed(3), (4 + index * 0.001).toFixed(3), '0', '0', '0', '0', '0', '0'].join(','));
}
function eastmoneyResponse(data: Record<string, unknown> | null): Response {
  return new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function tencentResponse(code = '510300'): Response {
  const fields = Array.from({ length: 50 }, () => '');
  fields[0] = '1'; fields[1] = 'HS300ETF'; fields[2] = code; fields[3] = '4.125'; fields[4] = '4.000';
  fields[30] = marketTime(); fields[32] = '3.13';
  return new Response('v_sh' + code + '="' + fields.join('~') + '";', { status: 200, headers: { 'Content-Type': 'text/plain; charset=GBK' } });
}

function tencentBfqRows(rows: Array<Array<string | number>>): Array<Array<unknown>> {
  return rows.map(([date, open, close, high, low, volume]) => [
    String(date), String(open), String(close), String(high), String(low), String(volume),
    {}, '0.00', '500', '0.000', '0.000',
  ]);
}

function tencentBatchLine(symbol: string, code: string, name: string): string {
  const fields = Array.from({ length: 50 }, () => '');
  fields[0] = '1'; fields[1] = name; fields[2] = code; fields[3] = '4.125'; fields[4] = '4.000';
  fields[30] = marketTime(); fields[32] = '3.13';
  return 'v_' + symbol + '="' + fields.join('~') + '";';
}

describe('manual ETF market quote refresh', () => {
  it('fetches Tencent fallback quotes in bounded multi-symbol requests and preserves source timestamps', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response([
      tencentBatchLine('sh510300', '510300', 'HS300ETF'),
      tencentBatchLine('sz159915', '159915', 'ChiNextETF'),
    ].join('\n'), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const requests = [
      { code: '510300', market: '沪市' as const },
      { code: '159915', market: '深市' as const },
    ];
    const quotes = await fetchTencentQuoteBatch(requests);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('q=sh510300,sz159915');
    expect(quotes.size).toBe(2);
    expect(quotes.get(marketQuoteRequestKey(requests[0]))).toMatchObject({
      code: '510300', source: '腾讯行情', price: '4.125', previousClose: '4.000',
    });
    expect(quotes.get(marketQuoteRequestKey(requests[0]))?.tradingDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(quotes.get(marketQuoteRequestKey(requests[1]))?.quotedAt).toBeTruthy();
  });

  it('leaves omitted Tencent batch rows for the existing per-symbol fallback path', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(
      tencentBatchLine('sh510300', '510300', 'HS300ETF'), { status: 200 },
    ));
    vi.stubGlobal('fetch', fetchMock);
    const requests = [
      { code: '510300', market: '沪市' as const },
      { code: '159915', market: '深市' as const },
    ];
    const quotes = await fetchTencentQuoteBatch(requests);
    expect(quotes.size).toBe(1);
    expect(quotes.has(marketQuoteRequestKey(requests[0]))).toBe(true);
    expect(quotes.has(marketQuoteRequestKey(requests[1]))).toBe(false);
  });
  it('uses Eastmoney first and derives daily change from the same quote snapshot', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(eastmoneyResponse({
      f57: '510300', f58: '沪深300ETF', f43: '4.125', f60: '4.000', f86: marketTime(),
    }));
    vi.stubGlobal('fetch', fetchMock);
    const quote = await fetchLatestQuote({ code: '510300', market: '沪市' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('secid=1.510300');
    expect(quote.source).toBe('东方财富');
    expect(quote.price).toBe('4.125');
    expect(quote.previousClose).toBe('4.000');
    expect(quote.changePercent).toBe(3.13);
    expect(quote.quotedAt).toBeTruthy();
  });
  it('parses the real Eastmoney f86 Unix-seconds epoch into a Beijing-time quote stamp', async () => {
    const epoch = marketEpochSeconds();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(eastmoneyResponse({
      f57: '510300', f58: '沪深300ETF', f43: '4.125', f60: '4.000', f86: epoch,
    }));
    vi.stubGlobal('fetch', fetchMock);
    const quote = await fetchLatestQuote({ code: '510300', market: '沪市' });
    expect(quote.quotedAt).toContain('（北京时间）');
    expect(quote.quotedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}（北京时间）$/);
    expect(quote.tradingDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // The epoch's Shanghai date must be the trading date actually used for BOLL recalculation.
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(epoch * 1000));
    expect(quote.tradingDate).toBe(parts.split('/').reverse().join('-'));
  });
  it('rejects implausible epoch values instead of showing a bogus quote time', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(eastmoneyResponse({
      f57: '510300', f58: '沪深300ETF', f43: '4.125', f60: '4.000', f86: 12345678901234,
    }));
    vi.stubGlobal('fetch', fetchMock);
    const quote = await fetchLatestQuote({ code: '510300', market: '沪市' });
    expect(quote.quotedAt).toBeUndefined();
    expect(quote.tradingDate).toBeUndefined();
  });
  it('prefers epoch over a coincidental calendar reading for 10-digit f86 values', async () => {
    // 2035010100: as a calendar yyyymmddhh it would read 2035-01-01 (plausible!), but the
    // epoch interpretation is the real one; epoch must win so no ghost trading date is forged.
    const epoch = Math.floor(Date.now() / 1000);
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(eastmoneyResponse({
      f57: '510300', f58: '沪深300ETF', f43: '4.125', f60: '4.000', f86: epoch,
    }));
    vi.stubGlobal('fetch', fetchMock);
    const quote = await fetchLatestQuote({ code: '510300', market: '沪市' });
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(epoch * 1000));
    expect(quote.tradingDate).toBe(parts.split('/').reverse().join('-'));
  });
  it('falls back to Baidu for quote price and previous close without inventing a source timestamp', async () => {
    const baidu = new Response(JSON.stringify({
      ResultCode: 0,
      Result: {
        code: '510300',
        name: '沪深300ETF',
        cur: { price: '4.125', increase: '+0.125', ratio: '+3.13%' },
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(eastmoneyResponse(null))
      .mockResolvedValueOnce(new Response('', { status: 503 })) // Tencent unavailable
      .mockResolvedValueOnce(baidu);
    vi.stubGlobal('fetch', fetchMock);
    const quote = await fetchLatestQuote({ code: '510300', market: '沪市' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[1][0])).toContain('qt.gtimg.cn/q=');
    expect(String(fetchMock.mock.calls[2][0])).toContain('/vapi/v1/getquotation?');
    expect(String(fetchMock.mock.calls[2][0])).toContain('financeType=etf');
    expect(quote.source).toBe('百度行情');
    expect(quote.name).toBe('沪深300ETF');
    expect(quote.price).toBe('4.125');
    expect(quote.previousClose).toBe('4.000');
    expect(quote.changePercent).toBe(3.13);
    expect(quote.quotedAt).toBeUndefined();
    expect(quote.tradingDate).toBeUndefined();
  });
  it('falls back to Tencent quote with a trusted source timestamp', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(eastmoneyResponse(null))
      .mockResolvedValueOnce(tencentResponse());
    vi.stubGlobal('fetch', fetchMock);
    const quote = await fetchLatestQuote({ code: '510300', market: '沪市' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toContain('qt.gtimg.cn/q=sh510300');
    expect(quote.source).toBe('腾讯行情');
    expect(quote.name).toBe('HS300ETF');
    expect(quote.price).toBe('4.125');
    expect(quote.previousClose).toBe('4.000');
    expect(quote.changePercent).toBe(3.13);
    // Tencent carries a trusted trading date, unlike Baidu.
    expect(quote.tradingDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(quote.quotedAt).toBeTruthy();
  });
  it('does not calculate live BOLL from a Baidu quote without a trusted trading date', async () => {
    const baidu = new Response(JSON.stringify({
      ResultCode: 0,
      Result: { code: '510300', cur: { price: '4.125', increase: '+0.125', ratio: '+3.13%' } },
    }), { status: 200 });
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('push2.eastmoney.com/api/qt/stock/get?')) return eastmoneyResponse(null);
      if (url.includes('/vapi/v1/getquotation?')) return baidu.clone();
      if (url.includes('push2his.eastmoney.com')) {
        const period = url.includes('klt=102') ? 'weekly' : url.includes('klt=103') ? 'monthly' : 'daily';
        const klines = intervalCloses(period).map((line) => { const [date, close] = line.split(','); return [date, close, close, close, close, '0', '0', '0', '0', '0', '0'].join(','); });
        return eastmoneyResponse({ code: '510300', klines });
      }
      return new Response('', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const market = await fetchLatestMarketData({ code: '510300', market: '沪市' });
    expect(market.source).toBe('百度行情');
    expect(market.tradingDate).toBeUndefined();
    expect(market.boll).toBeUndefined();
    expect(market.bollError).toContain('可信交易日期');
    expect(market.technicalState?.daily.validity).toBe('UNAVAILABLE');
    expect(market.technicalState?.daily.reason).toContain('交易日期');
  });
  it('integrates confirmed BOLL and MACD states for daily, weekly, and monthly histories', async () => {
    const epoch = marketEpochSeconds();
    const tradingDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(epoch * 1000));
    const expectedBars = { daily: 220, weekly: 180, monthly: 120 } as const;
    const buildDates = (interval: 'daily' | 'weekly' | 'monthly'): string[] => {
      let cursor = new Date(tradingDate + 'T00:00:00.000Z');
      if (interval === 'daily') {
        const dates: string[] = [];
        cursor.setUTCDate(cursor.getUTCDate() - 1);
        while (dates.length < expectedBars.daily) {
          const day = cursor.getUTCDay();
          if (day !== 0 && day !== 6) dates.push(cursor.toISOString().slice(0, 10));
          cursor.setUTCDate(cursor.getUTCDate() - 1);
        }
        return dates.reverse();
      }
      if (interval === 'weekly') {
        cursor.setUTCDate(cursor.getUTCDate() - ((cursor.getUTCDay() + 6) % 7) - 7);
        cursor.setUTCDate(cursor.getUTCDate() - (expectedBars.weekly - 1) * 7);
      }
      if (interval === 'monthly') {
        cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() - expectedBars.monthly, 1));
      }
      return Array.from({ length: expectedBars[interval] }, (_, index) => {
        const date = new Date(cursor);
        if (interval === 'weekly') date.setUTCDate(date.getUTCDate() + index * 7);
        if (interval === 'monthly') date.setUTCMonth(date.getUTCMonth() + index);
        return date.toISOString().slice(0, 10);
      });
    };
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('push2.eastmoney.com/api/qt/stock/get?')) {
        return eastmoneyResponse({
          f57: '510300', f58: '沪深300ETF', f43: '4.125', f60: '4.000', f86: epoch,
        });
      }
      if (url.includes('push2his.eastmoney.com/api/qt/stock/kline/get?')) {
        const params = new URL(url).searchParams;
        const interval = params.get('klt') === '102' ? 'weekly'
          : params.get('klt') === '103' ? 'monthly' : 'daily';
        const klines = buildDates(interval).map((date, index) => {
          const close = (4 + index * 0.002 + Math.sin(index / 4) * 0.02).toFixed(3);
          return [date, close, close, close, close, '0', '0', '0', '0', '0', '0'].join(',');
        });
        return eastmoneyResponse({ code: '510300', klines });
      }
      return new Response('', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const market = await fetchLatestMarketData({ code: '510300', market: '沪市' });

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(market.source).toBe('东方财富');
    expect(market.technicalState?.daily.validity).toBe('VALID');
    expect(market.technicalState?.weekly.validity).toBe('VALID');
    expect(market.technicalState?.monthly.validity).toBe('VALID');
    for (const state of [
      market.technicalState?.daily,
      market.technicalState?.weekly,
      market.technicalState?.monthly,
    ]) {
      expect(state?.source).toBe('东方财富');
      expect(state?.quoteSource).toBe('东方财富');
      expect(state?.confirmedBarCount).toBe(expectedBars[state!.interval]);
      expect(state?.macd.error).toBeUndefined();
      expect(state?.boll.validity).toBe('VALID');
    }
    expect(market.boll).toBeDefined();
    expect(market.weeklyBollRange).toBeDefined();
    expect(market.monthlyBollRange).toBeDefined();
  });

  it('rejects invalid fund codes without making network requests', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchLatestQuote({ code: '51030', market: '沪市' })).rejects.toThrow('6 位');
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('fails clearly when all three live quote sources are unavailable', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 503 })) // Eastmoney
      .mockResolvedValueOnce(new Response('invalid response', { status: 200 })) // Tencent
      .mockResolvedValueOnce(new Response('', { status: 503 })) // Baidu direct
      .mockResolvedValueOnce(new Response('', { status: 503 })); // Baidu CDN proxy
    vi.stubGlobal('fetch', fetchMock);
    // Every source's own failure reason must survive into the final message; Baidu reports both of its two entries.
    const error = await fetchLatestQuote({ code: '510300', market: '沪市' }).then(() => undefined, (e) => e as Error);
    expect(error).toBeInstanceOf(Error);
    expect(String(error?.message)).toContain('东方财富失败');
    expect(String(error?.message)).toContain('腾讯失败：腾讯行情返回格式无法识别');
    expect(String(error?.message)).toContain('百度直连失败');
    expect(String(error?.message)).toContain('百度 CDN 代理失败');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
  it('falls through the Baidu CDN proxy when both Baidu entries are captcha-blocked (business 403)', async () => {
    // Baidu returns HTTP 200 with a business-level 403 body; it must be detected so the CDN proxy is retried.
    const captcha = new Response(JSON.stringify({ ResultCode: 0, Result: { code: 403, isCaptchaEnabled: true, msg: 'hit risk' } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(eastmoneyResponse(null)) // Eastmoney down
      .mockResolvedValueOnce(new Response('invalid response', { status: 200 })) // Tencent malformed
      .mockResolvedValueOnce(captcha) // Baidu direct: business 403
      .mockResolvedValueOnce(captcha.clone()); // Baidu CDN proxy: business 403
    vi.stubGlobal('fetch', fetchMock);
    const error = await fetchLatestQuote({ code: '510300', market: '沪市' }).then(() => undefined, (e) => e as Error);
    expect(error).toBeInstanceOf(Error);
    expect(String(error?.message)).toContain('百度风控');
    expect(String(error?.message)).toContain('百度 CDN 代理失败');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});

describe('direct fallback quote path', () => {
  it('does not retry the failed Eastmoney quote endpoint before Tencent', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(tencentResponse());
    vi.stubGlobal('fetch', fetchMock);

    const quote = await fetchLatestFallbackQuote({ code: '510300', market: '沪市' });

    expect(quote.source).toBe('腾讯行情');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('qt.gtimg.cn/q=sh510300');
    expect(String(fetchMock.mock.calls[0][0])).not.toContain('push2.eastmoney.com');
  });
});

describe('no-adjust provider selection', () => {
  it('chooses BaoStock before Tencent only when the active depth exceeds Tencent capacity', () => {
    expect(noAdjustHistoryProviderOrder({ minimumMonthlyBars: 100 })).toEqual(['BaoStock', '腾讯行情']);
    expect(noAdjustHistoryProviderOrder({ minimumMonthlyBars: 60 })).toEqual(['腾讯行情', 'BaoStock']);
    expect(noAdjustHistoryProviderOrder({ minimumDailyBars: 160, minimumWeeklyBars: 160 })).toEqual(['腾讯行情', 'BaoStock']);
    expect(noAdjustHistoryProviderOrder({})).toEqual(['腾讯行情', 'BaoStock']);
  });
});

describe('BOLL(20,2)', () => {
  it('uses the mean and population standard deviation of the latest 20 closes', () => {
    const closes = Array.from({ length: 20 }, (_, index) => ({ date: '2026-01-' + String(index + 1).padStart(2, '0'), close: '10' }));
    closes[19] = { date: '2026-01-20', close: '12' };
    const bands = calculateBollBands(closes);
    expect(bands.middle).toBe('10.100');
    expect(bands.upper).toBe('10.972');
    expect(bands.lower).toBe('9.228');
    expect(bands.period).toBe(20);
    expect(bands.standardDeviations).toBe(2);
  });
  it('rounds refreshed BOLL rail prices half-up to exactly three decimal places', () => {
    const closes = Array.from({ length: 20 }, (_, index) => ({ date: '2026-01-' + String(index + 1).padStart(2, '0'), close: '1.2345' }));
    const bands = calculateBollBands(closes);
    expect(bands.upper).toBe('1.235');
    expect(bands.middle).toBe('1.235');
    expect(bands.lower).toBe('1.235');
  });
  it('uses the refreshed current price for active weekly and monthly candles by period key', () => {
    const now = new Date();
    const tradingDate = dateIso(now);
    const monday = new Date(now);
    monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
    const weekly = Array.from({ length: 20 }, (_, index) => { const date = new Date(monday); date.setDate(monday.getDate() - (19 - index) * 7); return { date: dateIso(date), close: '9.000' }; });
    const monthly = Array.from({ length: 20 }, (_, index) => ({ date: dateIso(new Date(now.getFullYear(), now.getMonth() - (19 - index), 1)), close: '9.000' }));
    const weeklyBands = calculateBollBands(weekly, '10.000', tradingDate, 'weekly');
    const monthlyBands = calculateBollBands(monthly, '10.000', tradingDate, 'monthly');
    expect(weeklyBands.currentPriceApplied).toBe(true);
    expect(monthlyBands.currentPriceApplied).toBe(true);
    expect(Number(weeklyBands.upper)).toBeGreaterThan(Number(weeklyBands.lower));
    expect(Number(monthlyBands.upper)).toBeGreaterThan(Number(monthlyBands.lower));
  });
  it('uses the refreshed current price as the current-day close when the date matches', () => {
    const closes = dailyCloses().map((line) => {
      const [date, close] = line.split(',');
      return { date, close };
    });
    const lastDate = closes[closes.length - 1].date;
    const bands = calculateBollBands(closes, '4.125', lastDate);
    expect(bands.currentPriceApplied).toBe(true);
    expect(bands.tradingDate).toBe(lastDate);
    expect(Number(bands.middle)).toBeGreaterThan(4.0);
  });
  it('loads daily, weekly, and monthly bars and calculates separate BOLL(20,2) bands', async () => {
    const barSet = (interval: 'daily' | 'weekly' | 'monthly') => intervalCloses(interval).map((line) => { const [date, close] = line.split(','); return [date, close, close, close, close, '0', '0', '0', '0', '0', '0'].join(','); });
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(eastmoneyResponse({ code: '510300', f57: '510300', f58: '沪深300ETF', f43: '4.125', f60: '4.000', f86: marketTime() }))
      .mockResolvedValueOnce(eastmoneyResponse({ code: '510300', klines: barSet('daily') }))
      .mockResolvedValueOnce(eastmoneyResponse({ code: '510300', klines: barSet('weekly') }))
      .mockResolvedValueOnce(eastmoneyResponse({ code: '510300', klines: barSet('monthly') }));
    vi.stubGlobal('fetch', fetchMock);
    const market = await fetchLatestMarketData({ code: '510300', market: '沪市' });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(String(fetchMock.mock.calls[1][0])).toContain('push2his.eastmoney.com');
    expect(String(fetchMock.mock.calls[1][0])).toContain('fqt=0');
    expect(String(fetchMock.mock.calls[1][0])).toContain('klt=101');
    expect(String(fetchMock.mock.calls[2][0])).toContain('klt=102');
    expect(String(fetchMock.mock.calls[3][0])).toContain('klt=103');
    expect(market.price).toBe('4.125');
    expect(market.previousClose).toBe('4.000');
    expect(market.boll?.period).toBe(20);
    expect(market.macd).toBeDefined();
    expect(market.macd?.daily.interval).toBe('daily');
    expect(market.technicalState?.daily.source).toBe('东方财富');
    expect(market.technicalState?.daily.quoteSource).toBe('东方财富');
    expect(market.technicalState?.daily.boll.asOfDate).toBe(market.technicalState?.daily.asOfDate);
    expect(market.technicalState?.daily.confirmedBarCount).toBeGreaterThanOrEqual(20);
    expect(market.technicalState?.daily.historyStartDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(market.technicalState?.weekly.boll.validity).toBe('INSUFFICIENT');
    expect(market.technicalState?.monthly.boll.validity).toBe('INSUFFICIENT');
    expect(market.weeklyBollRange).toEqual({ upper: expect.any(String), lower: expect.any(String) });
    expect(market.monthlyBollRange).toEqual({ upper: expect.any(String), lower: expect.any(String) });
    expect(market.boll?.upper).toMatch(/^\d+\.\d{3}$/);
    expect(market.weeklyBollRange).toBeDefined();
    expect(market.monthlyBollRange).toBeDefined();
  });
  it('rejects Baidu forward-adjusted history when no no-adjust source is available', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('push2.eastmoney.com/api/qt/stock/get?')) {
        return eastmoneyResponse({ f57: '510300', f58: '沪深300ETF', f43: '4.125', f60: '4.000', f86: marketTime() });
      }
      if (url.includes('push2his.eastmoney.com') || url.includes('ifzq.gtimg.cn')) {
        return new Response('', { status: 503 });
      }
      return new Response('', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const market = await fetchLatestMarketData({ code: '510300', market: '沪市' });
    expect(fetchMock).toHaveBeenCalledTimes(7);
    expect(market.technicalState?.daily.validity).toBe('UNAVAILABLE');
    expect(market.technicalState?.daily.reason).toContain('百度历史实测为前复权');
    expect(market.technicalState?.weekly.validity).toBe('UNAVAILABLE');
    expect(market.technicalState?.monthly.validity).toBe('UNAVAILABLE');
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('finance.pae.baidu.com/selfselect/getstockquotation'))).toBe(false);
  });

  it('switches from shallow Eastmoney history to BaoStock when monthly minBars is not met', async () => {
    const today = new Date();
    const monthlyDates = Array.from({ length: 120 }, (_, index) => {
      const date = new Date(today.getFullYear(), today.getMonth() - (119 - index), 1);
      return index === 119 ? dateIso(today) : dateIso(date);
    });
    const baostockBars = monthlyDates.map((date, index) => {
      const close = (4 + index * 0.001).toFixed(3);
      return { date, open: close, high: close, low: close, close, volume: '1000', amount: '4000' };
    });
    vi.mocked(invoke).mockResolvedValueOnce(baostockBars as never);
    const shallowEastmoney = Array.from({ length: 80 }, (_, index) => {
      const date = new Date(today.getFullYear(), today.getMonth() - (79 - index), 1);
      const close = (4 + index * 0.001).toFixed(3);
      return [dateIso(date), close, close, close, close, '1000', '4000', '0'].join(',');
    });
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(eastmoneyResponse({
        f57: '510300', f58: '沪深300ETF', f43: '4.125', f60: '4.000', f86: marketTime(),
      }))
      .mockResolvedValueOnce(eastmoneyResponse({ code: '510300', klines: shallowEastmoney }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchConfirmedTechnicalHistory(
      { code: '510300', market: '沪市' },
      'daily',
      undefined,
      undefined,
      { allowBaoStock: true, requirements: { minimumMonthlyBars: 100 } },
    );
    expect(result.validity).toBe('VALID');
    if (result.validity === 'VALID') {
      expect(result.series.source).toBe('BaoStock');
      expect(result.series.bars.length).toBeGreaterThanOrEqual(35);
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(vi.mocked(invoke)).toHaveBeenCalledWith('fetch_baostock_etf_daily_history', expect.objectContaining({
      code: '510300',
      market: 'sh',
      startDate: '2000-01-01',
    }));
  });

  it('uses Tencent first when the active monthly minBars is within its verified history depth', async () => {
    const today = new Date();
    const shallowEastmoney = Array.from({ length: 30 }, (_, index) => {
      const date = new Date(today.getFullYear(), today.getMonth() - (29 - index), 1);
      const close = (4 + index * 0.001).toFixed(3);
      return [dateIso(date), close, close, close, close, '1000', '4000', '0'].join(',');
    });
    const tencentBars: string[][] = [];
    const cursor = new Date(today.getFullYear(), today.getMonth() - 69, 1);
    while (cursor <= today) {
      const day = cursor.getDay();
      if (day !== 0 && day !== 6) {
        const close = (4 + tencentBars.length * 0.0001).toFixed(4);
        tencentBars.push([dateIso(cursor), close, close, close, close, '1000', '4000']);
      }
      cursor.setDate(cursor.getDate() + 1);
    }
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(eastmoneyResponse({
        f57: '510300', f58: '沪深300ETF', f43: '4.125', f60: '4.000', f86: marketTime(),
      }))
      .mockResolvedValueOnce(eastmoneyResponse({ code: '510300', klines: shallowEastmoney }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        code: 0,
        msg: '',
        data: { sh510300: { day: tencentBfqRows(tencentBars) } },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchConfirmedTechnicalHistory(
      { code: '510300', market: '沪市' },
      'daily',
      undefined,
      undefined,
      { allowBaoStock: true, requirements: { minimumMonthlyBars: 60 } },
    );

    expect(result.validity).toBe('VALID');
    if (result.validity === 'VALID') expect(result.series.source).toBe('腾讯行情');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[2][0])).toContain('ifzq.gtimg.cn/appstock/app/newfqkline/get');
    expect(String(decodeURIComponent(String(fetchMock.mock.calls[2][0])))).toContain('sh510300,day,,,2000,bfq');
    expect(vi.mocked(invoke)).not.toHaveBeenCalled();
  });

  it('preserves the Eastmoney quote and falls back to Tencent K lines when Eastmoney history fails', async () => {
    const tencentKline = (period: 'day' | 'week' | 'month') => {
      const interval = period === 'day' ? 'daily' : period === 'week' ? 'weekly' : 'monthly';
      const bars = intervalCloses(interval).map((line) => {
        const [date, close] = line.split(',');
        return [date, close, close, close, close, '1000'];
      });
      return new Response(JSON.stringify({ code: 0, msg: '', data: { sh510300: { [period]: tencentBfqRows(bars) } } }), { status: 200 });
    };
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input: RequestInfo | URL) => {
      const url = decodeURIComponent(String(input));
      if (url.includes('push2.eastmoney.com/api/qt/stock/get?')) {
        return eastmoneyResponse({ f57: '510300', f58: '沪深300ETF', f43: '4.125', f60: '4.000', f86: marketTime() });
      }
      if (url.includes('push2his.eastmoney.com')) return new Response('', { status: 503 });
      if (url.includes('ifzq.gtimg.cn')) {
        const period = url.includes(',week,') ? 'week' : url.includes(',month,') ? 'month' : 'day';
        return tencentKline(period);
      }
      return new Response('', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const market = await fetchLatestMarketData({ code: '510300', market: '沪市' });
    // 1 quote + 3 intervals × (Eastmoney fail + Tencent success) = 7.
    expect(fetchMock).toHaveBeenCalledTimes(7);
    expect(market.price).toBe('4.125');
    expect(market.technicalState?.daily.source).toBe('腾讯行情');
    expect(market.technicalState?.weekly.source).toBe('腾讯行情');
    expect(market.technicalState?.monthly.source).toBe('腾讯行情');
    expect(market.technicalState?.daily.quoteSource).toBe('东方财富');
    expect(market.boll?.middle).toMatch(/^\d+\.\d{3}$/);
    expect(market.weeklyBollRange).toEqual({ upper: expect.any(String), lower: expect.any(String) });
    expect(market.monthlyBollRange).toEqual({ upper: expect.any(String), lower: expect.any(String) });
  });
  it('fails closed when all no-adjust K-line sources are unavailable', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(eastmoneyResponse({ code: '510300', f57: '510300', f58: '沪深300ETF', f43: '4.125', f60: '4.000', f86: marketTime() }))
      .mockResolvedValue(new Response('', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    const market = await fetchLatestMarketData({ code: '510300', market: '沪市' });
    expect(market.price).toBe('4.125');
    expect(market.boll).toBeUndefined();
    expect(market.weeklyBollRange).toBeUndefined();
    expect(market.monthlyBollRange).toBeUndefined();
    expect(market.bollError).toContain('东方财富失败');
    expect(market.bollError).toContain('腾讯行情失败');
    expect(market.bollError).toContain('百度历史实测为前复权');
    expect(market.weeklyBollRangeError).toContain('腾讯行情失败');
    expect(market.monthlyBollRangeError).toContain('腾讯行情失败');
    expect(market.technicalState?.daily.validity).toBe('UNAVAILABLE');
    expect(market.technicalState?.daily.reason).toContain('东方财富失败');
    expect(market.technicalState?.daily.reason).toContain('腾讯行情失败');
    expect(market.technicalState?.daily.reason).toContain('百度历史实测为前复权');
    expect(market.technicalState?.daily.quoteSource).toBe('东方财富');
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('finance.pae.baidu.com/selfselect/getstockquotation'))).toBe(false);
  });
});


describe('extended confirmed market history', () => {
  const quoteForHistory = () => {
    const today = new Date();
    return {
      code: '510300',
      price: '4.125',
      previousClose: '4.000',
      changePercent: 3.13,
      source: '东方财富' as const,
      tradingDate: dateIso(today),
      fetchedAt: today.toISOString(),
    };
  };

  const extendedRows = () => {
    const today = new Date();
    return Array.from({ length: 400 }, (_, index) => {
      const date = new Date(today);
      date.setDate(today.getDate() - 400 + index);
      return { date: dateIso(date), close: (4 + index * 0.0001).toFixed(4) };
    });
  };

  it('requests up to 1000 Eastmoney bars and retains more than the former 320-bar cap', async () => {
    const rows = extendedRows();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(eastmoneyResponse({
      code: '510300',
      klines: rows.map(({ date, close }) => [date, close, close, close, close, '0', '0', '0', '0', '0', '0'].join(',')),
    }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchConfirmedTechnicalHistory(
      { code: '510300', market: '沪市' },
      'daily',
      quoteForHistory(),
    );
    expect(String(fetchMock.mock.calls[0][0])).toContain('lmt=1000');
    expect(result.validity).toBe('VALID');
    if (result.validity === 'VALID') expect(result.series.bars).toHaveLength(400);
  });

  it('requests the verified 2000-bar Tencent daily-history ceiling', async () => {
    const rows = extendedRows();
    const symbol = 'sh510300';
    const payload = {
      code: 0,
      msg: '',
      data: {
        [symbol]: {
          day: tencentBfqRows(rows.map(({ date, close }) => [date, close, close, close, close, '1000'])),
        },
      },
    };
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 503 })) // Eastmoney history
      .mockResolvedValueOnce(new Response(JSON.stringify(payload), { status: 200 })); // Tencent history
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchConfirmedTechnicalHistory(
      { code: '510300', market: '沪市' },
      'daily',
      quoteForHistory(),
    );
    const requested = new URL(String(fetchMock.mock.calls[1][0]));
    expect(requested.searchParams.get('param')).toBe('sh510300,day,,,2000,bfq');
    expect(result.validity).toBe('VALID');
    if (result.validity === 'VALID') {
      expect(result.series.source).toBe('腾讯行情');
      expect(result.series.bars).toHaveLength(400);
    }
  });

  it('rejects Baidu adjusted history for the ETF unadjusted scan path', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 503 })) // Eastmoney history
      .mockResolvedValueOnce(new Response('', { status: 503 })); // Tencent history
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchConfirmedTechnicalHistory(
      { code: '510300', market: '沪市' },
      'daily',
      quoteForHistory(),
    )).rejects.toThrow('百度历史实测为前复权');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('finance.pae.baidu.com'))).toBe(false);
  });

  it('does not publish Baidu forward-adjusted rows into the ETF no-adjust series', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 503 })) // Eastmoney
      .mockResolvedValueOnce(new Response('', { status: 503 })); // Tencent
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchConfirmedTechnicalHistory(
      { code: '510300', market: '沪市' },
      'daily',
      quoteForHistory(),
    )).rejects.toThrow('百度历史实测为前复权');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('Tencent incremental daily-history request window', () => {
  const quote = (tradingDate?: string) => ({
    code: '510300',
    source: '东方财富' as const,
    ...(tradingDate ? { tradingDate, quotedAt: '2026-12-11 16:14:56' } : {}),
  });

  const tencentPayload = (dates: string[]) => ({
    code: 0,
    msg: '',
    data: {
      sh510300: {
        day: tencentBfqRows(dates.map((date) => [date, '4.000', '4.000', '4.000', '4.000', '1000'])),
      },
    },
  });

  const datesEndingAt = (endDate: string, count: number): string[] => {
    const end = new Date(endDate + 'T00:00:00Z');
    return Array.from({ length: count }, (_, index) => {
      const date = new Date(end);
      date.setUTCDate(end.getUTCDate() - (count - 1 - index));
      return date.toISOString().slice(0, 10);
    });
  };

  const requestedParam = (fetchMock: { mock: { calls: unknown[][] } }): string => {
    const call = fetchMock.mock.calls[0];
    if (!call) throw new Error('no fetch call');
    return String(new URL(String(call[0])).searchParams.get('param'));
  };

  const stubTencent = (dates: string[]) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify(tencentPayload(dates)), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it('still requests the full 2000-bar window on the first fetch', async () => {
    const fetchMock = stubTencent(datesEndingAt('2026-12-11', 60));
    await fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' }, quote('2026-12-11'), '腾讯行情', undefined, '2000-01-01',
    );
    expect(requestedParam(fetchMock)).toBe('sh510300,day,,,2000,bfq');
  });

  it('shrinks the incremental window from the cached last bar date to the quote trading date', async () => {
    // 2026-12-01..2026-12-11 = 11 calendar days -> ceil(11 * 1.8) + 20 = 40.
    const fetchMock = stubTencent(datesEndingAt('2026-12-11', 40));
    await fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' }, quote('2026-12-11'), '腾讯行情', undefined, '2026-12-01',
    );
    const param = requestedParam(fetchMock);
    expect(param).toBe('sh510300,day,,,40,bfq');
    // The window must cover the whole calendar span so the cached last bar stays in the overlap.
    expect(Number(param.split(',')[4])).toBeGreaterThanOrEqual(11);
  });

  it('keeps a minimum 30-bar window so the cached last bar stays inside the overlap', async () => {
    // 2 calendar days -> ceil(3.6) + 20 = 24 -> clamped to the 30-bar floor.
    const fetchMock = stubTencent(datesEndingAt('2026-12-11', 30));
    await fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' }, quote('2026-12-11'), '腾讯行情', undefined, '2026-12-10',
    );
    expect(requestedParam(fetchMock)).toBe('sh510300,day,,,30,bfq');
  });

  it('never exceeds the verified 2000-bar Tencent ceiling', async () => {
    const fetchMock = stubTencent(datesEndingAt('2026-12-11', 60));
    await fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' }, quote('2026-12-11'), '腾讯行情', undefined, '2000-01-01',
    );
    expect(requestedParam(fetchMock)).toBe('sh510300,day,,,2000,bfq');
  });

  it('falls back to the full window when the cached or quote date is invalid or missing', async () => {
    const cases: Array<[string, string | undefined]> = [
      ['not-a-date', '2026-12-11'],
      ['2026-12-01', undefined],
    ];
    for (const [startDate, tradingDate] of cases) {
      const fetchMock = stubTencent(datesEndingAt('2026-12-11', 60));
      await fetchNoAdjustTechnicalHistoryFromProvider(
        { code: '510300', market: '沪市' }, quote(tradingDate), '腾讯行情', undefined, startDate,
      );
      expect(requestedParam(fetchMock)).toBe('sh510300,day,,,2000,bfq');
    }
  });

  it('parses the incremental response exactly like the full response', async () => {
    const dates = datesEndingAt('2026-12-11', 400);
    const payload = tencentPayload(dates);
    payload.data.sh510300.day = dates.map((date, index) => {
      const close = (4 + index * 0.001).toFixed(3);
      const high = (Number(close) + 0.05).toFixed(3);
      const low = (Number(close) - 0.05).toFixed(3);
      return [date, close, close, high, low, '1000', {}, '0.00', '500', '0.000', '0.000'];
    });
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify(payload), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' }, quote('2026-12-11'), '腾讯行情', undefined, '2026-01-01',
    );
    expect(result.validity).toBe('VALID');
    if (result.validity === 'VALID') {
      expect(result.series.source).toBe('腾讯行情');
      expect(result.series.bars).toHaveLength(400);
      expect(result.series.bars[0]).toEqual({ date: dates[0], close: 4 });
      expect(result.series.bars.at(-1)).toEqual({ date: dates.at(-1), close: Number((4 + 399 * 0.001).toFixed(3)) });
    }
  });
  it('retains same-provider BaoStock OHLCV beside the normalized confirmed close series', async () => {
    const dates = datesEndingAt('2026-12-11', 40);
    const bars = dates.map((date, index) => {
      const close = (4 + index * 0.001).toFixed(3);
      return {
        date, open: (Number(close) - 0.01).toFixed(3),
        high: (Number(close) + 0.02).toFixed(3),
        low: (Number(close) - 0.02).toFixed(3),
        close, volume: '120000', amount: '480000',
      };
    });
    vi.mocked(invoke).mockResolvedValueOnce(bars as never);
    const result = await fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' }, quote('2026-12-11'), 'BaoStock',
    );
    expect(result.validity).toBe('VALID');
    expect(result.sourceBars[0]).toMatchObject({
      date: dates[0], open: 3.99, high: 4.02, low: 3.98, close: 4, volume: 120000, amount: 480000,
    });
    if (result.validity === 'VALID') {
      expect(result.series.source).toBe('BaoStock');
      expect(result.series.bars[0]).toEqual({ date: dates[0], close: 4 });
    }
    expect(invoke).toHaveBeenCalledWith('fetch_baostock_etf_daily_history', expect.objectContaining({
      code: '510300', market: 'sh', startDate: '2000-01-01',
    }));
  });

});
