import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  INDEX_LEVEL_MAX_ATTEMPTS,
  INDEX_LEVEL_TIMEOUT_MS,
  INDEX_LEVEL_TOTAL_TIMEOUT_MS,
  INDEX_RETURN_TYPES,
  VERIFIED_INDEX_MAPPINGS,
  fetchIndexLevels,
  parseCnindexIndexDaily,
  parseCsindexIndexPerf,
  parseEastmoneyIndexKlines,
  parseTencentIndexKlines,
  resolveIndexTarget,
  resolvePriceSources,
  type IndexLevelFetch,
  type IndexLevelRequest,
  type VerifiedPriceMapping,
} from './index-level-source';
import { alignActiveReturns, type LevelPoint } from './product-compare';
import { parseFundProductProfile } from './fund-product-source';
import { compareProductProfile } from './product-compare-runtime';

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

const PROFILE_159915 = parseFundProductProfile({
  code: '159915',
  pingzhongJs: productFixtureText('159915.pingzhong.trimmed.js'),
  feeHtml: productFixtureText('159915.jjfl.trimmed.html'),
  fetchedAt: '2026-12-29T16:00:00.000Z',
  profileUrl: 'https://fund.eastmoney.com/pingzhongdata/159915.js',
  feeUrl: 'https://fundf10.eastmoney.com/jjfl_159915.html',
});

