import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_FUND_PRODUCT_CONCURRENCY,
  eastmoneyTimestampToDate,
  extractJsVariable,
  fetchFundProductProfile,
  fetchFundProductProfiles,
  parseCumulativeNavSeries,
  parseFeeRatesHtml,
  parseFundProductProfile,
  parseScaleHistory,
  parseTotalReturnSeries,
  type FundProductParseInput,
} from './fund-product-source';
import type { fetchWithTauriTransport } from './eastmoney-request';

const FIXTURE_DIR = new URL('./__fixtures__/p9-product-compare/', import.meta.url);

function fixture(name: string): string {
  return readFileSync(new URL(name, FIXTURE_DIR), 'utf8');
}

const PINGZHONG_510300 = fixture('510300.pingzhong.trimmed.js');
const PINGZHONG_159915 = fixture('159915.pingzhong.trimmed.js');
const PINGZHONG_510500 = fixture('510500.pingzhong.trimmed.js');
const FEE_510300 = fixture('510300.jjfl.trimmed.html');
const FEE_159915 = fixture('159915.jjfl.trimmed.html');
const FEE_510500 = fixture('510500.jjfl.trimmed.html');
const FEE_511990 = fixture('511990.jjfl.trimmed.html');
const PINGZHONG_511990 = fixture('511990.pingzhong.trimmed.js');
const PINGZHONG_511660 = fixture('511660.pingzhong.trimmed.js');
const FEE_511660 = fixture('511660.jjfl.trimmed.html');

const FIXED_NOW = (): Date => new Date('2026-12-29T16:00:00.000Z');

function parseInput(overrides: Partial<FundProductParseInput> = {}): FundProductParseInput {
  return {
    code: '510300',
    pingzhongJs: PINGZHONG_510300,
    feeHtml: FEE_510300,
    fetchedAt: '2026-12-29T16:00:00.000Z',
    profileUrl: 'https://fund.eastmoney.com/pingzhongdata/510300.js',
    feeUrl: 'https://fundf10.eastmoney.com/jjfl_510300.html',
    ...overrides,
  };
}

type FetchLike = typeof fetchWithTauriTransport;

