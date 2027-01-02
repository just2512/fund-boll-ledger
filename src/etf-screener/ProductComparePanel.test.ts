import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import ScannerResultsPanel, { buildVirtualLayout, visibleRange, type EvaluatedScanRow, type ScannerSummary } from './ScannerResultsPanel';
import ProductComparePanel, {
  MISSING,
  PRODUCT_COMPARE_DISCLAIMER,
  ProductCompareResults,
  buildProductCompareView,
  describeTotalReturnSeries,
  evaluateCompareSelection,
  fetchSelectedIndexLevels,
  fetchSelectedProductProfiles,
  feeStatusOf,
  formatAnnualizedReturn,
  formatFeeEvidenceSource,
  formatIndexProvenance,
  formatTrackingDeviation,
  formatTrackingError,
  isVerifiedComparableGroup,
  missingReason,
  toggleSelectedCode,
  type FetchFundProductProfiles,
  type FetchIndexLevels,
} from './ProductComparePanel';
import { groupByIndex, type IndexGroup } from './group-by-index';
import { parseFundProductProfile, type FundProductFetchResult, type FundProductProfile } from './fund-product-source';
import { fetchIndexLevels as fetchIndexLevelsWithFetch, parseTencentIndexKlines, type IndexLevelMetadata, type IndexLevelResult } from './index-level-source';
import { ANNUALIZATION_TRADING_DAYS, compareProductProfile, type ProductCompareResult } from './product-compare-runtime';
import type { LevelPoint } from './product-compare';
import type { OverallVerdict, PeriodVerdict } from './filter';
import type { EtfBenchmarkMetadata, EtfScanRow, EtfScanSnapshot, PeriodKey } from './types';

const FIXTURE_DIR = new URL('./__fixtures__/p9-product-compare/', import.meta.url);
const fixture = (name: string): string => readFileSync(new URL(name, FIXTURE_DIR), 'utf8');

function fixtureProfile(code: string): FundProductProfile {
  return parseFundProductProfile({
    code,
    pingzhongJs: fixture(`${code}.pingzhong.trimmed.js`),
    feeHtml: fixture(`${code}.jjfl.trimmed.html`),
    fetchedAt: '2026-12-29T16:00:00.000Z',
    profileUrl: `https://fund.eastmoney.com/pingzhongdata/${code}.js`,
    feeUrl: `https://fundf10.eastmoney.com/jjfl_${code}.html`,
  });
}

const PROFILE_510300 = fixtureProfile('510300');
const PROFILE_159915 = fixtureProfile('159915');
const PROFILE_511990 = fixtureProfile('511990');
const PROFILE_511660 = fixtureProfile('511660');
const REAL_INDEX_000300 = parseTencentIndexKlines(
  JSON.parse(readFileSync(new URL('./__fixtures__/p9-index-levels/000300.day.json', import.meta.url), 'utf8')) as unknown,
  'sh000300',
);

function profile(overrides: Partial<FundProductProfile> = {}): FundProductProfile {
  return {
    code: '159999',
    name: '测试ETF',
    fees: {},
    sources: { profileUrl: 'local://profile', feeUrl: 'local://fee' },
    fetchedAt: '2026-12-30T00:00:00.000Z',
    missing: [],
    ...overrides,
  };
}

const L = (date: string, value: number): LevelPoint => ({ date, value });

function bench(o: Partial<EtfBenchmarkMetadata> = {}): EtfBenchmarkMetadata {
  return {
    verification: 'verified',
    indexProvider: 'CSI',
    indexCode: '000300',
    indexName: '沪深300',
    indexMethodologyVersion: '2020-06',
    returnType: 'price_return',
    currency: 'CNY',
    fxHedged: false,
    strategyType: 'passive',
    replicationMethod: 'full',
    ...o,
  };
}

function scanRow(code: string, name: string, benchmark?: EtfBenchmarkMetadata): EtfScanRow {
  const period = (key: PeriodKey) => ({
    period: key,
    status: 'ready' as const,
    dif: 0.1,
    dea: 0.05,
    barCount: 5,
    provisional: false,
    historyTail: [],
  });
  return {
    code,
    name,
    exchange: 'SH',
    assetClass: 'stock',
    marketScope: 'domestic',
    instrumentStatus: 'active',
    benchmark,
    periods: { monthly: period('monthly'), weekly: period('weekly'), daily: period('daily') },
    fetchedAt: '2026-12-30T00:00:00Z',
    issues: [],
  };
}

function groupOf(rows: EtfScanRow[]): IndexGroup {
  return {
    indexProvider: 'CSI',
    indexCode: '000300',
    indexMethodologyVersion: '2020-06',
    returnType: 'price_return',
    currency: 'CNY',
    fxHedged: false,
    rows,
  };
}

function collectText(markup: string): string {
  return markup.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
}

describe('P9 产品比较 UI：仅核验同指数组可比较', () => {
  it('groupByIndex 只把 verified 行放入 groups；未核验行走 unresolved，不提供比较', () => {
    const verifiedRow = scanRow('510300', '沪深300ETF', bench());
    const pendingRow = scanRow('510301', '待核验ETF', bench({ verification: 'pending' }));
    const conflictRow = scanRow('510302', '冲突ETF', bench({ verification: 'conflict' }));
    const result = groupByIndex([verifiedRow, pendingRow, conflictRow]);
    expect(result.groups).toHaveLength(1);
    expect(isVerifiedComparableGroup(result.groups[0])).toBe(true);
    expect(result.unresolved.map((row) => row.code)).toEqual(['510301', '510302']);
  });

  it('未核验组（即使传入面板）只显示未核验说明，不出现选择/请求/比较控件', () => {
    const fetchProfiles = vi.fn<FetchFundProductProfiles>();
    const group = groupOf([scanRow('510301', '待核验ETF', bench({ verification: 'pending' }))]);
    expect(isVerifiedComparableGroup(group)).toBe(false);
    const markup = renderToStaticMarkup(createElement(ProductComparePanel, { group, fetchProfiles }));
    expect(markup).toContain('data-testid="product-compare-unverified"');
    expect(markup).toContain('未通过核验');
    expect(markup).not.toContain('product-compare-select');
    expect(markup).not.toContain('product-compare-fetch');
    expect(markup).not.toContain('product-compare-table');
    expect(fetchProfiles).not.toHaveBeenCalled();
  });

  it('空组不开放比较', () => {
    expect(isVerifiedComparableGroup(groupOf([]))).toBe(false);
  });
});