// 真实国证官方响应（2026-12-30 实测）：
// https://www.cnindex.com.cn/market/market/getIndexDailyData?indexCode=399606&startDate=2026-11-26&endDate=2026-12-29
// HTTP 200，data.indexName="创业板R"，data.indexEName="ChiNext TRI"，24 行（2026-11-26..2026-12-29）。
const CNINDEX_REQUEST_TOTAL_RETURN: IndexLevelRequest = {
  indexProvider: 'CNI',
  indexCode: '399006',
  returnType: 'total_return',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function sha256HexOf(text: string): string {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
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

const CSINDEX_950580CNY010 = {
  code: '200',
  msg: 'Success',
  data: [
    { tradeDate: '20261229', indexCode: '950580CNY010', close: 1740.89 },
    { tradeDate: '20261230', indexCode: '950580CNY010', close: 1720.87 },
  ],
};

const CSINDEX_950580CNY020 = {
  code: '200',
  msg: 'Success',
  data: [
    { tradeDate: '20261229', indexCode: '950580CNY020', close: 1725.5 },
    { tradeDate: '20261230', indexCode: '950580CNY020', close: 1705.94 },
  ],
};

const CSINDEX_950580 = {
  code: '200',
  msg: 'Success',
  data: [
    { tradeDate: '20261229', indexCode: '950580', close: 1600.73 },
    { tradeDate: '20261230', indexCode: '950580', close: 1582.28 },
  ],
};

const PRICE_REQUEST: IndexLevelRequest = { indexProvider: 'CSI', indexCode: '000300', returnType: 'price_return' };

describe('P9 指数水平源：代码 / market / secid / 口径映射', () => {
  it('仅暴露已核实映射；000300/000016/000010/000688/000009/000021=CSI/沪、399006=CNI/深，H/N 由中证官方清单核验', () => {
    expect(VERIFIED_INDEX_MAPPINGS.map((m) => `${m.indexProvider}/${m.indexCode}`)).toEqual([
      'CSI/000300',
      'CSI/000016',
      'CSI/000010',
      'CSI/000688',
      'CSI/000009',
      'CSI/000021',
      'CSI/950580',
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

  it('已核实 CSI 000016/000010/000688/000009：价格与全收益/净收益序列映射逐项正确；000021 仅到全收益', () => {
    const cases: Array<{ code: string; total: string; net: string }> = [
      { code: '000016', total: 'H00016', net: 'N00016' },
      { code: '000010', total: 'H00010', net: 'N00010' },
      { code: '000688', total: '000688CNY01', net: 'N00688' },
      { code: '000009', total: 'H00009', net: 'N00009' },
    ];
    for (const { code, total, net } of cases) {
      const price = resolveIndexTarget({ indexProvider: 'CSI', indexCode: code, returnType: 'price_return' });
      expect(price.ok).toBe(true);
      if (!price.ok) continue;
      expect(price.target.seriesCode).toBe(code);
      expect(price.target.sources.map((s) => s.sourceId)).toEqual(['eastmoney', 'tencent', 'csindex']);
      expect(new URL(price.target.sources[0].url).searchParams.get('secid')).toBe(`1.${code}`);
      expect(price.target.sources[1].url).toContain(`param=sh${code},day`);
      expect(new URL(price.target.sources[2].url).searchParams.get('indexCode')).toBe(code);

      const totalTarget = resolveIndexTarget({ indexProvider: 'CSI', indexCode: code, returnType: 'total_return' });
      expect(totalTarget.ok).toBe(true);
      if (totalTarget.ok) {
        expect(totalTarget.target.seriesCode).toBe(total);
        expect(totalTarget.target.sources.map((s) => s.sourceId)).toEqual(['csindex']);
        expect(new URL(totalTarget.target.sources[0].url).searchParams.get('indexCode')).toBe(total);
      }
      const netTarget = resolveIndexTarget({ indexProvider: 'CSI', indexCode: code, returnType: 'net_total_return' });
      expect(netTarget.ok).toBe(true);
      if (netTarget.ok) {
        expect(netTarget.target.seriesCode).toBe(net);
        expect(new URL(netTarget.target.sources[0].url).searchParams.get('indexCode')).toBe(net);
      }
    }

    const price021 = resolveIndexTarget({ indexProvider: 'CSI', indexCode: '000021', returnType: 'price_return' });
    expect(price021.ok).toBe(true);
    if (price021.ok) {
      expect(price021.target.seriesCode).toBe('000021');
      expect(price021.target.sources.map((s) => s.sourceId)).toEqual(['eastmoney', 'tencent', 'csindex']);
      expect(new URL(price021.target.sources[0].url).searchParams.get('secid')).toBe('1.000021');
      expect(price021.target.sources[1].url).toContain('param=sh000021,day');
    }
    const total021 = resolveIndexTarget({ indexProvider: 'CSI', indexCode: '000021', returnType: 'total_return' });
    expect(total021.ok).toBe(true);
    if (total021.ok) {
      expect(total021.target.seriesCode).toBe('H00021');
      expect(total021.target.sources.map((s) => s.sourceId)).toEqual(['csindex']);
    }
    const net021 = resolveIndexTarget({ indexProvider: 'CSI', indexCode: '000021', returnType: 'net_total_return' });
    expect(net021.ok).toBe(false);
    if (!net021.ok) expect(net021.error).toContain('不把价格指数冒充总收益指数');
  });

  it('CSI/950580：price_return 仅走 CSIndex 价格序列 950580；total_return/net_total_return 映射不变', async () => {
    const total = resolveIndexTarget({ indexProvider: 'CSI', indexCode: '950580', returnType: 'total_return' });
    expect(total.ok).toBe(true);
    if (!total.ok) return;
    expect(total.target.seriesCode).toBe('950580CNY010');
    expect(total.target.sources.map((s) => s.sourceId)).toEqual(['csindex']);
    const totalUrl = new URL(total.target.sources[0].url);
    expect(totalUrl.origin).toBe('https://www.csindex.com.cn');
    expect(totalUrl.pathname).toBe('/csindex-home/perf/index-perf');
    expect(totalUrl.searchParams.get('indexCode')).toBe('950580CNY010');
    expect(totalUrl.searchParams.get('startDate')).toBe('19900101');
    expect(totalUrl.searchParams.get('endDate')).toBe('20991231');
    expect(total.target.sources[0].parse(CSINDEX_950580CNY010)).toEqual([
      { date: '2026-12-29', value: 1740.89 },
      { date: '2026-12-30', value: 1720.87 },
    ]);

    const net = resolveIndexTarget({ indexProvider: 'CSI', indexCode: '950580', returnType: 'net_total_return' });
    expect(net.ok).toBe(true);
    if (net.ok) {
      expect(net.target.seriesCode).toBe('950580CNY020');
      expect(net.target.sources.map((s) => s.sourceId)).toEqual(['csindex']);
      expect(new URL(net.target.sources[0].url).searchParams.get('indexCode')).toBe('950580CNY020');
      expect(net.target.sources[0].parse(CSINDEX_950580CNY020)).toEqual([
        { date: '2026-12-29', value: 1725.5 },
        { date: '2026-12-30', value: 1705.94 },
      ]);
    }

    const price = resolveIndexTarget({ indexProvider: 'CSI', indexCode: '950580', returnType: 'price_return' });
    expect(price.ok).toBe(true);
    if (!price.ok) return;
    expect(price.target.seriesCode).toBe('950580');
    expect(price.target.sources.map((s) => s.sourceId)).toEqual(['csindex']);
    expect(price.target.sources).toHaveLength(1);
    const priceUrl = new URL(price.target.sources[0].url);
    expect(priceUrl.origin).toBe('https://www.csindex.com.cn');
    expect(priceUrl.pathname).toBe('/csindex-home/perf/index-perf');
    expect(priceUrl.searchParams.get('indexCode')).toBe('950580');
    expect(priceUrl.searchParams.get('startDate')).toBe('19900101');
    expect(priceUrl.searchParams.get('endDate')).toBe('20991231');
    expect(price.target.sources[0].url).not.toContain('950580CNY010');
    expect(price.target.sources[0].url).not.toContain('950580CNY020');
    // 解析器要求响应 indexCode=950580：全收益/净收益/其他指数响应一律拒绝。
    expect(price.target.sources[0].parse(CSINDEX_950580)).toEqual([
      { date: '2026-12-29', value: 1600.73 },
      { date: '2026-12-30', value: 1582.28 },
    ]);
    expect(() => price.target.sources[0].parse(CSINDEX_950580CNY010)).toThrow(/代码不一致/);
    expect(() => price.target.sources[0].parse(CSINDEX_950580CNY020)).toThrow(/代码不一致/);
    expect(() => price.target.sources[0].parse(CSINDEX_000300)).toThrow(/代码不一致/);

    const urls: string[] = [];
    const fetchImpl = vi.fn<IndexLevelFetch>(async (input) => {
      urls.push(String(input));
      return jsonResponse(CSINDEX_950580);
    });
    const fetched = await fetchIndexLevels(
      { indexProvider: 'CSI', indexCode: '950580', returnType: 'price_return' },
      { fetchImpl },
    );
    expect(fetched.ok).toBe(true);
    if (!fetched.ok) return;
    expect(urls).toHaveLength(1);
    expect(urls[0]).toBe('https://www.csindex.com.cn/csindex-home/perf/index-perf?indexCode=950580&startDate=19900101&endDate=20991231');
    expect(urls.some((u) => u.includes('CNY010') || u.includes('CNY020'))).toBe(false);
    expect(urls.some((u) => u.includes('eastmoney') || u.includes('gtimg'))).toBe(false);
    expect(fetched.metadata).toMatchObject({
      indexProvider: 'CSI',
      indexCode: '950580',
      seriesCode: '950580',
      returnType: 'price_return',
      sourceId: 'csindex',
      httpStatus: 200,
    });
    expect(fetched.series).toEqual([
      { date: '2026-12-29', value: 1600.73 },
      { date: '2026-12-30', value: 1582.28 },
    ]);
  });

  it('price mapping 至少一个已核实来源：空/空白来源映射不构造 sources，顺序仍为 eastmoney → tencent → csindex', () => {
    const empty = resolvePriceSources({ seriesCode: '950580' } as unknown as VerifiedPriceMapping);
    expect(empty).toEqual([]);
    const blank = resolvePriceSources({
      seriesCode: 'X',
      eastmoneySecid: ' ',
      tencentSymbol: '',
      csindexCode: '  ',
    } as unknown as VerifiedPriceMapping);
    expect(blank).toEqual([]);
    const csOnly = resolvePriceSources({ seriesCode: '950580', csindexCode: '950580' });
    expect(csOnly.map((s) => s.sourceId)).toEqual(['csindex']);
    expect(new URL(csOnly[0].url).searchParams.get('indexCode')).toBe('950580');
    const all = resolvePriceSources({
      seriesCode: '000300',
      eastmoneySecid: '1.000300',
      tencentSymbol: 'sh000300',
      csindexCode: '000300',
    });
    expect(all.map((s) => s.sourceId)).toEqual(['eastmoney', 'tencent', 'csindex']);
    expect(all[0].url).toBe(resolvePriceSources({ seriesCode: '000300', eastmoneySecid: '1.000300' })[0].url);
  });

  it('所有已核实映射都提供至少一个来源的 priceReturn；total_return 不猜测回退到价格源', async () => {
    const withoutPrice = VERIFIED_INDEX_MAPPINGS.filter((m) => m.priceReturn === undefined);
    expect(withoutPrice).toEqual([]);
    for (const mapping of VERIFIED_INDEX_MAPPINGS) {
      const price = mapping.priceReturn;
      expect(price).toBeDefined();
      if (!price) continue;
      expect(resolvePriceSources(price).length).toBeGreaterThanOrEqual(1);
    }
    expect(VERIFIED_INDEX_MAPPINGS.find((m) => m.indexProvider === 'CSI' && m.indexCode === '950580')?.priceReturn)
      .toEqual({ seriesCode: '950580', csindexCode: '950580' });
    for (const returnType of ['total_return', 'net_total_return'] as const) {
      const resolved = resolveIndexTarget({ indexProvider: 'CSI', indexCode: '950580', returnType });
      expect(resolved.ok).toBe(true);
      if (resolved.ok) expect(resolved.target.sources.map((s) => s.sourceId)).toEqual(['csindex']);
    }
    const badBasis = resolveIndexTarget({
      indexProvider: 'CSI',
      indexCode: '950580',
      returnType: 'unknown' as unknown as IndexLevelRequest['returnType'],
    });
    expect(badBasis.ok).toBe(false);

    const fetchImpl = vi.fn<IndexLevelFetch>(async () => jsonResponse(CSINDEX_950580CNY010));
    const result = await fetchIndexLevels(
      { indexProvider: 'CSI', indexCode: '950580', returnType: 'total_return' },
      { fetchImpl, now: () => new Date('2026-12-31T03:04:05.000Z') },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(new URL(String(fetchImpl.mock.calls[0][0])).searchParams.get('indexCode')).toBe('950580CNY010');
    expect(result.metadata).toMatchObject({
      indexProvider: 'CSI',
      indexCode: '950580',
      seriesCode: '950580CNY010',
      returnType: 'total_return',
      sourceId: 'csindex',
      fetchedAt: '2026-12-31T03:04:05.000Z',
    });
    expect(result.series).toEqual([
      { date: '2026-12-29', value: 1740.89 },
      { date: '2026-12-30', value: 1720.87 },
    ]);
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

    const cniTotal = resolveIndexTarget({ indexProvider: 'CNI', indexCode: '399006', returnType: 'total_return' });
    expect(cniTotal.ok).toBe(true);
    if (!cniTotal.ok) return;
    expect(cniTotal.target.seriesCode).toBe('399606');
    expect(cniTotal.target.sources.map((s) => s.sourceId)).toEqual(['cnindex']);
    expect(cniTotal.target.sources).toHaveLength(1);
    const cniTotalUrl = new URL(cniTotal.target.sources[0].url);
    expect(cniTotalUrl.hostname).toBe('www.cnindex.com.cn');
    expect(cniTotalUrl.pathname).toBe('/market/market/getIndexDailyData');
    expect(cniTotalUrl.searchParams.get('indexCode')).toBe('399606');
    expect(cniTotalUrl.searchParams.get('startDate')).toBe('1990-01-01');
    expect(cniTotalUrl.searchParams.get('endDate')).toBe('2099-12-31');

    const unsupportedNet = resolveIndexTarget({ indexProvider: 'CNI', indexCode: '399006', returnType: 'net_total_return' });
    expect(unsupportedNet.ok).toBe(false);
    if (!unsupportedNet.ok) expect(unsupportedNet.error).toContain('不把价格指数冒充总收益指数');
  });

  it('399606 仅为 CNI/399006 total_return 的序列；不暴露价格或其他机构映射', () => {
    expect(resolveIndexTarget({ indexProvider: 'CNI', indexCode: '399606', returnType: 'total_return' }).ok).toBe(false);
    expect(resolveIndexTarget({ indexProvider: 'CSI', indexCode: '399606', returnType: 'total_return' }).ok).toBe(false);
    expect(resolveIndexTarget({ indexProvider: 'CNI', indexCode: '399006', returnType: 'price_return' })).toMatchObject({
      ok: true,
      target: { seriesCode: '399006' },
    });
    const cniPrice = resolveIndexTarget({ indexProvider: 'CNI', indexCode: '399006', returnType: 'price_return' });
    if (cniPrice.ok) expect(cniPrice.target.sources.map((s) => s.sourceId)).toEqual(['eastmoney', 'tencent']);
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

const P9_950580_EVIDENCE_RAW_DIR = new URL(
  '../../docs/evidence/p5-index-provider/p9-950580-20270101/raw/',
  import.meta.url,
);
const evidenceRawBytes = (name: string): Buffer => readFileSync(new URL(name, P9_950580_EVIDENCE_RAW_DIR));
const evidenceRawJson = (name: string): unknown => JSON.parse(evidenceRawBytes(name).toString('utf8')) as unknown;
const sha256HexOfBytes = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

interface CsindexPerfPayload {
  code: string;
  msg: string;
  data: Array<{ tradeDate: string; indexCode: string; close: number }>;
}

const PRICE_950580_REQUEST: IndexLevelRequest = { indexProvider: 'CSI', indexCode: '950580', returnType: 'price_return' };

describe('P9 指数水平源：CSI/950580 price_return 官方全历史响应与口径隔离', () => {
  it('真实官方 950580 payload：fetchIndexLevels 返回当前真实行数、首尾与 metadata bytes/SHA 一致；仅请求 csindex indexCode=950580', async () => {
    const bytes = evidenceRawBytes('csindex_perf_950580.json');
    const payload = JSON.parse(bytes.toString('utf8')) as CsindexPerfPayload;
    const fetchImpl = vi.fn<IndexLevelFetch>(async () => new Response(bytes, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    const result = await fetchIndexLevels(PRICE_950580_REQUEST, {
      fetchImpl,
      now: () => new Date('2027-01-01T00:00:00.000Z'),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const expectedUrl = 'https://www.csindex.com.cn/csindex-home/perf/index-perf?indexCode=950580&startDate=19900101&endDate=20991231';
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(fetchImpl.mock.calls[0][0])).toBe(expectedUrl);
    expect(result.metadata).toEqual({
      indexProvider: 'CSI',
      indexCode: '950580',
      seriesCode: '950580',
      returnType: 'price_return',
      sourceId: 'csindex',
      url: expectedUrl,
      httpStatus: 200,
      responseBytes: bytes.byteLength,
      responseSha256: sha256HexOfBytes(bytes),
      fetchedAt: '2027-01-01T00:00:00.000Z',
    });
    expect(payload.data).toHaveLength(1943);
    expect(payload.data.every((row) => row.indexCode === '950580')).toBe(true);
    expect(result.metadata.responseBytes).toBe(649290);
    expect(result.metadata.responseSha256).toBe('dc1f47f47f687c0b4f575a5de4131e57c95e4304df23431c86c99c1127265a6f');
    expect(result.series).toHaveLength(payload.data.length);
    expect(result.series).toHaveLength(1943);
    expect(result.series[0]).toEqual({ date: '1990-01-01', value: 1000 });
    expect(result.series[result.series.length - 1]).toEqual({ date: '2026-12-31', value: 1617.51 });
    for (let i = 1; i < result.series.length; i += 1) {
      expect(result.series[i].date > result.series[i - 1].date).toBe(true);
    }
    expect(new Set(result.series.map((point) => point.date)).size).toBe(result.series.length);
    for (const point of result.series) expect(Number.isFinite(point.value) && point.value > 0).toBe(true);
  });

  it('返回 950580CNY010/CNY020、错序、重复、伪造/坏值响应一律拒绝，不当成价格序列', async () => {
    const base = evidenceRawJson('csindex_perf_950580.json') as CsindexPerfPayload;
    const reject = async (payload: unknown, pattern: RegExp): Promise<void> => {
      const fetchImpl = vi.fn<IndexLevelFetch>(async () => jsonResponse(payload));
      const result = await fetchIndexLevels(PRICE_950580_REQUEST, {
        fetchImpl,
        timeoutMs: 100,
        totalTimeoutMs: 500,
        maxAttempts: 1,
      });
      expect(result.ok).toBe(false);
      expect(result).not.toHaveProperty('series');
      expect(result).not.toHaveProperty('metadata');
      if (!result.ok) expect(result.error).toMatch(pattern);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(String(fetchImpl.mock.calls[0][0])).toContain('indexCode=950580&startDate=19900101');
      expect(String(fetchImpl.mock.calls[0][0])).not.toContain('CNY010');
      expect(String(fetchImpl.mock.calls[0][0])).not.toContain('CNY020');
    };

    await reject(evidenceRawJson('csindex_perf_950580CNY010.json'), /代码不一致/);
    await reject(evidenceRawJson('csindex_perf_950580CNY020.json'), /代码不一致/);
    await reject('not-json', /响应不是有效 JSON/);

    const outOfOrder = structuredClone(base);
    const firstRow = outOfOrder.data[0];
    outOfOrder.data[0] = outOfOrder.data[1];
    outOfOrder.data[1] = firstRow;
    await reject(outOfOrder, /非严格升序/);

    const duplicate = structuredClone(base);
    duplicate.data[1] = structuredClone(duplicate.data[0]);
    await reject(duplicate, /日期重复/);

    for (const badClose of [0, -1, '1582.28', null, 1e309]) {
      const forged = structuredClone(base) as { code: string; data: unknown[] };
      (forged.data[forged.data.length - 1] as { close: unknown }).close = badClose;
      await reject(forged, /收盘价非法/);
    }

    const badTradeDate = structuredClone(base);
    badTradeDate.data[0].tradeDate = '2026-01-01';
    await reject(badTradeDate, /tradeDate 非法/);

    const badResponseCode = structuredClone(base) as { code: string; data: unknown[] };
    badResponseCode.code = '500';
    await reject(badResponseCode, /code=500/);

    const short = structuredClone(base);
    short.data = short.data.slice(0, 1);
    await reject(short, /样本不足 2/);

    const wrongOne = structuredClone(base);
    wrongOne.data[10] = { ...wrongOne.data[10], indexCode: '950580CNY010' };
    await reject(wrongOne, /代码不一致/);

    await reject(null, /不是对象/);
  });

  it('同日期 950580 价格值 ≠ 950580CNY010 ≠ 950580CNY020，证明未混淆口径', () => {
    const price = parseCsindexIndexPerf(evidenceRawJson('csindex_perf_950580.json'), '950580');
    const total = parseCsindexIndexPerf(evidenceRawJson('csindex_perf_950580CNY010.json'), '950580CNY010');
    const net = parseCsindexIndexPerf(evidenceRawJson('csindex_perf_950580CNY020.json'), '950580CNY020');
    expect(price).toHaveLength(1943);
    expect(total).toHaveLength(1943);
    expect(net).toHaveLength(1943);
    const priceMap = new Map(price.map((p) => [p.date, p.value]));
    const totalMap = new Map(total.map((p) => [p.date, p.value]));
    const netMap = new Map(net.map((p) => [p.date, p.value]));

    // 共同基期 1990-01-01 均为 1000；官方数据自 2018-12-28 恢复、2019-04-09 前尚无分红差异，
    // 自 2019-04-10 起价格与全收益/净收益逐日不同（口径未被混淆）。
    expect(price[0]).toEqual({ date: '1990-01-01', value: 1000 });
    expect(price[1].date).toBe('2018-12-28');
    expect(total[0]).toEqual({ date: '1990-01-01', value: 1000 });
    expect(net[0]).toEqual({ date: '1990-01-01', value: 1000 });
    expect(price).toHaveLength(total.length);
    const firstDivergence = price.findIndex((p, i) => i > 0 && p.value !== total[i].value);
    expect(price[firstDivergence - 1].date).toBe('2019-04-09');
    expect(price[firstDivergence].date).toBe('2019-04-10');
    expect(price[firstDivergence].value).not.toBe(total[firstDivergence].value);
    let differingFromTotal = 0;
    for (let i = 0; i < price.length; i += 1) {
      expect(total[i].date).toBe(price[i].date);
      expect(net[i].date).toBe(price[i].date);
      if (i >= firstDivergence && price[i].value !== total[i].value) differingFromTotal += 1;
    }
    expect(differingFromTotal).toBe(price.length - firstDivergence);
    expect(firstDivergence).toBe(66);
    expect(price[price.length - 1].value).not.toBe(total[total.length - 1].value);
    expect(price[price.length - 1].value).not.toBe(net[net.length - 1].value);
    expect(priceMap.get('2026-12-29')).toBe(1600.73);
    expect(priceMap.get('2026-12-30')).toBe(1582.28);
    expect(priceMap.get('2026-12-31')).toBe(1617.51);
    expect(totalMap.get('2026-12-30')).toBe(1720.87);
    expect(netMap.get('2026-12-30')).toBe(1705.94);
    expect(priceMap.get('2026-12-30')).not.toBe(totalMap.get('2026-12-30'));
    expect(priceMap.get('2026-12-30')).not.toBe(netMap.get('2026-12-30'));

    // 全收益/净收益响应不能被 950580 价格解析器接受。
    expect(() => parseCsindexIndexPerf(evidenceRawJson('csindex_perf_950580CNY010.json'), '950580')).toThrow(/代码不一致/);
    expect(() => parseCsindexIndexPerf(evidenceRawJson('csindex_perf_950580CNY020.json'), '950580')).toThrow(/代码不一致/);
  });
});

interface CnindexPayload {
  code: number | string;
  message?: string;
  data: {
    indexCode: string;
    item: unknown[];
    data: unknown[][];
  };
}

function cnindexFixture(): CnindexPayload {
  return JSON.parse(indexFixtureText('399606.day.json')) as CnindexPayload;
}

describe('P9 指数水平源：真实 CNI 399606 fixture 与严格解析', () => {
  it('真实国证 399606 日线 fixture：24 条、首尾日期与正数升序；日期与 399006 逐日一致但不混用价格数值', () => {
    const raw = cnindexFixture();
    // 原始 timestamp 为 UTC+8 交易日午夜：UTC 日期是前一日，必须 +8h 再取日期。
    expect(new Date(raw.data.data[0][0] as number).toISOString().slice(0, 10)).toBe('2026-11-25');
    expect(raw.data.indexCode).toBe('399606');

    const series = parseCnindexIndexDaily(raw, '399606');
    expect(series).toHaveLength(24);
    expect(series[0]).toEqual({ date: '2026-11-26', value: 2448.4135 });
    expect(series[series.length - 1]).toEqual({ date: '2026-12-29', value: 2459.9807 });
    for (let i = 0; i < series.length; i += 1) {
      expect(series[i].value).toBeGreaterThan(0);
      if (i > 0) expect(series[i].date > series[i - 1].date).toBe(true);
    }
    expect(new Set(series.map((p) => p.date)).size).toBe(24);

    const price = parseTencentIndexKlines(indexFixtureJson('399006.day.json'), 'sz399006');
    expect(series.map((p) => p.date)).toEqual(price.map((p) => p.date));
    expect(series[0].value).not.toBe(price[0].value);
  });

  it('国证 399606 全历史响应原样重复两份（前半逐行 === 后半）时折叠为一份；非完全重复仍拒绝', () => {
    const original = parseCnindexIndexDaily(cnindexFixture(), '399606');
    expect(original).toHaveLength(24);

    const doubled = cnindexFixture();
    doubled.data.data = [...cnindexFixture().data.data, ...cnindexFixture().data.data];
    expect(doubled.data.data).toHaveLength(48);
    expect(parseCnindexIndexDaily(doubled, '399606')).toEqual(original);

    // 后半任一行与前半不同 → 不折叠，按重复日期拒绝（不猜测以哪份为准）。
    const tampered = cnindexFixture();
    const tamperedRows = [...cnindexFixture().data.data, ...cnindexFixture().data.data];
    tamperedRows[24][5] = 9999;
    tampered.data.data = tamperedRows;
    expect(() => parseCnindexIndexDaily(tampered, '399606')).toThrow(/日期重复/);

    // 相邻重复 [A,A,B,B,...] 不是整份对半复制 → 拒绝。
    const adjacent = cnindexFixture();
    adjacent.data.data = cnindexFixture().data.data.flatMap((row) => [row, [...row]]);
    expect(() => parseCnindexIndexDaily(adjacent, '399606')).toThrow(/日期重复/);

    // 三份拼接 → 拒绝。
    const tripled = cnindexFixture();
    tripled.data.data = [...cnindexFixture().data.data, ...cnindexFixture().data.data, ...cnindexFixture().data.data];
    expect(() => parseCnindexIndexDaily(tripled, '399606')).toThrow(/日期重复/);
  });

  it('严格边界：代码/顺序/重复/timestamp/日期/close/列/行/响应码异常整条失败', () => {
    const wrongCode = cnindexFixture();
    wrongCode.data.indexCode = '399006';
    expect(() => parseCnindexIndexDaily(wrongCode, '399606')).toThrow(/代码不一致/);

    const duplicate = cnindexFixture();
    duplicate.data.data[1][0] = duplicate.data.data[0][0];
    expect(() => parseCnindexIndexDaily(duplicate, '399606')).toThrow(/日期重复/);

    const outOfOrder = cnindexFixture();
    const firstTime = outOfOrder.data.data[0][0];
    outOfOrder.data.data[0][0] = outOfOrder.data.data[1][0];
    outOfOrder.data.data[1][0] = firstTime;
    expect(() => parseCnindexIndexDaily(outOfOrder, '399606')).toThrow(/非严格升序/);

    for (const badTimestamp of ['1795622400000', null, Number.NaN, 1e20]) {
      const payload = cnindexFixture();
      payload.data.data[0][0] = badTimestamp;
      expect(() => parseCnindexIndexDaily(payload, '399606')).toThrow(/timestamp 非法/);
    }

    for (const badClose of [0, -1, '2448.4135', Number.NaN]) {
      const payload = cnindexFixture();
      payload.data.data[0][5] = badClose;
      expect(() => parseCnindexIndexDaily(payload, '399606')).toThrow(/收盘价非法/);
    }

    const missingClose = cnindexFixture();
    missingClose.data.item[5] = 'settle';
    expect(() => parseCnindexIndexDaily(missingClose, '399606')).toThrow(/缺少 timestamp 或 close/);

    const missingTimestamp = cnindexFixture();
    missingTimestamp.data.item[0] = 'time';
    expect(() => parseCnindexIndexDaily(missingTimestamp, '399606')).toThrow(/缺少 timestamp 或 close/);

    const badItem = cnindexFixture();
    badItem.data.item = 'timestamp,close' as unknown as unknown[];
    expect(() => parseCnindexIndexDaily(badItem, '399606')).toThrow(/item 列名数组/);

    const badRows = cnindexFixture();
    badRows.data.data = {} as unknown as unknown[][];
    expect(() => parseCnindexIndexDaily(badRows, '399606')).toThrow(/data 行数组/);

    const empty = cnindexFixture();
    empty.data.data = [];
    expect(() => parseCnindexIndexDaily(empty, '399606')).toThrow(/data 为空/);

    const single = cnindexFixture();
    single.data.data = single.data.data.slice(0, 1);
    expect(() => parseCnindexIndexDaily(single, '399606')).toThrow(/样本不足 2/);

    const shortRow = cnindexFixture();
    shortRow.data.data[0] = [shortRow.data.data[0][0]];
    expect(() => parseCnindexIndexDaily(shortRow, '399606')).toThrow(/字段不足/);

    const notArrayRow = cnindexFixture();
    notArrayRow.data.data[0] = 'row' as unknown as unknown[];
    expect(() => parseCnindexIndexDaily(notArrayRow, '399606')).toThrow(/不是数组/);

    const badCode = cnindexFixture();
    badCode.code = 500;
    expect(() => parseCnindexIndexDaily(badCode, '399606')).toThrow(/code=500/);

    expect(() => parseCnindexIndexDaily(null, '399606')).toThrow(/不是对象/);
    expect(() => parseCnindexIndexDaily({ code: 200 }, '399606')).toThrow(/缺少 data/);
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

  it('CSI 000016 total_return：请求 H00016 全收益序列并严格解析，价格 H 代码响应不混用', async () => {
    const h00016Payload = {
      code: '200',
      msg: 'Success',
      data: [
        { tradeDate: '20261126', indexCode: 'H00016', close: 4800.1 },
        { tradeDate: '20261127', indexCode: 'H00016', close: 4820.2 },
      ],
    };
    const urls: string[] = [];
    const fetchImpl = vi.fn<IndexLevelFetch>(async (input) => {
      urls.push(String(input));
      return jsonResponse(h00016Payload);
    });
    const result = await fetchIndexLevels(
      { indexProvider: 'CSI', indexCode: '000016', returnType: 'total_return' },
      { fetchImpl },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(urls).toHaveLength(1);
    expect(new URL(urls[0]).searchParams.get('indexCode')).toBe('H00016');
    expect(result.metadata).toMatchObject({
      indexProvider: 'CSI',
      indexCode: '000016',
      seriesCode: 'H00016',
      returnType: 'total_return',
      sourceId: 'csindex',
    });
    expect(result.series).toEqual([
      { date: '2026-11-26', value: 4800.1 },
      { date: '2026-11-27', value: 4820.2 },
    ]);

    const price000016 = await fetchIndexLevels(
      { indexProvider: 'CSI', indexCode: '000016', returnType: 'total_return' },
      { fetchImpl: async () => jsonResponse(CSINDEX_000300) },
    );
    expect(price000016.ok).toBe(false);
    if (!price000016.ok) expect(price000016.error).toContain('代码不一致');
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

  it('CNI/399006 total_return：单源请求国证 399606，真实 fixture 返回成功 metadata', async () => {
    const bodyText = JSON.stringify(indexFixtureJson('399606.day.json'));
    const calls: string[] = [];
    const fetchImpl = vi.fn<IndexLevelFetch>(async (input) => {
      calls.push(String(input));
      return new Response(bodyText, { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const result = await fetchIndexLevels(CNINDEX_REQUEST_TOTAL_RETURN, {
      fetchImpl,
      now: () => new Date('2026-12-30T02:03:04.000Z'),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]);
    expect(url.origin).toBe('https://www.cnindex.com.cn');
    expect(url.pathname).toBe('/market/market/getIndexDailyData');
    expect(url.searchParams.get('indexCode')).toBe('399606');
    expect(url.searchParams.get('startDate')).toBe('1990-01-01');
    expect(url.searchParams.get('endDate')).toBe('2099-12-31');
    expect(result.series).toHaveLength(24);
    expect(result.series[0]).toEqual({ date: '2026-11-26', value: 2448.4135 });
    expect(result.series[23]).toEqual({ date: '2026-12-29', value: 2459.9807 });
    expect(result.metadata).toEqual({
      indexProvider: 'CNI',
      indexCode: '399006',
      seriesCode: '399606',
      returnType: 'total_return',
      sourceId: 'cnindex',
      url: calls[0],
      httpStatus: 200,
      responseBytes: Buffer.byteLength(bodyText, 'utf8'),
      responseSha256: sha256HexOf(bodyText),
      fetchedAt: '2026-12-30T02:03:04.000Z',
    });
    expect(result.metadata.responseSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('CNI/399006 total_return：官方 399606 响应整份原样重复两次时仍返回同一真实序列与完整响应 SHA', async () => {
    const payload = indexFixtureJson('399606.day.json') as { data: { data: unknown[][] } };
    payload.data.data = [...payload.data.data, ...payload.data.data];
    const bodyText = JSON.stringify(payload);
    const calls: string[] = [];
    const fetchImpl = vi.fn<IndexLevelFetch>(async (input) => {
      calls.push(String(input));
      return new Response(bodyText, { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const result = await fetchIndexLevels(CNINDEX_REQUEST_TOTAL_RETURN, {
      fetchImpl,
      now: () => new Date('2027-01-01T10:00:00.000Z'),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('indexCode=399606');
    expect(result.series).toHaveLength(24);
    expect(result.series[0]).toEqual({ date: '2026-11-26', value: 2448.4135 });
    expect(result.series[23]).toEqual({ date: '2026-12-29', value: 2459.9807 });
    expect(result.metadata.seriesCode).toBe('399606');
    expect(result.metadata.responseBytes).toBe(Buffer.byteLength(bodyText, 'utf8'));
    expect(result.metadata.responseSha256).toBe(sha256HexOf(bodyText));
  });

  it('CNI total_return 上游 HTTP 失败 / 坏 payload / 399006 价格响应均明确失败，不伪造序列', async () => {
    const httpFail = vi.fn<IndexLevelFetch>(async () => jsonResponse('', 503));
    const failed = await fetchIndexLevels(CNINDEX_REQUEST_TOTAL_RETURN, { fetchImpl: httpFail });
    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.error).toContain('指数水平获取失败');
    expect(failed.error).toContain('cnindex: HTTP 503');
    expect(failed).not.toHaveProperty('series');

    const wrongCode = cnindexFixture();
    wrongCode.data.indexCode = '399006';
    const badCode = await fetchIndexLevels(CNINDEX_REQUEST_TOTAL_RETURN, {
      fetchImpl: async () => jsonResponse(wrongCode),
    });
    expect(badCode.ok).toBe(false);
    if (!badCode.ok) expect(badCode.error).toContain('国证指数代码不一致');

    const notJson = await fetchIndexLevels(CNINDEX_REQUEST_TOTAL_RETURN, {
      fetchImpl: async () => jsonResponse('not-json'),
    });
    expect(notJson.ok).toBe(false);
    if (!notJson.ok) expect(notJson.error).toContain('cnindex: 响应不是有效 JSON');

    // 把 399006 价格指数响应（腾讯日线 / 国证 indexCode=399006）当 399606 一律拒绝。
    const pricePayload = await fetchIndexLevels(CNINDEX_REQUEST_TOTAL_RETURN, {
      fetchImpl: async () => jsonResponse(indexFixtureJson('399006.day.json')),
    });
    expect(pricePayload.ok).toBe(false);
    if (!pricePayload.ok) expect(pricePayload.error).toContain('cnindex:');
  });

  it('单次慢响应超时后在同一总预算内用全新 signal 重试 csindex（950580 全收益缺陷回归）', async () => {
    const bodyText = JSON.stringify(CSINDEX_950580CNY010);
    const signals: Array<AbortSignal | null | undefined> = [];
    const fetchImpl = vi.fn<IndexLevelFetch>((_input, init) => {
      const signal = init?.signal;
      signals.push(signal);
      if (signals.length === 1) {
        return new Promise<Response>((_resolve, reject) => {
          if (!signal) return;
          if (signal.aborted) { reject(signal.reason); return; }
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }
      return Promise.resolve(new Response(bodyText, { status: 200, headers: { 'content-type': 'application/json' } }));
    });
    const result = await fetchIndexLevels(
      { indexProvider: 'CSI', indexCode: '950580', returnType: 'total_return' },
      { fetchImpl, timeoutMs: 20, totalTimeoutMs: 2000, maxAttempts: 2 },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(signals).toHaveLength(2);
    expect(signals[0]).not.toBe(signals[1]);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    expect(result.series).toEqual([
      { date: '2026-12-29', value: 1740.89 },
      { date: '2026-12-30', value: 1720.87 },
    ]);
    expect(result.metadata).toMatchObject({
      indexProvider: 'CSI',
      indexCode: '950580',
      seriesCode: '950580CNY010',
      returnType: 'total_return',
      sourceId: 'csindex',
      httpStatus: 200,
      responseBytes: Buffer.byteLength(bodyText, 'utf8'),
      responseSha256: sha256HexOf(bodyText),
    });
  });

  it('主源超时后切换到下一已核实 source（eastmoney 超时 → tencent 成功）', async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn<IndexLevelFetch>((input, init) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('push2his.eastmoney.com')) {
        return new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          if (!signal) return;
          if (signal.aborted) { reject(signal.reason); return; }
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }
      return Promise.resolve(jsonResponse(indexFixtureJson('000300.day.json')));
    });
    const result = await fetchIndexLevels(PRICE_REQUEST, { fetchImpl, timeoutMs: 20, totalTimeoutMs: 2000 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.metadata.sourceId).toBe('tencent');
    expect(result.metadata.httpStatus).toBe(200);
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain('push2his.eastmoney.com');
    expect(urls[1]).toContain('web.ifzq.gtimg.cn');
  });

  it('解析失败 / 代码或口径不一致为确定性失败：不在外层重试，只切换下一已核实 source', async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn<IndexLevelFetch>(async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('push2his.eastmoney.com')) return jsonResponse({ rc: 0, data: { code: '000905', klines: [] } });
      if (url.includes('web.ifzq.gtimg.cn')) return jsonResponse('not-json');
      return jsonResponse(CSINDEX_000300);
    });
    const result = await fetchIndexLevels(PRICE_REQUEST, { fetchImpl, timeoutMs: 100, totalTimeoutMs: 2000, maxAttempts: 2 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.metadata.sourceId).toBe('csindex');
    expect(urls).toHaveLength(3);

    const mismatchCalls = vi.fn<IndexLevelFetch>(async () => jsonResponse(CSINDEX_000300));
    const mismatch = await fetchIndexLevels(
      { indexProvider: 'CSI', indexCode: '000300', returnType: 'total_return' },
      { fetchImpl: mismatchCalls, timeoutMs: 100, totalTimeoutMs: 2000, maxAttempts: 3 },
    );
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.error).toContain('代码不一致');
      expect(mismatch.error).not.toContain('总预算');
    }
    expect(mismatchCalls).toHaveBeenCalledTimes(1);
    expect(mismatch).not.toHaveProperty('metadata');
  });

  it('失败（非 200 / 解析失败）不产出 metadata，不伪造 HTTP/SHA', async () => {
    const httpFailed = await fetchIndexLevels(CNINDEX_REQUEST_TOTAL_RETURN, {
      fetchImpl: async () => new Response('<html>error</html>', { status: 503 }),
      timeoutMs: 100,
      totalTimeoutMs: 300,
      maxAttempts: 1,
    });
    expect(httpFailed.ok).toBe(false);
    expect(Object.keys(httpFailed).sort()).toEqual(['code', 'error', 'ok']);
    expect(httpFailed).not.toHaveProperty('metadata');
    expect(httpFailed).not.toHaveProperty('series');
    if (!httpFailed.ok) {
      expect(httpFailed.error).toContain('HTTP 503');
      expect(httpFailed.error).not.toMatch(/[0-9a-f]{64}/);
    }

    const parseFailed = await fetchIndexLevels(CNINDEX_REQUEST_TOTAL_RETURN, {
      fetchImpl: async () => jsonResponse('not-json'),
    });
    expect(parseFailed.ok).toBe(false);
    expect(Object.keys(parseFailed).sort()).toEqual(['code', 'error', 'ok']);
    expect(parseFailed).not.toHaveProperty('metadata');
    if (!parseFailed.ok) expect(parseFailed.error).toContain('cnindex: 响应不是有效 JSON');
  });

  it('总时间有界：持续超时在 totalTimeoutMs 内停止，不无限重试且保留超时原因', async () => {
    const hangingFetch = vi.fn<IndexLevelFetch>((_input, init) => new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) return;
      if (signal.aborted) { reject(signal.reason); return; }
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const startedAt = Date.now();
    const timedOut = await fetchIndexLevels(CNINDEX_REQUEST_TOTAL_RETURN, {
      fetchImpl: hangingFetch,
      timeoutMs: 25,
      totalTimeoutMs: 80,
      maxAttempts: 10,
    });
    const elapsed = Date.now() - startedAt;
    expect(timedOut.ok).toBe(false);
    if (timedOut.ok) return;
    expect(timedOut.error).toContain('请求超时');
    expect(timedOut.error).toContain('总预算 80ms 已耗尽');
    expect(hangingFetch.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(hangingFetch.mock.calls.length).toBeLessThanOrEqual(5);
    expect(elapsed).toBeLessThan(1000);
  });

  it('外部取消在重试期间立即生效：返回请求已取消并停止后续尝试', async () => {
    const controller = new AbortController();
    const signals: Array<AbortSignal | null | undefined> = [];
    const hangingFetch = vi.fn<IndexLevelFetch>((_input, init) => {
      const signal = init?.signal;
      signals.push(signal);
      return new Promise<Response>((_resolve, reject) => {
        if (!signal) return;
        if (signal.aborted) { reject(signal.reason); return; }
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });
    const timer = setTimeout(() => controller.abort(), 55);
    const cancelled = await fetchIndexLevels(CNINDEX_REQUEST_TOTAL_RETURN, {
      fetchImpl: hangingFetch,
      signal: controller.signal,
      timeoutMs: 25,
      totalTimeoutMs: 5000,
      maxAttempts: 10,
    });
    clearTimeout(timer);
    expect(cancelled).toEqual({ ok: false, code: '399006', error: '请求已取消' });
    expect(hangingFetch.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(hangingFetch.mock.calls.length).toBeLessThanOrEqual(3);
    for (const signal of signals) expect(signal?.aborted).toBe(true);
  });
});

describe('P9 指数水平源：慢响应超时预算默认值', () => {
  it('默认单次 45s、总预算 120s、最多 3 轮，适配 CSIndex 全量历史偶发慢响应', () => {
    expect(INDEX_LEVEL_TIMEOUT_MS).toBe(45_000);
    expect(INDEX_LEVEL_TOTAL_TIMEOUT_MS).toBe(120_000);
    expect(INDEX_LEVEL_MAX_ATTEMPTS).toBe(3);
  });
});

describe('P9 指数水平源：真实 399606 全收益 → 159915 TD/TE 调用链', () => {
  it('真实 159915 profile + 真实 399606 全收益水平：TD/TE/年化按既有公式计算（n=24，2026-11-26..2026-12-29）', () => {
    const indexLevels = parseCnindexIndexDaily(indexFixtureJson('399606.day.json'), '399606');
    const result = compareProductProfile({
      profile: PROFILE_159915,
      indexLevels,
      indexCode: '399006',
      indexReturnType: 'total_return',
      requiredIndexReturnType: 'total_return',
    });
    expect(result.indexCode).toBe('399006');
    expect(result.trackingDeviation).toBeDefined();
    expect(result.trackingDeviation).toMatchObject({ startDate: '2026-11-26', endDate: '2026-12-29', n: 24 });
    expect(Number.isFinite(result.trackingDeviation!.signed)).toBe(true);
    expect(Number.isFinite(result.trackingDeviation!.absolute)).toBe(true);
    expect(result.trackingError).toBeDefined();
    expect(Number.isFinite(result.trackingError!)).toBe(true);
    expect(result.annualizedReturn).toBeDefined();
    expect(Number.isFinite(result.annualizedReturn!)).toBe(true);
    expect(result.missing.some((m) => (
      m.field === 'trackingDeviation' || m.field === 'trackingError' || m.field === 'annualizedReturn'
    ))).toBe(false);
  });

  it('只给 399006 价格序列或口径不一致：拒绝混用，TD/TE 显式 MISSING', () => {
    const priceSeries = parseTencentIndexKlines(indexFixtureJson('399006.day.json'), 'sz399006');
    const mismatched = compareProductProfile({
      profile: PROFILE_159915,
      indexLevels: priceSeries,
      indexCode: '399006',
      indexReturnType: 'price_return',
      requiredIndexReturnType: 'total_return',
    });
    expect(mismatched.trackingDeviation).toBeUndefined();
    expect(mismatched.trackingError).toBeUndefined();
    const reasons = mismatched.missing.filter((m) => m.field === 'trackingDeviation' || m.field === 'trackingError');
    expect(reasons).toHaveLength(2);
    for (const entry of reasons) expect(entry.reason).toContain('指数收益口径不一致');

    const unavailable = compareProductProfile({
      profile: PROFILE_159915,
      indexCode: '399006',
      indexReturnType: 'total_return',
      requiredIndexReturnType: 'total_return',
      indexLevelsUnavailableReason: 'CNI/399006 net_total_return 未核实',
    });
    expect(unavailable.trackingDeviation).toBeUndefined();
    expect(unavailable.trackingError).toBeUndefined();
    expect(unavailable.missing.some((m) => m.field === 'trackingDeviation' && m.reason.includes('缺少同口径指数水平序列'))).toBe(true);
  });
});