describe('P9 基金产品资料源：JS/HTML 解析', () => {
  it('extractJsVariable：处理注释、字符串内分号、嵌套括号与异常边界', () => {
    const source = [
      'var comment = "a;b";/*单位净值走势*/var Data_netWorthTrend = [{"x":1,"unitMoney":"分红;测试"}];',
      '/*累计*/var Data_ACWorthTrend = [[1,2.5]];',
      'var fS_name = "沪深300ETF";',
    ].join('\n');
    expect(extractJsVariable(source, 'fS_name')).toBe('"沪深300ETF"');
    expect(extractJsVariable(source, 'Data_ACWorthTrend')).toBe('[[1,2.5]]');
    expect(JSON.parse(extractJsVariable(source, 'Data_netWorthTrend')!)).toEqual([
      { x: 1, unitMoney: '分红;测试' },
    ]);
    expect(extractJsVariable(source, 'missing')).toBeUndefined();
    expect(extractJsVariable('var broken = [1, 2', 'broken')).toBeUndefined();
  });

  it('eastmoneyTimestampToDate：按北京时间 UTC+8 转交易日期', () => {
    expect(eastmoneyTimestampToDate(1336060800000)).toBe('2012-05-04');
    expect(eastmoneyTimestampToDate(1798473600000)).toBe('2026-12-29');
    expect(eastmoneyTimestampToDate(0)).toBeUndefined();
    expect(eastmoneyTimestampToDate(Number.NaN)).toBeUndefined();
    expect(eastmoneyTimestampToDate(1.5)).toBeUndefined();
  });

  it('parseTotalReturnSeries：真实精简 fixture 复利 equityReturn，日期升序', () => {
    const series = parseTotalReturnSeries(PINGZHONG_510300)!;
    expect(series).toHaveLength(24);
    expect(series[0]).toEqual({ date: '2026-11-26', value: 1 });
    expect(series[23].date).toBe('2026-12-29');
    // 复利 23 个 equityReturn；最后一个 equityReturn=0.31 → 1.0040026778
    expect(series[23].value).toBeCloseTo(1.0040026778, 9);
    expect(series.every((p) => p.value > 0)).toBe(true);
  });

  it('parseTotalReturnSeries：使用 equityReturn 而非单位净值 y（拆分/分红日不误算）', () => {
    const source = [
      'var Data_netWorthTrend = [',
      '{"x":1336060800000,"y":1.007,"equityReturn":0,"unitMoney":""},',
      '{"x":1336665600000,"y":2.637,"equityReturn":-2.8606,"unitMoney":"拆分：每份基金份额折算份"},',
      '{"x":1337270400000,"y":2.574,"equityReturn":-2.3891,"unitMoney":""}',
      '];',
    ].join('');
    const series = parseTotalReturnSeries(source)!;
    expect(series[0]).toEqual({ date: '2012-05-04', value: 1 });
    expect(series[1].date).toBe('2012-05-11');
    expect(series[1].value).toBeCloseTo(1 - 0.028606, 12);
    expect(series[2].value).toBeCloseTo((1 - 0.028606) * (1 - 0.023891), 12);
  });

  it('parseCumulativeNavSeries：累计净值序列，与复利总收益不同口径', () => {
    const series = parseCumulativeNavSeries(PINGZHONG_510300)!;
    expect(series).toHaveLength(24);
    expect(series[0].date).toBe('2026-11-26');
    expect(series[23]).toEqual({ date: '2026-12-29', value: 1.8063 });
  });

  it('parseScaleHistory：真实规模历史（亿元，季末日期），最新一期 1068.79', () => {
    const history = parseScaleHistory(PINGZHONG_510300)!;
    expect(history.map((p) => p.date)).toEqual([
      '2025-09-30',
      '2025-12-31',
      '2026-03-31',
      '2026-06-30',
      '2026-09-30',
    ]);
    expect(history[history.length - 1]).toEqual({ date: '2026-09-30', scaleYi: 1068.79 });
  });

  it('parseFeeRatesHtml：真实费率页解析，未披露销售服务费为 undefined，披露 0.00% 为 0', () => {
    expect(parseFeeRatesHtml(FEE_510300)).toEqual({
      managementPercentPerYear: 0.15,
      custodianPercentPerYear: 0.05,
    });
    expect(parseFeeRatesHtml(FEE_511990)).toEqual({
      managementPercentPerYear: 0.35,
      custodianPercentPerYear: 0.09,
      salesServicePercentPerYear: 0,
    });
    expect(parseFeeRatesHtml('<html><body>无表格</body></html>')).toEqual({});
    expect(parseFeeRatesHtml('<td>管理费率</td><td>--</td>')).toEqual({});
    expect(parseFeeRatesHtml('<table><tr><td>管理费率</td></tr></table>')).toEqual({});
  });

  it('坏数据：缺字段、非法 JSON、重复日期、非法值 → undefined', () => {
    expect(parseTotalReturnSeries('var fS_name = "x";')).toBeUndefined();
    expect(parseTotalReturnSeries('var Data_netWorthTrend = [{bad json];')).toBeUndefined();
    expect(parseTotalReturnSeries('var Data_netWorthTrend = [{"x":1336060800000,"equityReturn":0}];')).toBeUndefined();
    expect(parseTotalReturnSeries([
      'var Data_netWorthTrend = [',
      '{"x":1336060800000,"equityReturn":0},{"x":1336060800000,"equityReturn":1}];',
    ].join(''))).toBeUndefined();
    expect(parseTotalReturnSeries([
      'var Data_netWorthTrend = [',
      '{"x":1336060800000,"equityReturn":0},{"x":1336147200000,"equityReturn":-101}];',
    ].join(''))).toBeUndefined();
    expect(parseTotalReturnSeries([
      'var Data_netWorthTrend = [',
      '{"x":1336060800000,"equityReturn":0},{"x":1336147200000,"equityReturn":null}];',
    ].join(''))).toBeUndefined();

    expect(parseCumulativeNavSeries('var Data_ACWorthTrend = [[1336060800000,0]];')).toBeUndefined();
    expect(parseCumulativeNavSeries('var Data_ACWorthTrend = [[1336060800000,1],[1336060800000,1.1]];')).toBeUndefined();

    expect(parseScaleHistory('var Data_fluctuationScale = {"categories":["2026-09-30"],"series":[]};')).toBeUndefined();
    expect(parseScaleHistory('var Data_fluctuationScale = {"categories":["2026-9-30"],"series":[{"y":10}]};')).toBeUndefined();
    expect(parseScaleHistory('var Data_fluctuationScale = {"categories":["2026-09-30"],"series":[{"y":0}]};')).toBeUndefined();
    expect(parseScaleHistory('var Data_fluctuationScale = {"categories":["2026-09-30"],"series":[{"y":10}]};')![0]).toEqual({
      date: '2026-09-30',
      scaleYi: 10,
    });
    expect(parseScaleHistory([
      'var Data_fluctuationScale = {"categories":["2026-06-30","2026-09-30"],',
      '"series":[{"y":10},{"y":-1}]};',
    ].join(''))).toBeUndefined();
  });

  it('parseFundProductProfile：组装不可变 profile，缺失字段显式 MISSING', () => {
    const profile = parseFundProductProfile(parseInput());
    expect(profile.code).toBe('510300');
    expect(profile.name).toBe('沪深300ETF华泰柏瑞');
    expect(profile.fees).toEqual({
      managementPercentPerYear: 0.15,
      custodianPercentPerYear: 0.05,
    });
    expect(profile.latestScale).toEqual({ date: '2026-09-30', scaleYi: 1068.79 });
    expect(profile.scaleHistory).toHaveLength(5);
    expect(profile.totalReturnBasis).toBe('equityReturn-compounded');
    expect(profile.totalReturnSeries).toHaveLength(24);
    expect(profile.cumulativeNavSeries).toHaveLength(24);
    expect(profile.missing).toContainEqual({
      field: 'fees.salesServicePercentPerYear',
      status: 'MISSING',
      reason: '费率页已读取但未披露销售服务费率（运作费用表格无“销售服务费率”行）',
    });
    expect(profile.feeEvidence).toHaveLength(3);
    expect(profile.feeEvidence).toContainEqual({
      field: 'salesServicePercentPerYear',
      label: '销售服务费率',
      status: 'absent',
      unit: '%（每年）',
      sourceUrl: 'https://fundf10.eastmoney.com/jjfl_510300.html',
      fetchedAt: '2026-12-29T16:00:00.000Z',
      sourceEvidence: '运作费用表格无“销售服务费率”行',
    });
    expect(profile.feeEvidence).toContainEqual({
      field: 'managementPercentPerYear',
      label: '管理费率',
      status: 'disclosed',
      percentPerYear: 0.15,
      unit: '%（每年）',
      sourceUrl: 'https://fundf10.eastmoney.com/jjfl_510300.html',
      fetchedAt: '2026-12-29T16:00:00.000Z',
      sourceEvidence: '0.15%（每年）',
    });
    expect(Object.isFrozen(profile.feeEvidence)).toBe(true);
    expect(Object.isFrozen(profile.feeEvidence![0])).toBe(true);
    expect(profile.missing.some((m) => m.field === 'totalReturnSeries')).toBe(false);
    expect(Object.isFrozen(profile)).toBe(true);
    expect(Object.isFrozen(profile.fees)).toBe(true);
    expect(Object.isFrozen(profile.totalReturnSeries)).toBe(true);
    expect(Object.isFrozen(profile.totalReturnSeries![0])).toBe(true);
  });

  it('parseFundProductProfile：缺名称/代码不一致/非法代码抛错；费率页失败降级为 fees MISSING', () => {
    expect(() => parseFundProductProfile(parseInput({ code: '51030' }))).toThrow(/非法基金代码/);
    expect(() => parseFundProductProfile(parseInput({ code: '159915' }))).toThrow(/代码不一致/);
    expect(() => parseFundProductProfile(parseInput({
      pingzhongJs: 'var fS_code = "510300";',
    }))).toThrow(/缺少 fS_name/);

    const noFees = parseFundProductProfile(parseInput({
      feeHtml: undefined,
      feeError: '基金费率(jjfl) HTTP 500',
    }));
    expect(noFees.fees).toEqual({});
    expect(noFees.missing).toEqual([
      { field: 'fees.managementPercentPerYear', status: 'MISSING', reason: '费率页抓取失败：基金费率(jjfl) HTTP 500' },
      { field: 'fees.custodianPercentPerYear', status: 'MISSING', reason: '费率页抓取失败：基金费率(jjfl) HTTP 500' },
      { field: 'fees.salesServicePercentPerYear', status: 'MISSING', reason: '费率页抓取失败：基金费率(jjfl) HTTP 500' },
    ]);
    expect(noFees.feeEvidence!.every((entry) => entry.status === 'fetch_error')).toBe(true);
    expect(noFees.feeEvidence![2]).toMatchObject({
      field: 'salesServicePercentPerYear',
      sourceUrl: 'https://fundf10.eastmoney.com/jjfl_510300.html',
      sourceEvidence: '基金费率(jjfl) HTTP 500',
    });
  });

  it('真实 511660/511990：非零与 0.00% 销售服务费率均明确披露（disclosed，含单位与来源证据）', () => {
    const profile511990 = parseFundProductProfile(parseInput({
      code: '511990',
      pingzhongJs: PINGZHONG_511990,
      feeHtml: FEE_511990,
      profileUrl: 'https://fund.eastmoney.com/pingzhongdata/511990.js',
      feeUrl: 'https://fundf10.eastmoney.com/jjfl_511990.html',
    }));
    expect(profile511990.fees).toEqual({
      managementPercentPerYear: 0.35,
      custodianPercentPerYear: 0.09,
      salesServicePercentPerYear: 0,
    });
    expect(profile511990.missing.some((m) => m.field.startsWith('fees.'))).toBe(false);
    expect(profile511990.feeEvidence).toContainEqual({
      field: 'salesServicePercentPerYear',
      label: '销售服务费率',
      status: 'disclosed',
      percentPerYear: 0,
      unit: '%（每年）',
      sourceUrl: 'https://fundf10.eastmoney.com/jjfl_511990.html',
      fetchedAt: '2026-12-29T16:00:00.000Z',
      sourceEvidence: '0.00%（每年）',
    });

    expect(parseFeeRatesHtml(FEE_511660)).toEqual({
      managementPercentPerYear: 0.25,
      custodianPercentPerYear: 0.08,
      salesServicePercentPerYear: 0.25,
    });
    const profile511660 = parseFundProductProfile(parseInput({
      code: '511660',
      pingzhongJs: PINGZHONG_511660,
      feeHtml: FEE_511660,
      profileUrl: 'https://fund.eastmoney.com/pingzhongdata/511660.js',
      feeUrl: 'https://fundf10.eastmoney.com/jjfl_511660.html',
    }));
    expect(profile511660.fees.salesServicePercentPerYear).toBe(0.25);
    expect(profile511660.missing.some((m) => m.field.startsWith('fees.'))).toBe(false);
    expect(profile511660.feeEvidence).toContainEqual({
      field: 'salesServicePercentPerYear',
      label: '销售服务费率',
      status: 'disclosed',
      percentPerYear: 0.25,
      unit: '%（每年）',
      sourceUrl: 'https://fundf10.eastmoney.com/jjfl_511660.html',
      fetchedAt: '2026-12-29T16:00:00.000Z',
      sourceEvidence: '0.25%（每年）',
    });
  });

  it('费率缺失原因区分：未披露(absent) / 格式无法解析(parse_error) / 抓取失败(fetch_error)', () => {
    const absent = parseFundProductProfile(parseInput());
    expect(absent.feeEvidence!.find((e) => e.field === 'salesServicePercentPerYear')?.status).toBe('absent');
    expect(absent.missing.find((m) => m.field === 'fees.salesServicePercentPerYear')?.reason)
      .toBe('费率页已读取但未披露销售服务费率（运作费用表格无“销售服务费率”行）');

    const badCellHtml = [
      '<div class="box"><div class="boxitem w790"><h4 class="t"><label class="left">运作费用</label></h4>',
      '<table class="w770 comm jjfl"><tbody><tr>',
      '<td class="th w110">管理费率</td><td class="w135">0.15%（每年）</td>',
      '<td class="th w110">托管费率</td><td class="w135">0.05%（每年）</td>',
      '<td class="th w110">销售服务费率</td><td class="w135">--</td>',
      '</tr></tbody></table></div></div>',
    ].join('');
    const parseError = parseFundProductProfile(parseInput({ feeHtml: badCellHtml }));
    expect(parseError.fees).toEqual({ managementPercentPerYear: 0.15, custodianPercentPerYear: 0.05 });
    expect(parseError.feeEvidence!.find((e) => e.field === 'salesServicePercentPerYear')).toMatchObject({
      status: 'parse_error',
      sourceEvidence: '--',
    });
    expect(parseError.missing.find((m) => m.field === 'fees.salesServicePercentPerYear')?.reason)
      .toBe('费率页已读取但销售服务费率格式无法解析（原始内容：--）');

    const noTable = parseFundProductProfile(parseInput({ feeHtml: '<html><body>系统维护中</body></html>' }));
    expect(noTable.fees).toEqual({});
    expect(noTable.feeEvidence!.every((e) => e.status === 'parse_error' && e.sourceEvidence === '页面未找到“运作费用”表格')).toBe(true);
    expect(noTable.missing.find((m) => m.field === 'fees.salesServicePercentPerYear')?.reason)
      .toContain('格式无法解析');

    const fetchError = parseFundProductProfile(parseInput({ feeHtml: undefined, feeError: '基金费率(jjfl) HTTP 500' }));
    expect(fetchError.feeEvidence!.every((e) => e.status === 'fetch_error')).toBe(true);
    expect(fetchError.missing.find((m) => m.field === 'fees.salesServicePercentPerYear')?.reason)
      .toBe('费率页抓取失败：基金费率(jjfl) HTTP 500');

    // 三种原因文案互不相同
    const reasons = new Set([
      absent.missing.find((m) => m.field === 'fees.salesServicePercentPerYear')!.reason,
      parseError.missing.find((m) => m.field === 'fees.salesServicePercentPerYear')!.reason,
      fetchError.missing.find((m) => m.field === 'fees.salesServicePercentPerYear')!.reason,
    ]);
    expect(reasons.size).toBe(3);
  });
});