describe('P9 产品比较 UI：默认不选中、用户明确触发才请求', () => {
  it('默认渲染：无勾选、不发起请求、无比较结果', () => {
    const fetchProfiles = vi.fn<FetchFundProductProfiles>();
    const fetchIndexLevels = vi.fn<FetchIndexLevels>();
    const group = groupOf([
      scanRow('510300', '沪深300ETF', bench()),
      scanRow('159915', '创业板ETF', bench({ indexCode: '399006' })),
    ]);
    const markup = renderToStaticMarkup(createElement(ProductComparePanel, { group, fetchProfiles, fetchIndexLevels }));
    expect(markup).toContain('data-testid="product-compare-select-510300"');
    expect(markup).toContain('data-testid="product-compare-select-159915"');
    expect(markup).not.toContain('checked');
    expect(markup).toContain('data-testid="product-compare-fetch"');
    expect(markup).toContain('获取所选产品资料');
    expect(markup).not.toContain('product-compare-results');
    expect(markup).toContain(PRODUCT_COMPARE_DISCLAIMER);
    expect(fetchProfiles).not.toHaveBeenCalled();
    expect(fetchIndexLevels).not.toHaveBeenCalled();
  });

  it('选择门槛：0/1 只不执行比较，≥2 只才允许；只保留本组代码并去重', () => {
    const allowed = ['510300', '159915', '510500'];
    expect(evaluateCompareSelection([], allowed)).toMatchObject({ codes: [], canFetch: false });
    expect(evaluateCompareSelection([], allowed).message).toContain('至少两只');
    const one = evaluateCompareSelection(['510300'], allowed);
    expect(one.canFetch).toBe(false);
    expect(one.message).toContain('至少选择两只');
    expect(one.message).toContain('不会自动请求');
    const two = evaluateCompareSelection(['510300', '159915'], allowed);
    expect(two).toEqual({ codes: ['510300', '159915'], canFetch: true });
    const dup = evaluateCompareSelection(['510300', '510300'], allowed);
    expect(dup.canFetch).toBe(false);
    const outsider = evaluateCompareSelection(['510300', '999999'], allowed);
    expect(outsider.canFetch).toBe(false);
    expect(outsider.codes).toEqual(['510300']);
    const filtered = evaluateCompareSelection(['510300', '999999', '159915'], allowed);
    expect(filtered).toEqual({ codes: ['510300', '159915'], canFetch: true });
  });

  it('toggleSelectedCode 返回新 Set，不修改原集合', () => {
    const original = new Set<string>();
    const added = toggleSelectedCode(original, '510300');
    expect(original.size).toBe(0);
    expect([...added]).toEqual(['510300']);
    const removed = toggleSelectedCode(added, '510300');
    expect([...removed]).toEqual([]);
    expect([...added]).toEqual(['510300']);
  });

  it('未达门槛时 fetchSelectedProductProfiles 不调用 fetchProfiles', async () => {
    const fetchProfiles = vi.fn<FetchFundProductProfiles>();
    const none = await fetchSelectedProductProfiles([], ['510300', '159915'], { fetchProfiles });
    expect(none.requested).toEqual([]);
    expect(none.results.size).toBe(0);
    const one = await fetchSelectedProductProfiles(['510300'], ['510300', '159915'], { fetchProfiles });
    expect(one.requested).toEqual([]);
    expect(one.results.size).toBe(0);
    const outsiderOnly = await fetchSelectedProductProfiles(['510300', '999999'], ['510300', '159915'], { fetchProfiles });
    expect(outsiderOnly.requested).toEqual([]);
    expect(fetchProfiles).not.toHaveBeenCalled();
  });

  it('达到门槛后只请求所选代码，透传 AbortSignal，并保持结果顺序', async () => {
    const profile510300 = profile({ code: '510300', name: '沪深300ETF' });
    const profile159915 = profile({ code: '159915', name: '创业板ETF' });
    const returned = new Map<string, FundProductFetchResult>([
      ['159915', { code: '159915', ok: true, profile: profile159915 }],
      ['510300', { code: '510300', ok: true, profile: profile510300 }],
    ]);
    const fetchProfiles = vi.fn<FetchFundProductProfiles>().mockResolvedValue(returned);
    const controller = new AbortController();
    const outcome = await fetchSelectedProductProfiles(
      new Set(['510300', '159915']),
      ['510300', '159915', '510500'],
      { fetchProfiles, signal: controller.signal },
    );
    expect(fetchProfiles).toHaveBeenCalledTimes(1);
    expect(fetchProfiles).toHaveBeenCalledWith(['510300', '159915'], { signal: controller.signal });
    expect(outcome.requested).toEqual(['510300', '159915']);
    expect([...outcome.results.keys()]).toEqual(['510300', '159915']);
    expect(outcome.results.get('510300')?.ok).toBe(true);
  });

  it('单只失败隔离：一只成功一只失败时结果都保留，错误可展示', async () => {
    const fetched = new Map<string, FundProductFetchResult>([
      ['510300', { code: '510300', ok: true, profile: PROFILE_510300 }],
      ['159915', { code: '159915', ok: false, error: '基金资料(pingzhongdata) HTTP 500' }],
    ]);
    const fetchProfiles = vi.fn<FetchFundProductProfiles>().mockResolvedValue(fetched);
    const outcome = await fetchSelectedProductProfiles(['510300', '159915'], ['510300', '159915'], { fetchProfiles });
    expect(outcome.results.get('510300')?.ok).toBe(true);
    expect(outcome.results.get('159915')).toEqual({ code: '159915', ok: false, error: '基金资料(pingzhongdata) HTTP 500' });
    const view = buildProductCompareView(outcome.results);
    expect(view.rows.map((row) => row.code)).toEqual(['510300']);
    expect(view.failures).toEqual([{ code: '159915', error: '基金资料(pingzhongdata) HTTP 500' }]);
  });

  it('批量请求整体抛错时降级为逐只失败条目，不吞掉错误', async () => {
    const fetchProfiles = vi.fn<FetchFundProductProfiles>().mockRejectedValue(new Error('网络不可用'));
    const outcome = await fetchSelectedProductProfiles(['510300', '159915'], ['510300', '159915'], { fetchProfiles });
    expect(outcome.results.get('510300')).toEqual({ code: '510300', ok: false, error: '资料请求失败：网络不可用' });
    expect(outcome.results.get('159915')).toEqual({ code: '159915', ok: false, error: '资料请求失败：网络不可用' });
  });

  it('fetchSelectedIndexLevels：仅核验组请求，按产品总收益口径请求 total_return；口径不一致/抛错转失败', async () => {
    const success: IndexLevelResult = {
      ok: true,
      series: REAL_INDEX_000300,
      metadata: {
        indexProvider: 'CSI',
        indexCode: '000300',
        seriesCode: 'H00300',
        returnType: 'total_return',
        sourceId: 'csindex',
        url: 'https://www.csindex.com.cn/csindex-home/perf/index-perf?indexCode=H00300',
        httpStatus: 200,
        responseBytes: 512,
        responseSha256: 'a'.repeat(64),
        fetchedAt: '2026-12-30T00:00:00.000Z',
      },
    };
    const fetchIndexLevels = vi.fn<FetchIndexLevels>().mockResolvedValue(success);
    const controller = new AbortController();
    const group = groupOf([scanRow('510300', '沪深300ETF', bench()), scanRow('510310', '沪深300ETF', bench())]);
    const result = await fetchSelectedIndexLevels(group, { fetchIndexLevels, signal: controller.signal });
    expect(result).toEqual(success);
    // group.returnType 是基准价格口径，但产品序列为复权净值总收益 → 必须请求 total_return 序列。
    expect(fetchIndexLevels).toHaveBeenCalledWith(
      { indexProvider: 'CSI', indexCode: '000300', returnType: 'total_return' },
      { signal: controller.signal },
    );

    const unverified = groupOf([scanRow('510301', '待核验ETF', bench({ verification: 'pending' }))]);
    const skipped = await fetchSelectedIndexLevels(unverified, { fetchIndexLevels });
    expect(skipped.ok).toBe(false);
    expect(fetchIndexLevels).toHaveBeenCalledTimes(1);

    const priceResponse: IndexLevelResult = {
      ...success,
      metadata: { ...success.metadata, seriesCode: '000300', returnType: 'price_return' },
    };
    const priceMock = vi.fn<FetchIndexLevels>().mockResolvedValue(priceResponse);
    const mismatch = await fetchSelectedIndexLevels(group, { fetchIndexLevels: priceMock });
    expect(mismatch.ok).toBe(false);
    if (mismatch.ok) return;
    expect(mismatch.error).toContain('口径不一致');
    expect(mismatch.error).toContain('不混用价格/总收益口径');

    const throwing = vi.fn<FetchIndexLevels>().mockRejectedValue(new Error('network down'));
    const thrown = await fetchSelectedIndexLevels(group, { fetchIndexLevels: throwing });
    expect(thrown.ok).toBe(false);
    if (thrown.ok) return;
    expect(thrown.error).toContain('network down');
  });

  it('verified 000016 价格基准组：请求并接受 H00016 全收益序列并完成 TD/TE', async () => {
    const h00016: LevelPoint[] = [
      L('2026-11-26', 4800), L('2026-11-27', 4820), L('2026-11-30', 4810),
      L('2026-12-01', 4840), L('2026-12-02', 4860), L('2026-12-03', 4850),
    ];
    const totalReturn: IndexLevelResult = {
      ok: true,
      series: h00016,
      metadata: {
        indexProvider: 'CSI',
        indexCode: '000016',
        seriesCode: 'H00016',
        returnType: 'total_return',
        sourceId: 'csindex',
        url: 'https://www.csindex.com.cn/csindex-home/perf/index-perf?indexCode=H00016',
        httpStatus: 200,
        responseBytes: 640,
        responseSha256: 'b'.repeat(64),
        fetchedAt: '2026-12-30T00:00:00.000Z',
      },
    };
    const fetchIndexLevels = vi.fn<FetchIndexLevels>().mockResolvedValue(totalReturn);
    const bench000016 = (): EtfBenchmarkMetadata => bench({
      indexCode: '000016',
      indexName: '上证50指数',
      indexMethodologyVersion: '版本号V1.1',
      returnType: 'price_return',
      currency: '人民币',
      fxHedged: false,
    });
    const group: IndexGroup = {
      indexProvider: 'CSI',
      indexCode: '000016',
      indexMethodologyVersion: '版本号V1.1',
      returnType: 'price_return',
      currency: '人民币',
      fxHedged: false,
      rows: [scanRow('510050', '上证50ETF', bench000016()), scanRow('510100', '上证50ETF', bench000016())],
    };
    expect(isVerifiedComparableGroup(group)).toBe(true);
    const result = await fetchSelectedIndexLevels(group, { fetchIndexLevels });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(fetchIndexLevels).toHaveBeenCalledWith(
      { indexProvider: 'CSI', indexCode: '000016', returnType: 'total_return' },
      { signal: undefined },
    );

    const etfSeries: LevelPoint[] = [
      L('2026-11-26', 2.7), L('2026-11-27', 2.72), L('2026-11-30', 2.73),
      L('2026-12-01', 2.77), L('2026-12-02', 2.79), L('2026-12-03', 2.78),
    ];
    const results = new Map<string, FundProductFetchResult>([
      ['510050', { code: '510050', ok: true, profile: profile({ code: '510050', name: '上证50ETF', totalReturnSeries: etfSeries }) }],
    ]);
    const view = buildProductCompareView(results, {
      levels: result.series,
      indexCode: group.indexCode,
      indexReturnType: result.metadata.returnType,
      requiredReturnType: 'total_return',
    });
    expect(view.rows[0].result.trackingDeviation).toBeDefined();
    expect(view.rows[0].result.trackingError).toBeDefined();
    expect(view.rows[0].result.missing.some((m) => m.field === 'trackingDeviation' || m.field === 'trackingError')).toBe(false);
  });

  it('verified 950580 无 priceReturn 组：按生产解析请求 CSIndex 950580CNY010 total_return，TD/TE 正常；指数失败只让 TD/TE MISSING', async () => {
    const csindexResponse = {
      code: '200',
      msg: 'Success',
      data: [
        { tradeDate: '20261126', indexCode: '950580CNY010', close: 1780 },
        { tradeDate: '20261127', indexCode: '950580CNY010', close: 1790 },
        { tradeDate: '20261130', indexCode: '950580CNY010', close: 1785 },
        { tradeDate: '20261201', indexCode: '950580CNY010', close: 1816.63 },
      ],
    };
    const bodyText = JSON.stringify(csindexResponse);
    const requestedUrls: string[] = [];
    const productionFetch: FetchIndexLevels = (request, options) => fetchIndexLevelsWithFetch(request, {
      ...options,
      fetchImpl: async (input) => {
        requestedUrls.push(String(input));
        return new Response(bodyText, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const bench950580 = (): EtfBenchmarkMetadata => bench({
      indexCode: '950580',
      indexName: '上证580指数',
      indexMethodologyVersion: '版本号V1.0',
      returnType: 'price_return',
      currency: '人民币',
      fxHedged: false,
    });
    const group: IndexGroup = {
      indexProvider: 'CSI',
      indexCode: '950580',
      indexMethodologyVersion: '版本号V1.0',
      returnType: 'price_return',
      currency: '人民币',
      fxHedged: false,
      rows: [scanRow('530100', '上证580ETF', bench950580()), scanRow('530530', '上证580ETF', bench950580())],
    };
    expect(isVerifiedComparableGroup(group)).toBe(true);
    const result = await fetchSelectedIndexLevels(group, { fetchIndexLevels: productionFetch });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(requestedUrls).toHaveLength(1);
    expect(new URL(requestedUrls[0]).searchParams.get('indexCode')).toBe('950580CNY010');
    expect(result.metadata).toMatchObject({
      indexProvider: 'CSI',
      indexCode: '950580',
      seriesCode: '950580CNY010',
      returnType: 'total_return',
      sourceId: 'csindex',
      httpStatus: 200,
      responseBytes: Buffer.byteLength(bodyText, 'utf8'),
      responseSha256: createHash('sha256').update(Buffer.from(bodyText, 'utf8')).digest('hex'),
    });
    expect(result.metadata.url).toBe(requestedUrls[0]);

    const etfSeries: LevelPoint[] = [
      L('2026-11-26', 1.0), L('2026-11-27', 1.006), L('2026-11-30', 1.004), L('2026-12-01', 1.022),
    ];
    const results = new Map<string, FundProductFetchResult>([
      ['530100', { code: '530100', ok: true, profile: profile({ code: '530100', name: '上证580ETF', totalReturnSeries: etfSeries }) }],
      ['530530', { code: '530530', ok: true, profile: profile({ code: '530530', name: '上证580ETF', totalReturnSeries: etfSeries }) }],
    ]);
    const view = buildProductCompareView(results, {
      levels: result.series,
      indexCode: group.indexCode,
      indexReturnType: result.metadata.returnType,
      requiredReturnType: 'total_return',
      metadata: result.metadata,
    });
    expect(view.failures).toEqual([]);
    expect(view.rows).toHaveLength(2);
    expect(view.indexProvenance).toEqual(result.metadata);
    for (const row of view.rows) {
      expect(row.result.trackingDeviation).toBeDefined();
      expect(row.result.trackingError).toBeDefined();
      expect(row.result.indexProvenance).toEqual(result.metadata);
      expect(row.result.missing.some((m) => m.field === 'trackingDeviation' || m.field === 'trackingError')).toBe(false);
    }

    // 指数失败（如 price_return 未核实）只影响 TD/TE，不影响产品行与单只失败隔离。
    const failing = vi.fn<FetchIndexLevels>().mockResolvedValue({
      ok: false,
      code: '950580',
      error: '未核实 CSI/950580 的 price_return 价格指数代码映射（不猜测 market/secid 或腾讯代码，不把总收益指数冒充价格指数）',
    });
    const failedIndex = await fetchSelectedIndexLevels(group, { fetchIndexLevels: failing });
    expect(failedIndex.ok).toBe(false);
    const failedView = buildProductCompareView(new Map<string, FundProductFetchResult>([
      ...results,
      ['530999', { code: '530999', ok: false, error: 'HTTP 503' }],
    ]), failedIndex.ok ? undefined : {
      indexCode: group.indexCode,
      requiredReturnType: 'total_return',
      unavailableReason: failedIndex.error,
    });
    expect(failedView.rows).toHaveLength(2);
    expect(failedView.failures).toEqual([{ code: '530999', error: 'HTTP 503' }]);
    for (const row of failedView.rows) {
      expect(row.result.trackingDeviation).toBeUndefined();
      expect(row.result.trackingError).toBeUndefined();
      expect(missingReason(row.result, 'trackingDeviation')).toContain('未核实 CSI/950580');
    }
  });

  it('资料源漏返回某只代码时标记该只失败，不伪造成功', async () => {
    const fetched = new Map<string, FundProductFetchResult>([
      ['510300', { code: '510300', ok: true, profile: PROFILE_510300 }],
    ]);
    const fetchProfiles = vi.fn<FetchFundProductProfiles>().mockResolvedValue(fetched);
    const outcome = await fetchSelectedProductProfiles(['510300', '159915'], ['510300', '159915'], { fetchProfiles });
    expect(outcome.results.get('159915')?.ok).toBe(false);
  });
});

describe('P9 产品比较 UI：指数序列来源证据与 MISSING 原因', () => {
  const PROVENANCE_METADATA = {
    indexProvider: 'CSI',
    indexCode: '950580',
    seriesCode: '950580CNY010',
    returnType: 'total_return' as const,
    sourceId: 'csindex' as const,
    url: 'https://www.csindex.com.cn/csindex-home/perf/index-perf?indexCode=950580CNY010&startDate=19900101&endDate=20991231',
    httpStatus: 200,
    responseBytes: 2048,
    responseSha256: 'c'.repeat(64),
    fetchedAt: '2026-12-31T03:04:05.000Z',
  };
  const INDEX_LEVELS: LevelPoint[] = [
    L('2026-11-26', 1.0), L('2026-11-27', 1.01), L('2026-11-30', 1.02), L('2026-12-01', 1.03),
  ];
  const results = (): Map<string, FundProductFetchResult> => new Map<string, FundProductFetchResult>([
    ['530100', { code: '530100', ok: true, profile: profile({ code: '530100', name: '上证580ETF', totalReturnSeries: INDEX_LEVELS }) }],
  ]);

  it('SSR 展示 seriesCode/机构代码/口径/sourceId/URL/HTTP/SHA-256/fetchedAt，全部来自实际 metadata', () => {
    const view = buildProductCompareView(results(), {
      levels: INDEX_LEVELS,
      indexCode: '950580',
      indexReturnType: 'total_return',
      requiredReturnType: 'total_return',
      metadata: PROVENANCE_METADATA,
    });
    expect(view.indexProvenance).toEqual(PROVENANCE_METADATA);
    expect(view.indexProvenanceMissingReason).toBeUndefined();
    expect(view.rows[0].result.indexProvenance).toEqual(PROVENANCE_METADATA);
    expect(formatIndexProvenance(view.indexProvenance!)).toContain(`SHA-256：${'c'.repeat(64)}`);

    const markup = renderToStaticMarkup(createElement(ProductCompareResults, { view }));
    expect(markup).toContain('data-testid="index-source-provenance"');
    expect(markup).not.toContain('data-testid="index-source-missing"');
    const text = collectText(markup);
    for (const fragment of [
      'CSI/950580',
      '950580CNY010',
      'total_return',
      'csindex',
      'www.csindex.com.cn/csindex-home/perf/index-perf',
      'HTTP 200',
      '原始响应字节：2048',
      'c'.repeat(64),
      '2026-12-31T03:04:05.000Z',
    ]) {
      expect(text).toContain(fragment);
    }
    // 仍不排名/不推荐/不按 MACD 评分：结果表不出现排名/评分/推荐列。
    expect(markup).not.toMatch(/排名|推荐|MACD 评分/);
  });

  it('口径不一致（收到 price_return ≠ 要求总收益口径）：不展示来源证据，TD/TE MISSING，视图显示 MISSING 原因', () => {
    const view = buildProductCompareView(results(), {
      levels: INDEX_LEVELS,
      indexCode: '950580',
      indexReturnType: 'price_return',
      requiredReturnType: 'total_return',
      metadata: { ...PROVENANCE_METADATA, returnType: 'price_return' },
    });
    expect(view.indexProvenance).toBeUndefined();
    expect(view.rows[0].result.indexProvenance).toBeUndefined();
    expect(view.rows[0].result.trackingDeviation).toBeUndefined();
    expect(view.rows[0].result.trackingError).toBeUndefined();
    expect(view.indexProvenanceMissingReason).toContain('不展示来源证据');
    const markup = renderToStaticMarkup(createElement(ProductCompareResults, { view }));
    expect(markup).toContain('data-testid="index-source-missing"');
    expect(markup).not.toContain('data-testid="index-source-provenance"');
    expect(collectText(markup)).toContain(MISSING);
  });

  it('来源元数据不完整（缺 HTTP/SHA、非 2xx、0 字节）不展示假证据；比较只用同口径序列', () => {
    const incomplete: Array<typeof PROVENANCE_METADATA> = [
      { ...PROVENANCE_METADATA, httpStatus: 0 },
      { ...PROVENANCE_METADATA, httpStatus: 503 },
      { ...PROVENANCE_METADATA, responseSha256: 'not-a-sha' },
      { ...PROVENANCE_METADATA, responseSha256: 'C'.repeat(64) },
      { ...PROVENANCE_METADATA, responseBytes: 0 },
      { ...PROVENANCE_METADATA, url: '' },
      { ...PROVENANCE_METADATA, fetchedAt: '' },
    ];
    for (const metadata of incomplete) {
      const view = buildProductCompareView(results(), {
        levels: INDEX_LEVELS,
        indexCode: '950580',
        indexReturnType: 'total_return',
        requiredReturnType: 'total_return',
        metadata,
      });
      expect(view.indexProvenance).toBeUndefined();
      expect(view.rows[0].result.indexProvenance).toBeUndefined();
      expect(view.indexProvenanceMissingReason).toBeTruthy();
      expect(view.rows[0].result.trackingDeviation).toBeDefined();
      const markup = renderToStaticMarkup(createElement(ProductCompareResults, { view }));
      expect(markup).toContain('data-testid="index-source-missing"');
      expect(markup).not.toContain('data-testid="index-source-provenance"');
      expect(markup).not.toContain('c'.repeat(64));
    }
  });

  it('指数获取失败/缺失：UI 明确显示 MISSING 原因，不展示 HTTP/SHA 假值', () => {
    const unavailable = buildProductCompareView(results(), {
      indexCode: '950580',
      requiredReturnType: 'total_return',
      unavailableReason: '指数水平获取失败（csindex: 请求超时（15000ms）；csindex: 请求超时（15000ms））',
    });
    expect(unavailable.indexProvenance).toBeUndefined();
    expect(unavailable.indexProvenanceMissingReason).toContain('请求超时');
    expect(unavailable.rows[0].result.trackingDeviation).toBeUndefined();
    expect(unavailable.rows[0].result.trackingError).toBeUndefined();
    const markup = renderToStaticMarkup(createElement(ProductCompareResults, { view: unavailable }));
    expect(markup).toContain('data-testid="index-source-missing"');
    expect(markup).not.toContain('data-testid="index-source-provenance"');
    expect(markup).not.toContain('SHA-256：');
    expect(markup).not.toContain('HTTP 200');
    expect(collectText(markup)).toContain('请求超时');

    // 没有任何指数上下文时同样不伪造来源证据。
    const noContext = buildProductCompareView(results());
    expect(noContext.indexProvenance).toBeUndefined();
    expect(noContext.indexProvenanceMissingReason).toBeUndefined();
    const plain = renderToStaticMarkup(createElement(ProductCompareResults, { view: noContext }));
    expect(plain).not.toContain('product-compare-index-source');
  });

  it('399006 P5 六字段未核实保持 pending：未核验组不开放比较、不请求资料与指数水平', async () => {
    const fetchProfiles = vi.fn<FetchFundProductProfiles>();
    const fetchIndexLevels = vi.fn<FetchIndexLevels>();
    const cniBench = (): EtfBenchmarkMetadata => bench({
      indexProvider: 'CNI',
      indexCode: '399006',
      indexName: '创业板指数',
      verification: 'pending',
    });
    const group: IndexGroup = {
      indexProvider: 'CNI',
      indexCode: '399006',
      indexMethodologyVersion: '待核实',
      returnType: 'price_return',
      currency: '人民币',
      fxHedged: false,
      rows: [scanRow('159915', '创业板ETF', cniBench()), scanRow('159949', '创业板50ETF', cniBench())],
    };
    expect(isVerifiedComparableGroup(group)).toBe(false);
    const markup = renderToStaticMarkup(createElement(ProductComparePanel, { group, fetchProfiles, fetchIndexLevels }));
    expect(markup).toContain('data-testid="product-compare-unverified"');
    expect(markup).not.toContain('product-compare-fetch');
    expect(markup).not.toContain('product-compare-select');
    expect(markup).not.toContain('product-compare-table');
    expect(fetchProfiles).not.toHaveBeenCalled();
    expect(fetchIndexLevels).not.toHaveBeenCalled();

    const resolved = await fetchSelectedIndexLevels(group, { fetchIndexLevels });
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) expect(resolved.error).toContain('未通过核验');
    expect(fetchIndexLevels).not.toHaveBeenCalled();
  });
});

describe('P9 产品比较 UI：格式化与 MISSING 文案', () => {
  it('缺失费率/规模/序列/年化/TD/TE 全部显示 MISSING', () => {
    const result = compareProductProfile({ profile: profile() });
    expect(result.fees.display).toEqual({
      management: MISSING,
      custodian: MISSING,
      salesService: MISSING,
    });
    expect(result.scale).toBeUndefined();
    expect(missingReason(result, 'scale')).toBeTruthy();
    expect(describeTotalReturnSeries(undefined)).toBe(MISSING);
    expect(describeTotalReturnSeries([L('2026-01-02', 1)])).toBe(MISSING);
    expect(missingReason(result, 'totalReturnSeries')).toBeTruthy();
    expect(formatAnnualizedReturn(result)).toBe(MISSING);
    expect(formatTrackingDeviation(result)).toBe(MISSING);
    expect(formatTrackingError(result)).toBe(MISSING);
    expect(missingReason(result, 'annualizedReturn')).toBeTruthy();
    expect(missingReason(result, 'trackingDeviation')).toBeTruthy();
    expect(missingReason(result, 'trackingError')).toBeTruthy();
  });

  it('IOPV / 折溢价 / 流动性固定 MISSING 且有原因', () => {
    const result = compareProductProfile({ profile: PROFILE_510300 });
    expect(missingReason(result, 'iopv')).toBeTruthy();
    expect(missingReason(result, 'premiumDiscountPercent')).toBeTruthy();
    expect(missingReason(result, 'liquidity')).toBeTruthy();
    expect(result.unverified.every((entry) => entry.status === 'MISSING')).toBe(true);
  });

  it('有复权净值序列但无同口径指数水平时，TD/TE 显示 MISSING 并说明缺指数序列', () => {
    const result = compareProductProfile({ profile: PROFILE_510300 });
    expect(formatTrackingDeviation(result)).toBe(MISSING);
    expect(formatTrackingError(result)).toBe(MISSING);
    expect(missingReason(result, 'trackingDeviation')).toContain('同口径指数水平');
    expect(missingReason(result, 'trackingError')).toContain('同口径指数水平');
  });

  it('提供同口径指数水平时 view 中 TD/TE 真计算；缺失时 MISSING 且保留费用/规模/收益', () => {
    const results = new Map<string, FundProductFetchResult>([
      ['510300', { code: '510300', ok: true, profile: PROFILE_510300 }],
    ]);
    const withIndex = buildProductCompareView(results, {
      levels: REAL_INDEX_000300,
      indexCode: '000300',
      indexReturnType: 'price_return',
      requiredReturnType: 'price_return',
    });
    const computed = withIndex.rows[0].result;
    expect(computed.trackingDeviation).toBeDefined();
    expect(computed.trackingDeviation!.n).toBe(24);
    expect(computed.trackingError).toBeDefined();
    expect(Number.isFinite(computed.trackingError!)).toBe(true);
    expect(missingReason(computed, 'trackingDeviation')).toBeUndefined();
    expect(missingReason(computed, 'trackingError')).toBeUndefined();

    const unavailable = buildProductCompareView(results, {
      indexCode: '000300',
      requiredReturnType: 'price_return',
      unavailableReason: '指数水平获取失败（eastmoney: HTTP 503）',
    });
    const missingRow = unavailable.rows[0].result;
    expect(missingRow.fees.display.management).toBe('0.15%（每年）');
    expect(missingRow.fees.display.custodian).toBe('0.05%（每年）');
    expect(missingRow.scale?.scaleYi).toBe(1068.79);
    expect(missingRow.annualizedReturn).toBeDefined();
    expect(describeTotalReturnSeries(PROFILE_510300.totalReturnSeries)).not.toBe(MISSING);
    expect(missingRow.trackingDeviation).toBeUndefined();
    expect(missingRow.trackingError).toBeUndefined();
    expect(missingReason(missingRow, 'trackingDeviation')).toContain('指数水平获取失败');
    expect(missingReason(missingRow, 'trackingError')).toContain('指数水平获取失败');
    expect(missingReason(missingRow, 'iopv')).toBeTruthy();

    const mixedBasis = buildProductCompareView(results, {
      levels: REAL_INDEX_000300,
      indexCode: '000300',
      indexReturnType: 'price_return',
      requiredReturnType: 'total_return',
    });
    expect(mixedBasis.rows[0].result.trackingDeviation).toBeUndefined();
    expect(mixedBasis.rows[0].result.trackingError).toBeUndefined();
    expect(mixedBasis.rows[0].result.annualizedReturn).toBeDefined();
    expect(missingReason(mixedBasis.rows[0].result, 'trackingDeviation')).toContain('口径不一致');
    expect(missingReason(mixedBasis.rows[0].result, 'trackingError')).toContain('不混用');
  });

  it('SSR 结果表：提供指数水平时 TD/TE 显示计算值，IOPV/折溢价/流动性仍 MISSING', () => {
    const results = new Map<string, FundProductFetchResult>([
      ['510300', { code: '510300', ok: true, profile: PROFILE_510300 }],
    ]);
    const view = buildProductCompareView(results, {
      levels: REAL_INDEX_000300,
      indexCode: '000300',
      indexReturnType: 'price_return',
      requiredReturnType: 'price_return',
    });
    const markup = renderToStaticMarkup(createElement(ProductCompareResults, { view }));
    expect(markup).not.toMatch(/data-testid="510300-td"[^>]*>MISSING/);
    expect(markup).not.toMatch(/data-testid="510300-te"[^>]*>MISSING/);
    expect(markup).toMatch(/data-testid="510300-td"[^>]*>[^<]*%/);
    expect(markup).toMatch(/data-testid="510300-te"[^>]*>[^<]*%/);
    expect(markup).toMatch(/data-testid="510300-iopv"[^>]*>MISSING/);
    expect(markup).toMatch(/data-testid="510300-premium-discount"[^>]*>MISSING/);
    expect(markup).toMatch(/data-testid="510300-liquidity"[^>]*>MISSING/);
  });

  it('费率/规模/复权净值收益序列/年化使用 252 交易日因子展示', () => {
    const result = compareProductProfile({ profile: PROFILE_510300 });
    expect(result.fees.display.management).toBe('0.15%（每年）');
    expect(result.fees.display.custodian).toBe('0.05%（每年）');
    expect(result.fees.display.salesService).toBe(MISSING);
    expect(result.scale?.display).toContain('亿元');
    expect(result.scale?.display).toContain('2026-09-30');

    const series = PROFILE_510300.totalReturnSeries!;
    const summary = describeTotalReturnSeries(series);
    expect(summary).not.toBe(MISSING);
    expect(summary).toContain('期');
    expect(summary).toContain('累计总收益');
    expect(summary).toContain(series[0].date);
    expect(summary).toContain(series[series.length - 1].date);
    const expectedTotal = ((series[series.length - 1].value / series[0].value - 1) * 100).toFixed(2);
    expect(summary).toContain(`${expectedTotal}%`);

    const annualized = formatAnnualizedReturn(result);
    expect(annualized).not.toBe(MISSING);
    expect(annualized).toContain(`${ANNUALIZATION_TRADING_DAYS} 交易日年化`);
  });

  it('有值时 TD/TE 按百分数展示', () => {
    const result = {
      ...compareProductProfile({ profile: profile() }),
      trackingDeviation: { signed: 0.0123, absolute: 0.0123, startDate: '2026-01-02', endDate: '2026-06-30', n: 120 },
      trackingError: 0.0456,
    };
    expect(formatTrackingDeviation(result)).toContain('1.23%');
    expect(formatTrackingDeviation(result)).toContain('n=120');
    expect(formatTrackingError(result)).toContain('4.56%');
    expect(formatTrackingError(result)).toContain('252 交易日年化');
  });
});

describe('P9 产品比较 UI：结果展示不排名、不推荐、无 MACD 打分', () => {
  it('view 行不含排名/评分字段，保持输入（选择）顺序', () => {
    const results = new Map<string, FundProductFetchResult>([
      ['159915', { code: '159915', ok: true, profile: PROFILE_159915 }],
      ['510300', { code: '510300', ok: true, profile: PROFILE_510300 }],
    ]);
    const view = buildProductCompareView(results);
    expect(view.rows.map((row) => row.code)).toEqual(['159915', '510300']);
    for (const row of view.rows) {
      const keys = Object.keys(row);
      expect(keys).not.toEqual(expect.arrayContaining(['rank']));
      expect(keys.some((key) => /rank|score|recommend/i.test(key))).toBe(false);
    }
  });

  it('SSR 费率证据：511990 显示 0.00%（每年）、510300 未披露 MISSING，parse_error/fetch_error 原因与状态可区分，并展示来源/日期/单位', () => {
    const baseEvidence = {
      unit: '%（每年）' as const,
      fetchedAt: '2026-12-31T00:00:00.000Z',
    };
    const parseErrorProfile = profile({
      code: '510301',
      name: '解析失败ETF',
      fees: { managementPercentPerYear: 0.15, custodianPercentPerYear: 0.05 },
      feeEvidence: [
        { field: 'managementPercentPerYear', label: '管理费率', status: 'disclosed', percentPerYear: 0.15, sourceUrl: 'https://fundf10.eastmoney.com/jjfl_510301.html', sourceEvidence: '0.15%（每年）', ...baseEvidence },
        { field: 'custodianPercentPerYear', label: '托管费率', status: 'disclosed', percentPerYear: 0.05, sourceUrl: 'https://fundf10.eastmoney.com/jjfl_510301.html', sourceEvidence: '0.05%（每年）', ...baseEvidence },
        { field: 'salesServicePercentPerYear', label: '销售服务费率', status: 'parse_error', sourceUrl: 'https://fundf10.eastmoney.com/jjfl_510301.html', sourceEvidence: '--', ...baseEvidence },
      ],
      missing: [{ field: 'fees.salesServicePercentPerYear', status: 'MISSING', reason: '费率页已读取但销售服务费率格式无法解析（原始内容：--）' }],
    });
    const fetchErrorProfile = profile({
      code: '510302',
      name: '抓取失败ETF',
      fees: {},
      feeEvidence: [
        { field: 'managementPercentPerYear', label: '管理费率', status: 'fetch_error', sourceUrl: 'https://fundf10.eastmoney.com/jjfl_510302.html', sourceEvidence: '基金费率(jjfl) HTTP 500', ...baseEvidence },
        { field: 'custodianPercentPerYear', label: '托管费率', status: 'fetch_error', sourceUrl: 'https://fundf10.eastmoney.com/jjfl_510302.html', sourceEvidence: '基金费率(jjfl) HTTP 500', ...baseEvidence },
        { field: 'salesServicePercentPerYear', label: '销售服务费率', status: 'fetch_error', sourceUrl: 'https://fundf10.eastmoney.com/jjfl_510302.html', sourceEvidence: '基金费率(jjfl) HTTP 500', ...baseEvidence },
      ],
      missing: [
        { field: 'fees.managementPercentPerYear', status: 'MISSING', reason: '费率页抓取失败：基金费率(jjfl) HTTP 500' },
        { field: 'fees.custodianPercentPerYear', status: 'MISSING', reason: '费率页抓取失败：基金费率(jjfl) HTTP 500' },
        { field: 'fees.salesServicePercentPerYear', status: 'MISSING', reason: '费率页抓取失败：基金费率(jjfl) HTTP 500' },
      ],
    });
    const results = new Map<string, FundProductFetchResult>([
      ['511990', { code: '511990', ok: true, profile: PROFILE_511990 }],
      ['510300', { code: '510300', ok: true, profile: PROFILE_510300 }],
      ['510301', { code: '510301', ok: true, profile: parseErrorProfile }],
      ['510302', { code: '510302', ok: true, profile: fetchErrorProfile }],
    ]);
    const view = buildProductCompareView(results);
    const markup = renderToStaticMarkup(createElement(ProductCompareResults, { view }));

    // 511990 真实 fixture：销售服务费率 0.00%（每年），disclosed
    expect(markup).toMatch(/data-testid="511990-sales-service"[^>]*data-fee-status="disclosed"[^>]*>0\.00%（每年）</);
    // 510300 真实 fixture：未披露 → MISSING，原因明确为未披露
    expect(markup).toMatch(/data-testid="510300-sales-service"[^>]*data-fee-status="absent"[^>]*>MISSING<small>（费率页已读取但未披露销售服务费率（运作费用表格无“销售服务费率”行））<\/small>/);
    // 解析失败与抓取失败原因、状态均不同
    expect(markup).toMatch(/data-testid="510301-sales-service"[^>]*data-fee-status="parse_error"[^>]*>MISSING<small>[^<]*格式无法解析/);
    expect(markup).toMatch(/data-testid="510302-sales-service"[^>]*data-fee-status="fetch_error"[^>]*>MISSING<small>[^<]*抓取失败/);
    expect(markup).not.toMatch(/data-testid="510301-sales-service"[^>]*data-fee-status="absent"/);
    expect(markup).not.toMatch(/data-testid="510302-sales-service"[^>]*data-fee-status="absent"/);

    // 费率来源/抓取时间/单位显式展示
    expect(markup).toContain('data-testid="product-compare-fee-source"');
    expect(markup).toContain('data-testid="fee-source-510300"');
    expect(markup).toContain('https://fundf10.eastmoney.com/jjfl_510300.html');
    expect(markup).toContain('2026-12-29T16:00:00.000Z');
    expect(markup).toContain('单位：%（每年）');

    expect(feeStatusOf(view.rows[0].result, 'salesServicePercentPerYear')).toBe('disclosed');
    expect(feeStatusOf(view.rows[1].result, 'salesServicePercentPerYear')).toBe('absent');
    expect(feeStatusOf(view.rows[2].result, 'salesServicePercentPerYear')).toBe('parse_error');
    expect(feeStatusOf(view.rows[3].result, 'salesServicePercentPerYear')).toBe('fetch_error');
    expect(formatFeeEvidenceSource(view.rows[1].result)).toContain('https://fundf10.eastmoney.com/jjfl_510300.html');

    // 真实 511660 非零 0.25% 同样可展示
    const nonzeroView = buildProductCompareView(new Map<string, FundProductFetchResult>([
      ['511660', { code: '511660', ok: true, profile: PROFILE_511660 }],
    ]));
    const nonzeroMarkup = renderToStaticMarkup(createElement(ProductCompareResults, { view: nonzeroView }));
    expect(nonzeroMarkup).toMatch(/data-testid="511660-sales-service"[^>]*data-fee-status="disclosed"[^>]*>0\.25%（每年）</);
  });

  it('SSR 结果表：缺失项显示 MISSING，单只失败隔离显示，无排名/推荐/MACD 评分列', () => {
    const results = new Map<string, FundProductFetchResult>([
      ['510300', { code: '510300', ok: true, profile: PROFILE_510300 }],
      ['159915', { code: '159915', ok: true, profile: profile({ code: '159915', name: '缺失测试ETF' }) }],
      ['510500', { code: '510500', ok: false, error: 'HTTP 503' }],
    ]);
    const view = buildProductCompareView(results);
    const markup = renderToStaticMarkup(createElement(ProductCompareResults, { view }));

    expect(markup).toContain('data-testid="product-compare-table"');
    expect(markup).toContain('data-testid="product-compare-row-510300"');
    expect(markup).toContain('data-testid="product-compare-row-159915"');
    expect(markup).toContain('data-testid="product-compare-failure-510500"');
    expect(markup).toContain('HTTP 503');

    // 510300：销售服务费未披露 → MISSING；TD/TE 缺同口径指数 → MISSING；IOPV/折溢价/流动性固定 MISSING
    expect(markup).toMatch(/data-testid="510300-sales-service"[^>]*>MISSING/);
    expect(markup).toMatch(/data-testid="510300-td"[^>]*>MISSING/);
    expect(markup).toMatch(/data-testid="510300-te"[^>]*>MISSING/);
    expect(markup).toMatch(/data-testid="510300-iopv"[^>]*>MISSING/);
    expect(markup).toMatch(/data-testid="510300-premium-discount"[^>]*>MISSING/);
    expect(markup).toMatch(/data-testid="510300-liquidity"[^>]*>MISSING/);
    expect(markup).toContain('同口径指数水平');

    // 159915：费率/规模/序列全缺 → 全部 MISSING（不填 0）
    expect(markup).toMatch(/data-testid="159915-management"[^>]*>MISSING/);
    expect(markup).toMatch(/data-testid="159915-custodian"[^>]*>MISSING/);
    expect(markup).toMatch(/data-testid="159915-sales-service"[^>]*>MISSING/);
    expect(markup).toMatch(/data-testid="159915-scale"[^>]*>MISSING/);
    expect(markup).toMatch(/data-testid="159915-total-return"[^>]*>MISSING/);
    expect(markup).toMatch(/data-testid="159915-annualized"[^>]*>MISSING/);

    const text = collectText(markup);
    expect(text).not.toMatch(/>\s*排名|排名\s*[:：]/);
    expect(text).not.toContain('综合评分');
    expect(text).not.toContain('推荐');
    expect(text).not.toContain('MACD');
    expect(text).not.toContain('打分');
  });

  it('非 ETF profile 的比较异常被隔离为失败条目，不抛出', () => {
    const results = new Map<string, FundProductFetchResult>([
      ['510300', { code: '510300', ok: true, profile: profile({ code: '510300', name: '沪深300ETF' }) }],
      ['159999', { code: '159999', ok: true, profile: profile({ code: '159999', name: '联接基金' }) }],
    ]);
    const view = buildProductCompareView(results);
    expect(view.rows.map((row) => row.code)).toEqual(['510300']);
    expect(view.failures).toHaveLength(1);
    expect(view.failures[0].code).toBe('159999');
    expect(view.failures[0].error).toContain('仅支持 ETF');
  });
});

describe('P9 产品比较 UI：ScannerResultsPanel 原有行为不被破坏', () => {
  function buildSnapshot(): EtfScanSnapshot {
    return {
      schemaVersion: 1,
      mode: 'confirmed',
      asOf: '2026-12-30',
      generatedAt: '2026-12-30T00:00:00Z',
      adjustment: 'none',
      macdFormulaVersion: 'v1',
      emaSeedPolicy: 'v1',
      aggregationVersion: 'v1',
      comparisonPolicyVersion: 'v1',
      sourceUniverseVersion: 'v1',
      rows: [
        scanRow('510300', '沪深300ETF', bench()),
        scanRow('510500', '中证500ETF', bench({ indexCode: '000905' })),
        { ...scanRow('510999', '异常标的', undefined), issues: ['历史数据缺失'] },
      ],
    };
  }

  it('平铺视图保持 summary/search/过滤/表格 testid、行操作与失败标的区', () => {
    const snapshot = buildSnapshot();
    const evaluated: EvaluatedScanRow[] = snapshot.rows.map((row) => ({
      row,
      ev: {
        overall: 'match' as OverallVerdict,
        periods: { monthly: 'true' as PeriodVerdict, weekly: 'true' as PeriodVerdict, daily: 'true' as PeriodVerdict },
      },
    }));
    const summary: ScannerSummary = { total: 3, match: 3, no_match: 0, unjudgeable: 0, invalid_config: false };
    const markup = renderToStaticMarkup(createElement(ScannerResultsPanel, {
      snapshot,
      summary,
      evaluated,
      existingKeys: new Set<string>(),
      snapshotStale: false,
      requiredBars: { monthly: 10, weekly: 10, daily: 10 },
      onAddFunds: () => undefined,
      onNotice: () => undefined,
    }));

    expect(markup).toContain('data-testid="summary"');
    expect(markup).toContain('data-testid="results"');
    expect(markup).toContain('按代码 / 名称过滤');
    expect(markup).toContain('按指数分组');
    expect(markup).toContain('510300');
    expect(markup).toContain('沪深300ETF');
    expect(markup).toContain('查看详情');
    expect(markup).toContain('>加入<');
    expect(markup).toContain('失败 / 数据异常标的');
    expect(markup).toContain('历史数据缺失');
    // 平铺视图不挂产品比较面板；未核验说明也只属于分组视图
    expect(markup).not.toContain('product-compare');
  });

  it('平铺视图虚拟化：仅渲染可视窗口行与占位行，保留首行与汇总', () => {
    const snapshot = buildSnapshot();
    const largeRows = Array.from({ length: 300 }, (_, index) => scanRow(String(100000 + index), `测试ETF${index}`));
    const largeSnapshot: EtfScanSnapshot = { ...snapshot, rows: largeRows };
    const evaluated: EvaluatedScanRow[] = largeRows.map((row) => ({
      row,
      ev: {
        overall: 'match' as OverallVerdict,
        periods: { monthly: 'true' as PeriodVerdict, weekly: 'true' as PeriodVerdict, daily: 'true' as PeriodVerdict },
      },
    }));
    const markup = renderToStaticMarkup(createElement(ScannerResultsPanel, {
      snapshot: largeSnapshot,
      summary: { total: 300, match: 300, no_match: 0, unjudgeable: 0, invalid_config: false },
      evaluated,
      existingKeys: new Set<string>(),
      snapshotStale: false,
      requiredBars: { monthly: 10, weekly: 10, daily: 10 },
      onAddFunds: () => undefined,
      onNotice: () => undefined,
    }));
    const renderedRows = markup.match(/class="scanner-virtual-row"/g) ?? [];
    expect(renderedRows.length).toBeGreaterThan(0);
    expect(renderedRows.length).toBeLessThan(300);
    expect(markup).toContain('100000');
    expect(markup).not.toContain('100299');
    expect(markup).toContain('scanner-virtual-spacer');
    expect(markup).toContain('data-testid="summary"');
  });

  it('虚拟布局计入展开详情高度，可视范围随滚动/展开偏移', () => {
    const rows = Array.from({ length: 10 }, (_, index) => scanRow(String(100000 + index), `测试ETF${index}`)) as EtfScanRow[];
    const evaluated: EvaluatedScanRow[] = rows.map((row) => ({
      row,
      ev: {
        overall: 'match' as OverallVerdict,
        periods: { monthly: 'true' as PeriodVerdict, weekly: 'true' as PeriodVerdict, daily: 'true' as PeriodVerdict },
      },
    }));
    const expanded = new Set(['SH:100002']);
    const detailHeights = new Map([['SH:100002', 200]]);
    const layout = buildVirtualLayout(evaluated, expanded, detailHeights, 30);
    expect(layout.expandedIndices).toEqual([2]);
    expect(layout.totalHeight).toBe(10 * 30 + 200);
    expect(layout.positions[3]).toBe(3 * 30 + 200);
    expect(layout.positions[4]).toBe(4 * 30 + 200);
    // 展开详情覆盖视口时仍包含展开行且 range 连续
    const range = visibleRange(layout.positions, 70, 130, 1);
    expect(range.start).toBeLessThanOrEqual(2);
    expect(range.end).toBeGreaterThanOrEqual(4);
    // 视口在展开详情内部仍从展开行开始
    expect(visibleRange(layout.positions, 100, 120, 0)).toEqual({ start: 2, end: 3 });
    // 视口完全在总高度之外返回空范围
    expect(visibleRange(layout.positions, 0, -10, 2)).toEqual({ start: 0, end: 0 });
    expect(visibleRange(layout.positions, layout.totalHeight, layout.totalHeight + 600, 2)).toEqual({ start: 0, end: 0 });
  });
});

function viewSerialize(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v === undefined) return '__undefined__';
    if (typeof v === 'number' && !Number.isFinite(v)) return `__nonfinite:${String(v)}__`;
    return v;
  });
}

