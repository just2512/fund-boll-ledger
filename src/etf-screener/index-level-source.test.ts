import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  INDEX_RETURN_TYPES,
  VERIFIED_INDEX_MAPPINGS,
  fetchIndexLevels,
  parseCsindexIndexPerf,
  parseEastmoneyIndexKlines,
  parseTencentIndexKlines,
  resolveIndexTarget,
  type IndexLevelFetch,
  type IndexLevelRequest,
} from './index-level-source';
import { alignActiveReturns, type LevelPoint } from './product-compare';
import { parseFundProductProfile } from './fund-product-source';

const INDEX_FIXTURE_DIR = new URL('./__fixtures__/p9-index-levels/', import.meta.url);
const PRODUCT_FIXTURE_DIR = new URL('./__fixtures__/p9-product-compare/', import.meta.url);
const indexFixtureText = (name: string): string => readFileSync(new URL(name, INDEX_FIXTURE_DIR), 'utf8');
const indexFixtureJson = (name: string): unknown => JSON.parse(indexFixtureText(name)) as unknown;
const productFixtureText = (name: string): string => readFileSync(new URL(name, PRODUCT_FIXTURE_DIR), 'utf8');

const PROFILE_510300 = parseFundProductProfile({
  code: '510300',
  pingzhongJs: productFixtureText('510300.pingzhong.trimmed.js'),
  feeHtml: productFixtureText('510300.jjfl.trimmed.html'),
  fetchedAt: '2026-12-29T16:00:00.000Z',
  profileUrl: 'https://fund.eastmoney.com/pingzhongdata/510300.js',
  feeUrl: 'https://fundf10.eastmoney.com/jjfl_510300.html',
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const CSINDEX_000300 = {
  code: '200',
  msg: 'Success',
  data: [
    { tradeDate: '20261126', indexCode: '000300', close: 3900.55 },
    { tradeDate: '20261127', indexCode: '000300', close: 4063.06 },
  ],
};

const CSINDEX_H00300 = {
  code: '200',
  msg: 'Success',
  data: [
    { tradeDate: '20261126', indexCode: 'H00300', close: 6100.1 },
    { tradeDate: '20261127', indexCode: 'H00300', close: 6120.2 },
  ],
};

const PRICE_REQUEST: IndexLevelRequest = { indexProvider: 'CSI', indexCode: '000300', returnType: 'price_return' };

describe('P9 指数水平源：代码 / market / secid / 口径映射', () => {
  it('仅暴露已核实映射；000300=CSI/沪、399006=CNI/深，H/N 由中证官方清单核验', () => {
    expect(VERIFIED_INDEX_MAPPINGS.map((m) => `${m.indexProvider}/${m.indexCode}`)).toEqual([
      'CSI/000300',
      'CNI/399006',
    ]);
    const price = resolveIndexTarget(PRICE_REQUEST);
    expect(price.ok).toBe(true);
    if (!price.ok) return;
    expect(price.target.seriesCode).toBe('000300');
    expect(price.target.sources.map((s) => s.sourceId)).toEqual(['eastmoney', 'tencent', 'csindex']);
    expect(new URL(price.target.sources[0].url).searchParams.get('secid')).toBe('1.000300');
    expect(price.target.sources[1].url).toContain('param=sh000300,day');
    expect(new URL(price.target.sources[2].url).searchParams.get('indexCode')).toBe('000300');

    const sz = resolveIndexTarget({ indexProvider: 'CNI', indexCode: '399006', returnType: 'price_return' });
    expect(sz.ok).toBe(true);
    if (!sz.ok) return;
    expect(sz.target.seriesCode).toBe('399006');
    expect(sz.target.sources.map((s) => s.sourceId)).toEqual(['eastmoney', 'tencent']);
    expect(new URL(sz.target.sources[0].url).searchParams.get('secid')).toBe('0.399006');
    expect(sz.target.sources[1].url).toContain('param=sz399006,day');
  });

  it('total_return / net_total_return 使用已核实总收益代码且只用核实来源，不回退价格指数', () => {
    const total = resolveIndexTarget({ indexProvider: 'CSI', indexCode: '000300', returnType: 'total_return' });
    expect(total.ok).toBe(true);
    if (!total.ok) return;
    expect(total.target.seriesCode).toBe('H00300');
    expect(total.target.sources.map((s) => s.sourceId)).toEqual(['csindex']);
    expect(new URL(total.target.sources[0].url).searchParams.get('indexCode')).toBe('H00300');

    const net = resolveIndexTarget({ indexProvider: 'CSI', indexCode: '000300', returnType: 'net_total_return' });
    expect(net.ok).toBe(true);
    if (!net.ok) return;
    expect(net.target.seriesCode).toBe('N00300');
    expect(net.target.sources.map((s) => s.sourceId)).toEqual(['csindex']);

    const unsupported = resolveIndexTarget({ indexProvider: 'CNI', indexCode: '399006', returnType: 'total_return' });
    expect(unsupported.ok).toBe(false);
    if (unsupported.ok) return;
    expect(unsupported.error).toContain('不把价格指数冒充总收益指数');
    const unsupportedNet = resolveIndexTarget({ indexProvider: 'CNI', indexCode: '399006', returnType: 'net_total_return' });
    expect(unsupportedNet.ok).toBe(false);
  });

  it('未核实代码 / 机构不匹配 / 非法代码 / 非法口径 → 显式失败，不猜 secid', () => {
    const unsupported: IndexLevelRequest[] = [
      { indexProvider: 'CSI', indexCode: '000905', returnType: 'price_return' },
      { indexProvider: 'CNI', indexCode: '000300', returnType: 'price_return' },
    ];
    for (const request of unsupported) {
      const result = resolveIndexTarget(request);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('未核实');
    }
    expect(resolveIndexTarget({ indexProvider: 'CNI', indexCode: '399006', returnType: 'price_return' }).ok).toBe(true);
    const badCode = resolveIndexTarget({ indexProvider: 'CSI', indexCode: '1.000300', returnType: 'price_return' });
    expect(badCode.ok).toBe(false);
    if (!badCode.ok) expect(badCode.error).toContain('非法指数代码');
    const badBasis = resolveIndexTarget({
      indexProvider: 'CSI',
      indexCode: '000300',
      returnType: 'unknown' as unknown as IndexLevelRequest['returnType'],
    });
    expect(badBasis.ok).toBe(false);
    if (!badBasis.ok) expect(badBasis.error).toContain('非法指数收益口径');
    const emptyProvider = resolveIndexTarget({ indexProvider: ' ', indexCode: '000300', returnType: 'price_return' });
    expect(emptyProvider.ok).toBe(false);
    expect(INDEX_RETURN_TYPES).toEqual(['price_return', 'total_return', 'net_total_return']);
  });
});

describe('P9 指数水平源：真实 fixture 与严格解析', () => {
  it('真实腾讯日线 fixture：000300 / 399006 日期严格升序、无重复、正数收盘', () => {
    const csi = parseTencentIndexKlines(indexFixtureJson('000300.day.json'), 'sh000300');
    expect(csi).toHaveLength(24);
    expect(csi[0]).toEqual({ date: '2026-11-26', value: 3900.55 });
    expect(csi[csi.length - 1]).toEqual({ date: '2026-12-29', value: 3912.01 });
    for (let i = 1; i < csi.length; i += 1) {
      expect(csi[i].date > csi[i - 1].date).toBe(true);
      expect(csi[i].value).toBeGreaterThan(0);
    }

    const cni = parseTencentIndexKlines(indexFixtureJson('399006.day.json'), 'sz399006');
    expect(cni).toHaveLength(24);
    expect(cni[0]).toEqual({ date: '2026-11-26', value: 2189.82 });
    expect(cni[cni.length - 1]).toEqual({ date: '2026-12-29', value: 2199.48 });
  });

  it('东方财富 klines 解析 f51 date / f53 close；代码不一致或坏数据整条失败', () => {
    const payload = {
      rc: 0,
      data: {
        code: '000300',
        klines: [
          '2026-11-26,3918.02,3900.55,3922.29,3877.82,159947235.00,1.0',
          '2026-11-27,3909.08,4063.06,4067.01,3883.80,256763815.00,2.0',
        ],
      },
    };
    expect(parseEastmoneyIndexKlines(payload, '000300')).toEqual([
      { date: '2026-11-26', value: 3900.55 },
      { date: '2026-11-27', value: 4063.06 },
    ]);
    expect(() => parseEastmoneyIndexKlines(payload, '399006')).toThrow(/代码不一致/);
    expect(() => parseEastmoneyIndexKlines({
      rc: 0,
      data: { code: '000300', klines: ['2026-11-27,1,2,3,4,5,6', '2026-11-26,1,2,3,4,5,6'] },
    }, '000300')).toThrow(/非严格升序/);
    expect(() => parseEastmoneyIndexKlines({
      rc: 0,
      data: { code: '000300', klines: ['2026-11-26,1,2,3,4,5,6', '2026-11-26,1,3,3,4,5,6'] },
    }, '000300')).toThrow(/日期重复/);
    expect(() => parseEastmoneyIndexKlines({
      rc: 0,
      data: { code: '000300', klines: ['2026-11-26,1,0,3,4,5,6', '2026-11-27,1,2,3,4,5,6'] },
    }, '000300')).toThrow(/收盘价非法/);
  });

  it('中证指数 index-perf 解析 YYYYMMDD → YYYY-MM-DD；坏数据失败', () => {
    expect(parseCsindexIndexPerf(CSINDEX_H00300, 'H00300')).toEqual([
      { date: '2026-11-26', value: 6100.1 },
      { date: '2026-11-27', value: 6120.2 },
    ]);
    expect(() => parseCsindexIndexPerf(CSINDEX_H00300, '000300')).toThrow(/代码不一致/);
    expect(() => parseCsindexIndexPerf({ code: '500', msg: 'err', data: [] }, '000300')).toThrow(/code=500/);
    expect(() => parseCsindexIndexPerf({
      code: '200',
      data: [{ tradeDate: '2026-11-26', indexCode: '000300', close: 1 }],
    }, '000300')).toThrow(/tradeDate/);
    expect(() => parseCsindexIndexPerf({
      code: '200',
      data: [
        { tradeDate: '20261126', indexCode: '000300', close: 1 },
        { tradeDate: '20261126', indexCode: '000300', close: 1 },
      ],
    }, '000300')).toThrow(/日期重复/);
  });

  it('真实 index fixture 与 510300 复权总收益序列按日期对齐（不填零）', () => {
    const index = parseTencentIndexKlines(indexFixtureJson('000300.day.json'), 'sh000300');
    const etf = PROFILE_510300.totalReturnSeries!;
    const aligned = alignActiveReturns(etf, index);
    expect(aligned).toBeDefined();
    expect(aligned).toHaveLength(23);
    expect(aligned![0].date).toBe('2026-11-27');
    expect(aligned![aligned!.length - 1].date).toBe('2026-12-29');
    const alignedDates = new Set(aligned!.map((point) => point.date));
    for (const point of index) {
      if (point.date > '2026-11-26' && point.date <= '2026-12-29') {
        expect(alignedDates.has(point.date)).toBe(true);
      }
    }
  });
});

describe('P9 指数水平源：fetch 回退、取消、超时与错误隔离', () => {
  it('主源失败后按已核实顺序回退；元数据可追溯', async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn<IndexLevelFetch>(async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('push2his.eastmoney.com')) return jsonResponse('', 503);
      if (url.includes('web.ifzq.gtimg.cn')) return jsonResponse(indexFixtureJson('000300.day.json'));
      throw new Error('unexpected url');
    });
    const result = await fetchIndexLevels(PRICE_REQUEST, {
      fetchImpl,
      now: () => new Date('2026-12-30T01:02:03.000Z'),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.series).toHaveLength(24);
    expect(result.metadata).toMatchObject({
      indexProvider: 'CSI',
      indexCode: '000300',
      seriesCode: '000300',
      returnType: 'price_return',
      sourceId: 'tencent',
      fetchedAt: '2026-12-30T01:02:03.000Z',
    });
    expect(result.metadata.url).toContain('param=sh000300,day');
    expect(calls).toHaveLength(2);
    expect(new URL(calls[0]).searchParams.get('secid')).toBe('1.000300');
  });

  it('单源解析失败隔离并继续回退到第三个已核实来源；全部失败返回明确错误', async () => {
    const fetchImpl = vi.fn<IndexLevelFetch>(async (input) => {
      const url = String(input);
      if (url.includes('push2his.eastmoney.com')) return jsonResponse({ rc: 0, data: { code: '000905', klines: [] } });
      if (url.includes('web.ifzq.gtimg.cn')) return jsonResponse('not-json');
      if (url.includes('csindex.com.cn')) return jsonResponse(CSINDEX_000300);
      throw new Error('unexpected url');
    });
    const result = await fetchIndexLevels(PRICE_REQUEST, { fetchImpl });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.metadata.sourceId).toBe('csindex');
    expect(result.metadata.url).toContain('index-perf');
    expect(fetchImpl).toHaveBeenCalledTimes(3);

    const allFail = vi.fn<IndexLevelFetch>(async () => jsonResponse('', 500));
    const failed = await fetchIndexLevels(PRICE_REQUEST, { fetchImpl: allFail });
    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.error).toContain('指数水平获取失败');
    expect(failed.error).toContain('eastmoney: HTTP 500');
    expect(failed.error).toContain('tencent: HTTP 500');
    expect(failed.error).toContain('csindex: HTTP 500');
    expect(failed).not.toHaveProperty('series');
  });

  it('total_return 只请求已核实全收益序列；价格指数响应不被接受', async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn<IndexLevelFetch>(async (input) => {
      urls.push(String(input));
      return jsonResponse(CSINDEX_H00300);
    });
    const request: IndexLevelRequest = { indexProvider: 'CSI', indexCode: '000300', returnType: 'total_return' };
    const result = await fetchIndexLevels(request, { fetchImpl });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(urls).toHaveLength(1);
    expect(new URL(urls[0]).searchParams.get('indexCode')).toBe('H00300');
    expect(result.metadata).toMatchObject({ seriesCode: 'H00300', returnType: 'total_return', sourceId: 'csindex' });
    expect(result.series).toEqual([
      { date: '2026-11-26', value: 6100.1 },
      { date: '2026-11-27', value: 6120.2 },
    ]);

    const pricePayload: IndexLevelFetch = async () => jsonResponse(CSINDEX_000300);
    const rejected = await fetchIndexLevels(request, { fetchImpl: pricePayload });
    expect(rejected.ok).toBe(false);
    if (rejected.ok) return;
    expect(rejected.error).toContain('代码不一致');
  });

  it('未核实总收益口径直接失败且不发起任何请求', async () => {
    const fetchImpl = vi.fn<IndexLevelFetch>();
    const result = await fetchIndexLevels(
      { indexProvider: 'CNI', indexCode: '399006', returnType: 'net_total_return' },
      { fetchImpl },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('不把价格指数冒充总收益指数');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('取消：预取消与请求中取消都返回明确错误且不伪造序列', async () => {
    const fetchImpl = vi.fn<IndexLevelFetch>();
    const preAborted = new AbortController();
    preAborted.abort();
    const before = await fetchIndexLevels(PRICE_REQUEST, { fetchImpl, signal: preAborted.signal });
    expect(before).toEqual({ ok: false, code: '000300', error: '请求已取消' });
    expect(fetchImpl).not.toHaveBeenCalled();

    const controller = new AbortController();
    const cancellingFetch = vi.fn<IndexLevelFetch>(async () => {
      controller.abort();
      throw new DOMException('请求已取消', 'AbortError');
    });
    const during = await fetchIndexLevels(PRICE_REQUEST, { fetchImpl: cancellingFetch, signal: controller.signal });
    expect(during).toEqual({ ok: false, code: '000300', error: '请求已取消' });
    expect(cancellingFetch).toHaveBeenCalledTimes(1);
  });

  it('超时返回明确错误；单源网络异常后仍会尝试下一源', async () => {
    const hangingFetch = vi.fn<IndexLevelFetch>((_input, init) => new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) return;
      if (signal.aborted) { reject(signal.reason); return; }
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const timedOut = await fetchIndexLevels(PRICE_REQUEST, { fetchImpl: hangingFetch, timeoutMs: 20 });
    expect(timedOut.ok).toBe(false);
    if (timedOut.ok) return;
    expect(timedOut.error).toContain('请求超时');

    const calls: string[] = [];
    const flakyFetch = vi.fn<IndexLevelFetch>(async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('push2his.eastmoney.com')) throw new Error('network down');
      return jsonResponse(indexFixtureJson('399006.day.json'));
    });
    const fallback = await fetchIndexLevels(
      { indexProvider: 'CNI', indexCode: '399006', returnType: 'price_return' },
      { fetchImpl: flakyFetch },
    );
    expect(fallback.ok).toBe(true);
    if (!fallback.ok) return;
    expect(fallback.metadata.sourceId).toBe('tencent');
    expect(calls).toHaveLength(2);
    expect(fallback.series).toHaveLength(24);
    const first: LevelPoint = fallback.series[0];
    expect(first.value).toBeGreaterThan(0);
  });
});