describe('P9 基金产品资料源：抓取、隔离、Abort', () => {
  it('fetchFundProductProfile：走注入 fetchImpl，解析真实 fixtures 与来源元数据', async () => {
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      calls.push(url);
      if (url.includes('pingzhongdata')) {
        return new Response(PINGZHONG_510300, { status: 200, headers: { 'content-type': 'application/javascript; charset=utf-8' } });
      }
      return new Response(FEE_510300, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
    };
    const profile = await fetchFundProductProfile('510300', { fetchImpl, now: FIXED_NOW });
    expect(calls.sort()).toEqual([
      'https://fund.eastmoney.com/pingzhongdata/510300.js',
      'https://fundf10.eastmoney.com/jjfl_510300.html',
    ]);
    expect(profile.name).toBe('沪深300ETF华泰柏瑞');
    expect(profile.fetchedAt).toBe('2026-12-29T16:00:00.000Z');
    expect(profile.sources).toEqual({
      profileUrl: 'https://fund.eastmoney.com/pingzhongdata/510300.js',
      feeUrl: 'https://fundf10.eastmoney.com/jjfl_510300.html',
    });
  });

  it('非法代码在发起请求前抛错', async () => {
    const fetchImpl = vi.fn<FetchLike>();
    await expect(fetchFundProductProfile('51030A', { fetchImpl })).rejects.toThrow(/非法基金代码/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('资料页 HTTP 错误 → 明确报错；费率页 HTTP 错误 → 降级保留产品资料', async () => {
    const profileFail: FetchLike = async (input) => {
      const url = String(input);
      return url.includes('pingzhongdata')
        ? new Response('boom', { status: 500 })
        : new Response(FEE_510300, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
    };
    await expect(fetchFundProductProfile('510300', { fetchImpl: profileFail }))
      .rejects.toThrow(/基金 510300 资料抓取失败：.*HTTP 500/);

    const feeFail: FetchLike = async (input) => {
      const url = String(input);
      return url.includes('pingzhongdata')
        ? new Response(PINGZHONG_510300, { status: 200 })
        : new Response('missing', { status: 404 });
    };
    const profile = await fetchFundProductProfile('510300', { fetchImpl: feeFail, now: FIXED_NOW });
    expect(profile.totalReturnSeries).toHaveLength(24);
    expect(profile.fees).toEqual({});
    expect(profile.missing.find((m) => m.field === 'fees.managementPercentPerYear')?.reason).toContain('HTTP 404');
  });

  it('响应代码与请求不一致 → 抛错', async () => {
    const fetchImpl: FetchLike = async (input) => {
      const url = String(input);
      return url.includes('pingzhongdata')
        ? new Response(PINGZHONG_510300, { status: 200 })
        : new Response(FEE_510300, { status: 200 });
    };
    await expect(fetchFundProductProfile('159915', { fetchImpl })).rejects.toThrow(/代码不一致/);
  });

  it('网络错误 → 清晰错误信息', async () => {
    const fetchImpl: FetchLike = async () => { throw new TypeError('network down'); };
    await expect(fetchFundProductProfile('510300', { fetchImpl })).rejects.toThrow(/资料抓取失败.*network down/);
  });

  it('已取消的 AbortSignal 不发起请求；请求中 abort 立即拒绝 AbortError', async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const spy = vi.fn<FetchLike>();
    await expect(fetchFundProductProfile('510300', { fetchImpl: spy, signal: preAborted.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(spy).not.toHaveBeenCalled();

    const controller = new AbortController();
    const hanging: FetchLike = (_input, init) => new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) return;
      if (signal.aborted) { reject(signal.reason); return; }
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    const pending = fetchFundProductProfile('510300', { fetchImpl: hanging, signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('超时 → 拒绝 TimeoutError', async () => {
    const hanging: FetchLike = (_input, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    });
    await expect(fetchFundProductProfile('510300', { fetchImpl: hanging, timeoutMs: 10 }))
      .rejects.toMatchObject({ name: 'TimeoutError' });
  });

  it('批量抓取：去重、有界并发、保持输入顺序、单只失败隔离', async () => {
    expect(DEFAULT_FUND_PRODUCT_CONCURRENCY).toBe(4);
    const callsByCode = new Map<string, number>();
    let active = 0;
    let maxActive = 0;
    const activeCodes = new Set<string>();
    let maxActiveCodes = 0;
    const fetchImpl: FetchLike = async (input) => {
      const url = String(input);
      const match = /(?:pingzhongdata\/|jjfl_)(\d{6})/.exec(url);
      const code = match?.[1] ?? 'unknown';
      callsByCode.set(code, (callsByCode.get(code) ?? 0) + 1);
      active += 1;
      activeCodes.add(code);
      maxActive = Math.max(maxActive, active);
      maxActiveCodes = Math.max(maxActiveCodes, activeCodes.size);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      activeCodes.delete(code);
      if (code === '510500') return new Response('boom', { status: 500 });
      if (url.includes('pingzhongdata')) {
        return new Response(code === '510300' ? PINGZHONG_510300 : PINGZHONG_159915, { status: 200 });
      }
      return new Response(code === '510300' ? FEE_510300 : FEE_159915, { status: 200 });
    };

    const results = await fetchFundProductProfiles(
      ['510300', 'BAD', '510500', '159915', '510300'],
      { fetchImpl, concurrency: 2, now: FIXED_NOW },
    );

    expect([...results.keys()]).toEqual(['510300', 'BAD', '510500', '159915']);
    // 并发以“产品”为单位有界（每只产品并发拉取资料页+费率页 2 个请求）
    expect(maxActiveCodes).toBeLessThanOrEqual(2);
    expect(maxActive).toBeLessThanOrEqual(4);
    expect(callsByCode.get('510300')).toBe(2);
    expect(callsByCode.get('159915')).toBe(2);
    expect(callsByCode.has('BAD')).toBe(false);

    const ok510300 = results.get('510300')!;
    expect(ok510300.ok).toBe(true);
    if (ok510300.ok) {
      expect(ok510300.profile.name).toBe('沪深300ETF华泰柏瑞');
      expect(ok510300.profile.fetchedAt).toBe('2026-12-29T16:00:00.000Z');
    }
    const bad = results.get('BAD')!;
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toMatch(/非法基金代码/);
    const failed = results.get('510500')!;
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error).toMatch(/HTTP 500/);
    const ok159915 = results.get('159915')!;
    expect(ok159915.ok).toBe(true);
    if (ok159915.ok) expect(ok159915.profile.fees).toEqual({
      managementPercentPerYear: 0.15,
      custodianPercentPerYear: 0.05,
    });

    // 510500 / 159915 fixtures 均真实可解析（与 510300 独立）
    expect(parseTotalReturnSeries(PINGZHONG_159915)).toHaveLength(24);
    expect(parseTotalReturnSeries(PINGZHONG_510500)).toHaveLength(24);
    expect(parseFeeRatesHtml(FEE_159915).managementPercentPerYear).toBe(0.15);
    expect(parseFeeRatesHtml(FEE_510500).custodianPercentPerYear).toBe(0.05);
  });
});