function viewFingerprint(result: ProductCompareResult): string {
  return viewSerialize({
    code: result.code,
    name: result.name,
    indexCode: result.indexCode,
    fees: result.fees,
    feeEvidence: result.feeEvidence,
    scale: result.scale,
    trackingDeviation: result.trackingDeviation,
    trackingError: result.trackingError,
    annualizedReturn: result.annualizedReturn,
    annualizationTradingDays: result.annualizationTradingDays,
    indexProvenance: result.indexProvenance,
    missing: result.missing,
    unverified: result.unverified,
  });
}

function instrumentedViewIndex(series: readonly LevelPoint[]): { readonly proxy: readonly LevelPoint[]; readonly stats: { elementReads: number; filterCalls: number; iteratorCalls: number } } {
  const stats = { elementReads: 0, filterCalls: 0, iteratorCalls: 0 };
  const proxy = new Proxy(series as unknown as LevelPoint[], {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) stats.elementReads += 1;
      if (prop === 'filter') stats.filterCalls += 1;
      if (prop === Symbol.iterator) stats.iteratorCalls += 1;
      return Reflect.get(target, prop, receiver);
    },
  });
  return { proxy: proxy as readonly LevelPoint[], stats };
}

describe('P9 产品比较视图：多产品共享指数预处理', () => {
  const VIEW_METADATA: IndexLevelMetadata = {
    indexProvider: 'CSI',
    indexCode: '000300',
    seriesCode: 'H00300',
    returnType: 'price_return',
    sourceId: 'tencent',
    url: 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sh000300,day,,,320,qfq',
    httpStatus: 200,
    responseBytes: 2048,
    responseSha256: 'e'.repeat(64),
    fetchedAt: '2026-12-31T02:03:04.000Z',
  };

  it('buildProductCompareView 多产品结果与逐产品 compareProductProfile 逐字段相等（含失败隔离/provenance/缺失）', () => {
    const index = REAL_INDEX_000300;
    const alignedSeries = (offset: number): LevelPoint[] => index.map((p, i) => ({ date: p.date, value: 1 + offset + i * 0.0012 }));
    const profiles = new Map<string, FundProductProfile>([
      ['510300', PROFILE_510300],
      ['159915', PROFILE_159915],
      ['511660', PROFILE_511660],
      ['511990', PROFILE_511990],
      ['530100', profile({ code: '530100', name: '合成ETF', totalReturnSeries: alignedSeries(0.1) })],
      ['530101', profile({ code: '530101', name: '无序列ETF', totalReturnSeries: undefined, fees: {}, latestScale: undefined })],
      ['530103', profile({ code: '530103', name: '冲突ETF', totalReturnSeries: [...alignedSeries(0.2), { date: index[3].date, value: 9 }] })],
    ]);
    const results = new Map<string, FundProductFetchResult>([
      ...[...profiles.entries()].map(([code, p]): [string, FundProductFetchResult] => [code, { code, ok: true, profile: p }]),
      ['530102', { code: '530102', ok: true, profile: profile({ code: '530102', name: '非指数混合', totalReturnSeries: alignedSeries(0.3) }) }],
      ['999999', { code: '999999', ok: false, error: '资料源未返回该代码的结果' }],
    ]);
    const indexContext = {
      levels: index,
      indexCode: '000300',
      indexReturnType: 'price_return' as const,
      requiredReturnType: 'price_return' as const,
      metadata: VIEW_METADATA,
    };
    const view = buildProductCompareView(results, indexContext);

    expect(view.rows.map((row) => row.code)).toEqual(['510300', '159915', '511660', '511990', '530100', '530101', '530103']);
    expect(view.failures).toHaveLength(2);
    expect(view.failures[0]).toEqual({ code: '530102', error: expect.stringContaining('仅支持 ETF') });
    expect(view.failures[1]).toEqual({ code: '999999', error: '资料源未返回该代码的结果' });
    expect(view.indexProvenance).toEqual(VIEW_METADATA);
    expect(view.indexProvenanceMissingReason).toBeUndefined();

    for (const row of view.rows) {
      const source = profiles.get(row.code)!;
      const single = compareProductProfile({
        profile: source,
        indexLevels: index,
        indexCode: indexContext.indexCode,
        indexReturnType: indexContext.indexReturnType,
        requiredIndexReturnType: indexContext.requiredReturnType,
        indexMetadata: indexContext.metadata,
      });
      expect(viewFingerprint(row.result), row.code).toBe(viewFingerprint(single));
      expect(row.result).toStrictEqual(single);
      expect(row.result.indexProvenance).toEqual(VIEW_METADATA);
      expect(row.result.fees).toStrictEqual(single.fees);
      expect(row.result.scale).toStrictEqual(single.scale);
      expect(row.result.annualizedReturn).toBe(single.annualizedReturn);
      expect(row.result.trackingDeviation).toStrictEqual(single.trackingDeviation);
      expect(row.result.trackingError).toBe(single.trackingError);
      expect(row.result.missing).toStrictEqual(single.missing);
      expect(row.result.unverified).toStrictEqual(single.unverified);
      expect(row.totalReturnSummary).toBe(describeTotalReturnSeries(source.totalReturnSeries));
    }
    const byCode = new Map(view.rows.map((row) => [row.code, row.result]));
    expect(byCode.get('510300')!.trackingDeviation).toBeDefined();
    expect(byCode.get('510300')!.trackingDeviation!.n).toBe(24);
    expect(byCode.get('510300')!.trackingError).toBeDefined();
    expect(byCode.get('530100')!.trackingDeviation).toBeDefined();
    expect(byCode.get('530100')!.missing.map((m) => m.field)).toEqual(expect.arrayContaining(['scale', 'fees.managementPercentPerYear']));
    expect(byCode.get('530101')!.annualizedReturn).toBeUndefined();
    expect(byCode.get('530103')!.trackingDeviation).toBeUndefined();
    expect(byCode.get('530103')!.trackingError).toBeUndefined();
    expect(byCode.get('530103')!.annualizedReturn).toBeUndefined();
    expect(byCode.get('510300')!.indexProvenance).toEqual(VIEW_METADATA);
  });

  it('同一次视图内多产品共享同一指数序列：指数只迭代/过滤一次（逐产品单算按产品数重复）', () => {
    const baseDates = REAL_INDEX_000300.slice(0, 10).map((p) => p.date);
    const index = baseDates.map((date, i) => L(date, 1 + i * 0.005));
    const profiles = Array.from({ length: 5 }, (_, i) => profile({
      code: `53020${i}`,
      name: `合成${i}ETF`,
      totalReturnSeries: baseDates.map((date, j) => ({ date, value: 1 + (i + 1) * 0.001 + j * 0.002 })),
    }));
    const makeMap = (): Map<string, FundProductFetchResult> => new Map(
      profiles.map((p): [string, FundProductFetchResult] => [p.code, { code: p.code, ok: true, profile: p }]),
    );

    const sharedInstrument = instrumentedViewIndex(index);
    const view = buildProductCompareView(makeMap(), {
      levels: sharedInstrument.proxy,
      indexCode: '000300',
      indexReturnType: 'price_return',
      requiredReturnType: 'price_return',
    });
    expect(view.rows).toHaveLength(5);
    expect(sharedInstrument.stats.filterCalls).toBe(1);
    expect(sharedInstrument.stats.iteratorCalls).toBe(1);

    const singleInstrument = instrumentedViewIndex(index);
    const singles = profiles.map((p) => compareProductProfile({
      profile: p,
      indexLevels: singleInstrument.proxy,
      indexCode: '000300',
      indexReturnType: 'price_return',
      requiredIndexReturnType: 'price_return',
    }));
    expect(singleInstrument.stats.filterCalls).toBe(5);
    expect(singleInstrument.stats.iteratorCalls).toBe(5);
    expect(sharedInstrument.stats.elementReads).toBeLessThan(singleInstrument.stats.elementReads);
    for (let i = 0; i < profiles.length; i += 1) {
      expect(viewFingerprint(view.rows[i].result)).toBe(viewFingerprint(singles[i]));
      expect(view.rows[i].result.trackingDeviation).toBeDefined();
      expect(view.rows[i].result.trackingError).toBeDefined();
    }
  });

  it('共享预处理不改变缺失/冲突语义：指数同日冲突时多行 TD/TE 仍 MISSING 且原因与单只一致', () => {
    const conflicted = [...REAL_INDEX_000300, { date: REAL_INDEX_000300[3].date, value: REAL_INDEX_000300[3].value + 1 }];
    const series = REAL_INDEX_000300.map((p, i) => ({ date: p.date, value: 1 + i * 0.001 }));
    const profiles = ['530300', '530301'].map((code, i) => profile({
      code,
      name: `冲突${i}ETF`,
      totalReturnSeries: series.map((p, j) => ({ date: p.date, value: 1 + i * 0.01 + j * 0.0011 })),
    }));
    const results = new Map<string, FundProductFetchResult>(
      profiles.map((p): [string, FundProductFetchResult] => [p.code, { code: p.code, ok: true, profile: p }]),
    );
    const view = buildProductCompareView(results, {
      levels: conflicted,
      indexCode: '000300',
      indexReturnType: 'price_return',
      requiredReturnType: 'price_return',
    });
    expect(view.rows).toHaveLength(2);
    for (let i = 0; i < profiles.length; i += 1) {
      const single = compareProductProfile({
        profile: profiles[i],
        indexLevels: conflicted,
        indexCode: '000300',
        indexReturnType: 'price_return',
        requiredIndexReturnType: 'price_return',
      });
      const row = view.rows[i].result;
      expect(viewFingerprint(row)).toBe(viewFingerprint(single));
      expect(row.trackingDeviation).toBeUndefined();
      expect(row.trackingError).toBeUndefined();
      expect(row.annualizedReturn).toBeDefined();
      expect(missingReason(row, 'trackingDeviation')).toContain('同日冲突或非法值');
      expect(missingReason(row, 'trackingDeviation')).toBe(missingReason(single, 'trackingDeviation'));
      expect(missingReason(row, 'trackingError')).toBe(missingReason(single, 'trackingError'));
      expect(row.missing).toStrictEqual(single.missing);
    }
    expect(view.indexProvenance).toBeUndefined();
    expect(view.indexProvenanceMissingReason).toContain('元数据缺失或不完整');
  });

  it('空指数/不可用原因下共享路径仍保持既有 MISSING 原因与 provenance 缺失说明', () => {
    const p = profile({ code: '530400', name: '空指数ETF', totalReturnSeries: REAL_INDEX_000300.slice(0, 6).map((x, i) => ({ date: x.date, value: 1 + i * 0.001 })) });
    const results = new Map<string, FundProductFetchResult>([['530400', { code: '530400', ok: true, profile: p }]]);
    const empty = buildProductCompareView(results, {
      levels: [],
      indexCode: '000300',
      requiredReturnType: 'total_return',
      unavailableReason: '指数水平获取失败（HTTP 503）',
    });
    const singleEmpty = compareProductProfile({
      profile: p,
      indexLevels: undefined,
      indexCode: '000300',
      requiredIndexReturnType: 'total_return',
      indexLevelsUnavailableReason: '指数水平获取失败（HTTP 503）',
    });
    expect(viewFingerprint(empty.rows[0].result)).toBe(viewFingerprint(singleEmpty));
    expect(empty.rows[0].result.trackingDeviation).toBeUndefined();
    expect(missingReason(empty.rows[0].result, 'trackingDeviation')).toContain('HTTP 503');
    expect(empty.indexProvenance).toBeUndefined();
    expect(empty.indexProvenanceMissingReason).toContain('HTTP 503');
  });
});
