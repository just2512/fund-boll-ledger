import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  parseFundProductProfile,
  type FundProductProfile,
} from './fund-product-source';
import type { LevelPoint } from './product-compare';
import { parseTencentIndexKlines, type IndexLevelMetadata } from './index-level-source';
import {
  ANNUALIZATION_TRADING_DAYS,
  P9_UNVERIFIED_FIELDS,
  compareProductProfile,
  compareProductProfiles,
  prepareProductCompareIndex,
  type ProductCompareInput,
  type ProductCompareResult,
} from './product-compare-runtime';

const FIXTURE_DIR = new URL('./__fixtures__/p9-product-compare/', import.meta.url);
const fixture = (name: string): string => readFileSync(new URL(name, FIXTURE_DIR), 'utf8');

const PROFILE_510300 = parseFundProductProfile({
  code: '510300',
  pingzhongJs: fixture('510300.pingzhong.trimmed.js'),
  feeHtml: fixture('510300.jjfl.trimmed.html'),
  fetchedAt: '2026-12-29T16:00:00.000Z',
  profileUrl: 'https://fund.eastmoney.com/pingzhongdata/510300.js',
  feeUrl: 'https://fundf10.eastmoney.com/jjfl_510300.html',
});

const PROFILE_159915 = parseFundProductProfile({
  code: '159915',
  pingzhongJs: fixture('159915.pingzhong.trimmed.js'),
  feeHtml: fixture('159915.jjfl.trimmed.html'),
  fetchedAt: '2026-12-29T16:00:00.000Z',
  profileUrl: 'https://fund.eastmoney.com/pingzhongdata/159915.js',
  feeUrl: 'https://fundf10.eastmoney.com/jjfl_159915.html',
});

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

function fixtureProfileFromHtml(code: string, feeHtml: string): FundProductProfile {
  return parseFundProductProfile({
    code,
    pingzhongJs: fixture(`${code}.pingzhong.trimmed.js`),
    feeHtml,
    fetchedAt: '2026-12-29T16:00:00.000Z',
    profileUrl: `https://fund.eastmoney.com/pingzhongdata/${code}.js`,
    feeUrl: `https://fundf10.eastmoney.com/jjfl_${code}.html`,
  });
}

const PROFILE_511660 = fixtureProfile('511660');
const PROFILE_511990 = fixtureProfile('511990');

const L = (date: string, value: number): LevelPoint => ({ date, value });

function makeProfile(overrides: Partial<FundProductProfile> = {}): FundProductProfile {
  return {
    code: '159999',
    name: '测试ETF',
    fees: {
      managementPercentPerYear: 0.5,
      custodianPercentPerYear: 0.1,
      salesServicePercentPerYear: 0,
    },
    latestScale: { date: '2026-09-30', scaleYi: 100.5 },
    scaleHistory: [{ date: '2026-09-30', scaleYi: 100.5 }],
    totalReturnSeries: [
      L('2026-01-02', 1),
      L('2026-01-05', 1.02),
      L('2026-01-06', 1.03),
      L('2026-01-07', 1.05),
      L('2026-01-08', 1.04),
    ],
    totalReturnBasis: 'equityReturn-compounded',
    cumulativeNavSeries: [],
    sources: { profileUrl: 'local://profile', feeUrl: 'local://fee' },
    fetchedAt: '2026-12-29T16:00:00.000Z',
    missing: [],
    ...overrides,
  };
}

const INDEX_5 = [
  L('2026-01-02', 1),
  L('2026-01-05', 1.01),
  L('2026-01-06', 1.02),
  L('2026-01-07', 1.03),
  L('2026-01-08', 1.02),
];

const missingFields = (input: ProductCompareInput): string[] =>
  compareProductProfile(input).missing.map((m) => m.field);

function expectedTe(etf: readonly LevelPoint[], index: readonly LevelPoint[]): number {
  const byDate = (series: readonly LevelPoint[]) => new Map(series.map((p) => [p.date, p.value]));
  const em = byDate(etf);
  const im = byDate(index);
  const dates = [...em.keys()].filter((d) => im.has(d)).sort();
  const active: number[] = [];
  for (let i = 1; i < dates.length; i += 1) {
    const er = em.get(dates[i])! / em.get(dates[i - 1])! - 1;
    const ir = im.get(dates[i])! / im.get(dates[i - 1])! - 1;
    if (em.has(dates[i - 1]) && im.has(dates[i - 1])) active.push(er - ir);
  }
  const n = active.length;
  const mean = active.reduce((s, v) => s + v, 0) / n;
  const variance = active.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1);
  return Math.sqrt(variance) * Math.sqrt(ANNUALIZATION_TRADING_DAYS);
}

describe('P9 产品比较运行时：口径、门槛与 MISSING', () => {
  it('真实 510300 profile：费率/规模展示、年化收益可用；缺指数时 TD/TE MISSING；未核验字段显式 MISSING', () => {
    const result = compareProductProfile({ profile: PROFILE_510300 });
    expect(result.code).toBe('510300');
    expect(result.name).toBe('沪深300ETF华泰柏瑞');
    expect(result.fees).toEqual({
      managementPercentPerYear: 0.15,
      custodianPercentPerYear: 0.05,
      salesServicePercentPerYear: undefined,
      display: {
        management: '0.15%（每年）',
        custodian: '0.05%（每年）',
        salesService: 'MISSING',
      },
    });
    expect(result.scale).toEqual({
      date: '2026-09-30',
      scaleYi: 1068.79,
      display: '1068.79 亿元（2026-09-30）',
    });
    expect(result.annualizationTradingDays).toBe(252);
    expect(result.annualizationTradingDays).toBe(ANNUALIZATION_TRADING_DAYS);

    const series = PROFILE_510300.totalReturnSeries!;
    const expectedAnnualized = (series[series.length - 1].value / series[0].value) ** (252 / (series.length - 1)) - 1;
    expect(result.annualizedReturn).toBeCloseTo(expectedAnnualized, 10);

    expect(result.trackingDeviation).toBeUndefined();
    expect(result.trackingError).toBeUndefined();
    const fields = result.missing.map((m) => m.field);
    expect(fields).toContain('fees.salesServicePercentPerYear');
    expect(fields).toContain('trackingDeviation');
    expect(fields).toContain('trackingError');
    expect(result.missing.find((m) => m.field === 'trackingDeviation')?.reason).toContain('同口径指数水平');
    expect(result.missing.find((m) => m.field === 'trackingError')?.reason).toContain('复权净值总收益水平');
    expect(result.missing.every((m) => m.status === 'MISSING')).toBe(true);

    expect(result.unverified).toEqual(P9_UNVERIFIED_FIELDS);
    expect(result.unverified.map((u) => u.field)).toEqual(['iopv', 'premiumDiscountPercent', 'liquidity']);
    expect(result.unverified.every((u) => u.status === 'MISSING')).toBe(true);
  });

  it('提供同口径指数水平时计算 TD/TE/年化，公式与 product-compare 一致', () => {
    const input: ProductCompareInput = { profile: makeProfile(), indexLevels: INDEX_5 };
    const result = compareProductProfile(input);

    // TD = (1.04/1 - 1) - (1.02/1 - 1) = 0.02
    expect(result.trackingDeviation).toBeDefined();
    expect(result.trackingDeviation!.signed).toBeCloseTo(0.02, 12);
    expect(result.trackingDeviation!.absolute).toBeCloseTo(0.02, 12);
    expect(result.trackingDeviation!.n).toBe(5);
    expect(result.trackingDeviation!.startDate).toBe('2026-01-02');
    expect(result.trackingDeviation!.endDate).toBe('2026-01-08');
    expect(result.trackingError).toBeCloseTo(expectedTe(input.profile.totalReturnSeries!, INDEX_5), 12);

    const series = input.profile.totalReturnSeries!;
    const expectedAnnualized = (series[series.length - 1].value / series[0].value) ** (252 / 4) - 1;
    expect(result.annualizedReturn).toBeCloseTo(expectedAnnualized, 12);
    expect(result.missing).toEqual([]);
  });

  it('指数水平不可用原因传入时 TD/TE 显式 MISSING 并保留原因，年化/费用不受影响', () => {
    const result = compareProductProfile({
      profile: PROFILE_510300,
      indexLevelsUnavailableReason: '指数水平获取失败（eastmoney: HTTP 503；tencent: HTTP 503）',
    });
    expect(result.trackingDeviation).toBeUndefined();
    expect(result.trackingError).toBeUndefined();
    expect(result.annualizedReturn).toBeDefined();
    const tdReason = result.missing.find((m) => m.field === 'trackingDeviation')?.reason;
    const teReason = result.missing.find((m) => m.field === 'trackingError')?.reason;
    expect(tdReason).toContain('同口径指数水平');
    expect(tdReason).toContain('指数水平获取失败');
    expect(teReason).toContain('复权净值总收益水平');
    expect(teReason).toContain('指数水平获取失败');
  });

  it('价格/总收益口径不一致时拒绝计算 TD/TE；口径一致才计算', () => {
    const mismatched = compareProductProfile({
      profile: makeProfile(),
      indexLevels: INDEX_5,
      indexReturnType: 'price_return',
      requiredIndexReturnType: 'total_return',
    });
    expect(mismatched.trackingDeviation).toBeUndefined();
    expect(mismatched.trackingError).toBeUndefined();
    expect(mismatched.annualizedReturn).toBeDefined();
    expect(mismatched.missing.find((m) => m.field === 'trackingDeviation')?.reason).toContain('口径不一致');
    expect(mismatched.missing.find((m) => m.field === 'trackingError')?.reason).toContain('价格/总收益口径不混用');

    const matched = compareProductProfile({
      profile: makeProfile(),
      indexLevels: INDEX_5,
      indexReturnType: 'price_return',
      requiredIndexReturnType: 'price_return',
    });
    expect(matched.trackingDeviation?.signed).toBeCloseTo(0.02, 12);
    expect(matched.trackingError).toBeCloseTo(expectedTe(makeProfile().totalReturnSeries!, INDEX_5), 12);
    expect(matched.missing).toEqual([]);
  });

  it('指数来源证据：完整且同口径的 metadata 透传到结果；不完整/口径或代码不一致/无序列时不产出（不伪造）', () => {
    const metadata = {
      indexProvider: 'CSI',
      indexCode: '000300',
      seriesCode: 'H00300',
      returnType: 'total_return',
      sourceId: 'csindex',
      url: 'https://www.csindex.com.cn/csindex-home/perf/index-perf?indexCode=H00300&startDate=19900101&endDate=20991231',
      httpStatus: 200,
      responseBytes: 4096,
      responseSha256: 'd'.repeat(64),
      fetchedAt: '2026-12-31T00:00:00.000Z',
    } as const;

    const matched = compareProductProfile({
      profile: makeProfile(),
      indexLevels: INDEX_5,
      indexCode: '000300',
      indexReturnType: 'total_return',
      requiredIndexReturnType: 'total_return',
      indexMetadata: metadata,
    });
    expect(matched.indexProvenance).toEqual(metadata);
    expect(Object.isFrozen(matched.indexProvenance)).toBe(true);
    expect(matched.trackingDeviation).toBeDefined();
    expect(matched.missing).toEqual([]);

    const caliberMismatch = compareProductProfile({
      profile: makeProfile(),
      indexLevels: INDEX_5,
      indexCode: '000300',
      indexReturnType: 'price_return',
      requiredIndexReturnType: 'total_return',
      indexMetadata: metadata,
    });
    expect(caliberMismatch.indexProvenance).toBeUndefined();
    expect(caliberMismatch.trackingDeviation).toBeUndefined();
    expect(caliberMismatch.trackingError).toBeUndefined();

    const codeMismatch = compareProductProfile({
      profile: makeProfile(),
      indexLevels: INDEX_5,
      indexCode: '000016',
      indexReturnType: 'total_return',
      requiredIndexReturnType: 'total_return',
      indexMetadata: metadata,
    });
    expect(codeMismatch.indexProvenance).toBeUndefined();

    const noLevels = compareProductProfile({
      profile: makeProfile(),
      indexCode: '000300',
      indexReturnType: 'total_return',
      requiredIndexReturnType: 'total_return',
      indexMetadata: metadata,
    });
    expect(noLevels.indexProvenance).toBeUndefined();

    const noMetadata = compareProductProfile({
      profile: makeProfile(),
      indexLevels: INDEX_5,
      indexCode: '000300',
      indexReturnType: 'total_return',
      requiredIndexReturnType: 'total_return',
    });
    expect(noMetadata.indexProvenance).toBeUndefined();
    expect(noMetadata.trackingDeviation).toBeDefined();

    const incomplete: IndexLevelMetadata[] = [
      { ...metadata, httpStatus: 302 },
      { ...metadata, responseSha256: 'xyz' },
      { ...metadata, responseBytes: 0 },
      { ...metadata, sourceId: 'bogus' as unknown as IndexLevelMetadata['sourceId'] },
      { ...metadata, url: '' },
      { ...metadata, seriesCode: '' },
      { ...metadata, fetchedAt: '' },
      { ...metadata, indexProvider: '' },
      { ...metadata, returnType: 'net_total_return' as const },
    ];
    for (const bad of incomplete) {
      const result = compareProductProfile({
        profile: makeProfile(),
        indexLevels: INDEX_5,
        indexCode: '000300',
        indexReturnType: 'total_return',
        requiredIndexReturnType: 'total_return',
        indexMetadata: bad,
      });
      expect(result.indexProvenance).toBeUndefined();
    }
  });

  it('真实 510300 profile + 真实 000300 指数日线：TD/TE 真计算并对齐日期', () => {
    const indexPayload = JSON.parse(
      readFileSync(new URL('./__fixtures__/p9-index-levels/000300.day.json', import.meta.url), 'utf8'),
    ) as unknown;
    const index = parseTencentIndexKlines(indexPayload, 'sh000300');
    const etf = PROFILE_510300.totalReturnSeries!;
    const result = compareProductProfile({
      profile: PROFILE_510300,
      indexLevels: index,
      indexCode: '000300',
      indexReturnType: 'price_return',
      requiredIndexReturnType: 'price_return',
    });
    const etfTotal = etf[etf.length - 1].value / etf[0].value - 1;
    const indexTotal = index[index.length - 1].value / index[0].value - 1;
    expect(result.trackingDeviation).toBeDefined();
    expect(result.trackingDeviation!.signed).toBeCloseTo(etfTotal - indexTotal, 12);
    expect(result.trackingDeviation!.n).toBe(24);
    expect(result.trackingDeviation!.startDate).toBe('2026-11-26');
    expect(result.trackingDeviation!.endDate).toBe('2026-12-29');
    expect(result.trackingError).toBeCloseTo(expectedTe(etf, index), 12);
    expect(result.annualizedReturn).toBeDefined();
    expect(result.missing.some((m) => m.field === 'trackingDeviation' || m.field === 'trackingError')).toBe(false);
  });

  it('窗口限制：TD/TE/年化仅使用窗口内数据', () => {
    const result = compareProductProfile({
      profile: makeProfile(),
      indexLevels: INDEX_5,
      window: { startDate: '2026-01-05', endDate: '2026-01-07' },
    });
    expect(result.trackingDeviation).toBeDefined();
    expect(result.trackingDeviation!.startDate).toBe('2026-01-05');
    expect(result.trackingDeviation!.endDate).toBe('2026-01-07');
    expect(result.trackingDeviation!.n).toBe(3);
    expect(result.trackingDeviation!.signed).toBeCloseTo((1.05 / 1.02 - 1) - (1.03 / 1.01 - 1), 12);
    // 窗口内 2 个日度收益 → TE 可算
    const etfWindow = [L('2026-01-05', 1.02), L('2026-01-06', 1.03), L('2026-01-07', 1.05)];
    const indexWindow = [L('2026-01-05', 1.01), L('2026-01-06', 1.02), L('2026-01-07', 1.03)];
    expect(result.trackingError).toBeCloseTo(expectedTe(etfWindow, indexWindow), 12);
    // 年化窗口内 2 个间隔： (1.05/1.02)^(252/2)-1
    expect(result.annualizedReturn).toBeCloseTo((1.05 / 1.02) ** (252 / 2) - 1, 9);
  });

  it('样本 <2 / 非重叠日期 / 同日冲突 → undefined + MISSING，不零填不前填', () => {
    const onePoint = makeProfile({ totalReturnSeries: [L('2026-01-02', 1)] });
    const oneResult = compareProductProfile({ profile: onePoint, indexLevels: [L('2026-01-02', 1)] });
    expect(oneResult.trackingDeviation).toBeUndefined();
    expect(oneResult.trackingError).toBeUndefined();
    expect(oneResult.annualizedReturn).toBeUndefined();
    expect(oneResult.missing.map((m) => m.field)).toEqual(
      expect.arrayContaining(['trackingDeviation', 'trackingError', 'annualizedReturn']),
    );

    const noOverlap = compareProductProfile({
      profile: makeProfile(),
      indexLevels: [
        L('2025-01-02', 1),
        L('2025-01-03', 1.01),
        L('2025-01-06', 1.02),
      ],
    });
    expect(noOverlap.trackingDeviation).toBeUndefined();
    expect(noOverlap.trackingError).toBeUndefined();
    expect(noOverlap.missing.map((m) => m.field)).toEqual(
      expect.arrayContaining(['trackingDeviation', 'trackingError']),
    );
    // 年化不依赖指数，仍可计算
    expect(noOverlap.annualizedReturn).toBeDefined();

    const conflict = makeProfile({
      totalReturnSeries: [
        L('2026-01-02', 1),
        L('2026-01-05', 1.02),
        L('2026-01-05', 1.03),
        L('2026-01-06', 1.04),
      ],
    });
    const conflictResult = compareProductProfile({ profile: conflict, indexLevels: INDEX_5 });
    expect(conflictResult.trackingDeviation).toBeUndefined();
    expect(conflictResult.trackingError).toBeUndefined();
    expect(conflictResult.annualizedReturn).toBeUndefined();
    expect(missingFields({ profile: conflict, indexLevels: INDEX_5 })).toEqual(
      expect.arrayContaining(['trackingDeviation', 'trackingError', 'annualizedReturn']),
    );
  });

  it('minObservations 门槛：样本不足时 TD/TE/年化返回 MISSING', () => {
    const result = compareProductProfile({
      profile: makeProfile(),
      indexLevels: INDEX_5,
      minObservations: 5,
    });
    // TD 对齐观测 5 >= 5 可算；TE 主动收益样本 4 < 5 不可算；年化 5 个水平 >= 5（4 个间隔）可算
    expect(result.trackingDeviation?.n).toBe(5);
    expect(result.trackingError).toBeUndefined();
    expect(result.missing.find((m) => m.field === 'trackingError')?.reason).toContain('门槛 5');
    expect(result.annualizedReturn).toBeDefined();

    const small = compareProductProfile({
      profile: makeProfile({ totalReturnSeries: [L('2026-01-02', 1), L('2026-01-05', 1.02), L('2026-01-06', 1.03)] }),
      indexLevels: [L('2026-01-02', 1), L('2026-01-05', 1.01), L('2026-01-06', 1.02)],
      minObservations: 4,
    });
    expect(small.trackingDeviation).toBeUndefined();
    expect(small.trackingError).toBeUndefined();
    expect(small.missing.map((m) => m.field)).toEqual(
      expect.arrayContaining(['trackingDeviation', 'trackingError', 'annualizedReturn']),
    );
  });

  it('缺 totalReturnSeries / 缺索引 / 缺费率 / 缺规模 → 全部显式 MISSING，不伪造', () => {
    const emptyProfile = makeProfile({
      fees: {},
      latestScale: undefined,
      scaleHistory: undefined,
      totalReturnSeries: undefined,
      totalReturnBasis: undefined,
      missing: [],
    });
    const result = compareProductProfile({ profile: emptyProfile, indexLevels: INDEX_5 });
    expect(result.fees).toEqual({
      managementPercentPerYear: undefined,
      custodianPercentPerYear: undefined,
      salesServicePercentPerYear: undefined,
      display: { management: 'MISSING', custodian: 'MISSING', salesService: 'MISSING' },
    });
    expect(result.scale).toBeUndefined();
    expect(result.trackingDeviation).toBeUndefined();
    expect(result.trackingError).toBeUndefined();
    expect(result.annualizedReturn).toBeUndefined();
    const fields = result.missing.map((m) => m.field);
    expect(fields).toEqual(expect.arrayContaining([
      'fees.managementPercentPerYear',
      'fees.custodianPercentPerYear',
      'fees.salesServicePercentPerYear',
      'scale',
      'totalReturnSeries',
      'trackingDeviation',
      'trackingError',
      'annualizedReturn',
    ]));
    expect(result.missing.every((m) => m.status === 'MISSING' && m.reason.length > 0)).toBe(true);
  });

  it('明确披露 0.00% 销售服务费视为 0，不标记缺失', () => {
    const result = compareProductProfile({
      profile: makeProfile({ fees: { managementPercentPerYear: 0.15, custodianPercentPerYear: 0.05, salesServicePercentPerYear: 0 } }),
      indexLevels: INDEX_5,
    });
    expect(result.fees.salesServicePercentPerYear).toBe(0);
    expect(result.fees.display.salesService).toBe('0.00%（每年）');
    expect(result.missing.some((m) => m.field === 'fees.salesServicePercentPerYear')).toBe(false);
  });

  it('真实 511990（0.00%）/ 511660（0.25%）销售服务费披露并携带来源/日期/单位证据', () => {
    const zero = compareProductProfile({ profile: PROFILE_511990 });
    expect(zero.fees.salesServicePercentPerYear).toBe(0);
    expect(zero.fees.display.salesService).toBe('0.00%（每年）');
    expect(zero.missing.some((m) => m.field === 'fees.salesServicePercentPerYear')).toBe(false);
    expect(zero.feeEvidence.find((e) => e.field === 'salesServicePercentPerYear')).toEqual({
      field: 'salesServicePercentPerYear',
      label: '销售服务费率',
      status: 'disclosed',
      percentPerYear: 0,
      unit: '%（每年）',
      sourceUrl: 'https://fundf10.eastmoney.com/jjfl_511990.html',
      fetchedAt: '2026-12-29T16:00:00.000Z',
      sourceEvidence: '0.00%（每年）',
    });

    const nonzero = compareProductProfile({ profile: PROFILE_511660 });
    expect(nonzero.fees.salesServicePercentPerYear).toBe(0.25);
    expect(nonzero.fees.display).toEqual({
      management: '0.25%（每年）',
      custodian: '0.08%（每年）',
      salesService: '0.25%（每年）',
    });
    expect(nonzero.missing.some((m) => m.field === 'fees.salesServicePercentPerYear')).toBe(false);
  });

  it('销售服务费缺失原因区分未披露(absent)与解析失败(parse_error)/抓取失败(fetch_error)，旧 profile 无证据时 feeEvidence 为空', () => {
    const absent = compareProductProfile({ profile: PROFILE_510300 });
    expect(absent.feeEvidence.find((e) => e.field === 'salesServicePercentPerYear')?.status).toBe('absent');
    const absentReason = absent.missing.find((m) => m.field === 'fees.salesServicePercentPerYear')?.reason;
    expect(absentReason).toBe('费率页已读取但未披露销售服务费率（运作费用表格无“销售服务费率”行）');

    const parseErrorProfile = fixtureProfileFromHtml(
      '510300',
      '<div><label>运作费用</label><table class="jjfl"><tr><td>管理费率</td><td>0.15%（每年）</td><td>托管费率</td><td>0.05%（每年）</td><td>销售服务费率</td><td>--</td></tr></table></div>',
    );
    const parseError = compareProductProfile({ profile: parseErrorProfile });
    expect(parseError.fees.salesServicePercentPerYear).toBeUndefined();
    expect(parseError.feeEvidence.find((e) => e.field === 'salesServicePercentPerYear')?.status).toBe('parse_error');
    expect(parseError.missing.find((m) => m.field === 'fees.salesServicePercentPerYear')?.reason)
      .toBe('费率页已读取但销售服务费率格式无法解析（原始内容：--）');

    const fetchErrorProfile = parseFundProductProfile({
      code: '510300',
      pingzhongJs: fixture('510300.pingzhong.trimmed.js'),
      feeHtml: undefined,
      feeError: '基金费率(jjfl) HTTP 500',
      fetchedAt: '2026-12-29T16:00:00.000Z',
      profileUrl: 'https://fund.eastmoney.com/pingzhongdata/510300.js',
      feeUrl: 'https://fundf10.eastmoney.com/jjfl_510300.html',
    });
    const fetchError = compareProductProfile({ profile: fetchErrorProfile });
    expect(fetchError.feeEvidence.find((e) => e.field === 'salesServicePercentPerYear')?.status).toBe('fetch_error');
    const fetchReason = fetchError.missing.find((m) => m.field === 'fees.salesServicePercentPerYear')?.reason;
    expect(fetchReason).toBe('费率页抓取失败：基金费率(jjfl) HTTP 500');

    expect(new Set([absentReason, parseError.missing.find((m) => m.field === 'fees.salesServicePercentPerYear')!.reason, fetchReason]).size).toBe(3);

    const legacy = compareProductProfile({ profile: makeProfile({ fees: {} }) });
    expect(legacy.feeEvidence).toEqual([]);
    expect(legacy.missing.find((m) => m.field === 'fees.salesServicePercentPerYear')?.reason).toContain('缺失或非法');
  });

  it('仅 ETF：非 ETF 名称抛错；同行批量保持输入顺序且不排名', () => {
    expect(() => compareProductProfile({ profile: makeProfile({ name: '华夏成长混合' }) }))
      .toThrow(/仅支持 ETF/);

    const sharedIndex = PROFILE_510300.totalReturnSeries!.map((p, i) => ({
      date: p.date,
      value: 1 + i * 0.001,
    }));
    const results = compareProductProfiles([
      { profile: PROFILE_510300, indexLevels: sharedIndex },
      { profile: PROFILE_159915 },
    ]);
    expect(results.map((r) => r.code)).toEqual(['510300', '159915']);
    expect(results[0].trackingDeviation).toBeDefined();
    expect(results[1].trackingDeviation).toBeUndefined();
    // 不包含排名/推荐字段
    expect(results[0]).not.toHaveProperty('rank');
    expect(results[0]).not.toHaveProperty('recommendation');
    expect(results[0]).not.toHaveProperty('score');
  });

  it('用真实 510300/159915 profile + 同口径合成指数验证可计算路径', () => {
    const index = PROFILE_510300.totalReturnSeries!.map((p, i) => ({
      date: p.date,
      value: 1 + i * 0.001,
    }));
    const result = compareProductProfile({ profile: PROFILE_510300, indexLevels: index, indexCode: '000300' });
    expect(result.indexCode).toBe('000300');
    expect(result.trackingDeviation?.startDate).toBe('2026-11-26');
    expect(result.trackingDeviation?.endDate).toBe('2026-12-29');
    expect(result.trackingDeviation?.n).toBe(24);
    expect(result.trackingError).toBeDefined();
    expect(Number.isFinite(result.trackingError!)).toBe(true);
    expect(result.missing.some((m) => m.field === 'trackingDeviation' || m.field === 'trackingError')).toBe(false);
  });
});

function serializeStable(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v === undefined) return '__undefined__';
    if (typeof v === 'number' && !Number.isFinite(v)) return `__nonfinite:${String(v)}__`;
    return v;
  });
}

function fingerprint(result: ProductCompareResult): string {
  return serializeStable({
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

type CompareOutcome =
  | { readonly ok: true; readonly fingerprint: string; readonly frozen: boolean }
  | { readonly ok: false; readonly errorName: string; readonly error: string };

function outcomeOf(run: () => ProductCompareResult): CompareOutcome {
  try {
    const result = run();
    return { ok: true, fingerprint: fingerprint(result), frozen: Object.isFrozen(result) };
  } catch (error) {
    return {
      ok: false,
      errorName: error instanceof Error ? error.name : typeof error,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

interface InstrumentStats {
  elementReads: number;
  filterCalls: number;
  iteratorCalls: number;
}

function instrumentedIndex(series: readonly LevelPoint[]): { readonly proxy: readonly LevelPoint[]; readonly stats: InstrumentStats } {
  const stats: InstrumentStats = { elementReads: 0, filterCalls: 0, iteratorCalls: 0 };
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

describe('P9 产品比较运行时：多产品共享指数序列派生计算', () => {
  const SHARED_INDEX_METADATA: IndexLevelMetadata = {
    indexProvider: 'CSI',
    indexCode: '000300',
    seriesCode: 'H00300',
    returnType: 'total_return',
    sourceId: 'csindex',
    url: 'https://www.csindex.com.cn/example?indexCode=H00300',
    httpStatus: 200,
    responseBytes: 4096,
    responseSha256: 'b'.repeat(64),
    fetchedAt: '2026-12-31T00:00:00.000Z',
  };
  const BASE_DATES = PROFILE_510300.totalReturnSeries!.map((point) => point.date);
  const SHARED_INDEX: LevelPoint[] = [
    L('2026-11-20', 0.9),
    ...BASE_DATES.map((date, i) => ({ date, value: 1 + i * 0.002 })),
    L('2026-12-31', 1.2),
  ];

  function seriesOn(dates: readonly string[], offset: number): LevelPoint[] {
    return dates.map((date, i) => ({ date, value: 1 + offset + i * 0.0015 }));
  }

  const SHARED_PROFILES: FundProductProfile[] = [
    PROFILE_510300,
    PROFILE_159915,
    PROFILE_511660,
    PROFILE_511990,
    makeProfile({ code: '159010', totalReturnSeries: seriesOn(BASE_DATES, 0.1) }),
    makeProfile({ code: '159011', fees: {}, latestScale: undefined, totalReturnSeries: seriesOn(BASE_DATES.slice(3, 20), 0.2) }),
    makeProfile({ code: '159012', totalReturnSeries: undefined, totalReturnBasis: undefined }),
    makeProfile({ code: '159013', totalReturnSeries: [...seriesOn(BASE_DATES, 0.05), { date: BASE_DATES[2], value: 99 }] }),
  ];

  const sharedInput = (profile: FundProductProfile, overrides: Partial<ProductCompareInput> = {}): ProductCompareInput => ({
    profile,
    indexLevels: SHARED_INDEX,
    indexCode: '000300',
    indexReturnType: 'total_return',
    requiredIndexReturnType: 'total_return',
    indexMetadata: SHARED_INDEX_METADATA,
    ...overrides,
  });

  it('prepared / compareProductProfiles 与逐产品 compareProductProfile 逐字段完全相等（fees/scale/annualized/TD/TE/missing/unverified/indexProvenance）', () => {
    const inputs = SHARED_PROFILES.map((profile) => sharedInput(profile));
    const singles = inputs.map((input) => compareProductProfile(input));
    const prepared = prepareProductCompareIndex(SHARED_INDEX);
    const shared = inputs.map((input) => compareProductProfile(input, prepared));
    const batch = compareProductProfiles(inputs);

    for (let i = 0; i < inputs.length; i += 1) {
      for (const candidate of [shared[i], batch[i]]) {
        expect(fingerprint(candidate)).toBe(fingerprint(singles[i]));
        expect(candidate).toStrictEqual(singles[i]);
        expect(candidate.fees).toStrictEqual(singles[i].fees);
        expect(candidate.feeEvidence).toStrictEqual(singles[i].feeEvidence);
        expect(candidate.scale).toStrictEqual(singles[i].scale);
        expect(candidate.annualizedReturn).toBe(singles[i].annualizedReturn);
        expect(candidate.trackingDeviation).toStrictEqual(singles[i].trackingDeviation);
        expect(candidate.trackingError).toBe(singles[i].trackingError);
        expect(candidate.indexProvenance).toStrictEqual(singles[i].indexProvenance);
        expect(candidate.missing).toStrictEqual(singles[i].missing);
        expect(candidate.unverified).toStrictEqual(singles[i].unverified);
        expect(Object.isFrozen(candidate)).toBe(true);
        expect(Object.isFrozen(candidate.fees)).toBe(true);
        expect(Object.isFrozen(candidate.missing)).toBe(true);
        expect(Object.isFrozen(candidate.unverified)).toBe(true);
      }
    }

    // 共享路径确实覆盖了可计算与缺失分支
    expect(shared[0].trackingDeviation).toBeDefined();
    expect(shared[0].trackingError).toBeDefined();
    expect(shared[0].indexProvenance).toEqual(SHARED_INDEX_METADATA);
    expect(shared[4].trackingDeviation).toBeDefined();
    expect(shared[4].annualizedReturn).toBeDefined();
    expect(shared[5].annualizedReturn).toBeDefined();
    expect(shared[5].trackingDeviation).toBeDefined();
    expect(shared[5].scale).toBeUndefined();
    expect(shared[5].missing.map((m) => m.field)).toEqual(expect.arrayContaining(['scale', 'fees.managementPercentPerYear']));
    expect(shared[6].annualizedReturn).toBeUndefined();
    expect(shared[6].missing.map((m) => m.field)).toEqual(expect.arrayContaining(['totalReturnSeries', 'trackingDeviation', 'trackingError']));
    expect(shared[7].trackingDeviation).toBeUndefined();
    expect(shared[7].trackingError).toBeUndefined();
    expect(shared[7].annualizedReturn).toBeUndefined();
  });

  it('同一次批量比较共享指数窗口派生：5 只产品只迭代/过滤指数各一次（逐产品单算为 5 次）', () => {
    const dates = BASE_DATES.slice(0, 12);
    const index = dates.map((date, i) => L(date, 1 + i * 0.003));
    const profiles = Array.from({ length: 5 }, (_, i) => makeProfile({
      code: `15910${i}`,
      totalReturnSeries: seriesOn(dates, i * 0.01),
    }));

    const sharedInstrument = instrumentedIndex(index);
    const sharedResults = compareProductProfiles(profiles.map((profile) => ({ profile, indexLevels: sharedInstrument.proxy })));
    expect(sharedInstrument.stats.filterCalls).toBe(1);
    expect(sharedInstrument.stats.iteratorCalls).toBe(1);

    const singleInstrument = instrumentedIndex(index);
    const singleResults = profiles.map((profile) => compareProductProfile({ profile, indexLevels: singleInstrument.proxy }));
    expect(singleInstrument.stats.filterCalls).toBe(5);
    expect(singleInstrument.stats.iteratorCalls).toBe(5);
    expect(sharedInstrument.stats.elementReads).toBeLessThan(singleInstrument.stats.elementReads);

    for (let i = 0; i < profiles.length; i += 1) {
      expect(fingerprint(sharedResults[i])).toBe(fingerprint(singleResults[i]));
      expect(sharedResults[i].trackingDeviation).toBeDefined();
      expect(sharedResults[i].trackingError).toBeDefined();
    }
  });

  it('不同窗口分别缓存且不串用；相同窗口复用同一份派生数据', () => {
    const dates = BASE_DATES.slice(0, 10);
    const index = dates.map((date, i) => L(date, 1 + i * 0.004));
    const earlyA = makeProfile({
      code: '159020',
      totalReturnSeries: [L('2026-11-19', 0.99), ...seriesOn(dates.slice(0, 6), 0.1)],
    });
    const earlyB = makeProfile({
      code: '159021',
      totalReturnSeries: [L('2026-11-19', 0.98), ...seriesOn(dates.slice(0, 6), 0.2)],
    });
    const late = makeProfile({
      code: '159022',
      totalReturnSeries: [...seriesOn(dates.slice(4), 0.3), L('2026-12-31', 1.4)],
    });
    const profiles = [earlyA, earlyB, late];

    const instrument = instrumentedIndex(index);
    const shared = compareProductProfiles(profiles.map((profile) => ({ profile, indexLevels: instrument.proxy })));
    // earlyA 与 earlyB 默认窗口相同（2026-11-19 起），late 默认窗口不同（至 2026-12-31 止）→ 只派生两次。
    expect(instrument.stats.filterCalls).toBe(2);
    expect(instrument.stats.iteratorCalls).toBe(1);

    const singles = profiles.map((profile) => compareProductProfile({ profile, indexLevels: index }));
    for (let i = 0; i < profiles.length; i += 1) {
      expect(fingerprint(shared[i])).toBe(fingerprint(singles[i]));
    }
    expect(shared[0].trackingDeviation?.startDate).toBe(dates[0]);
    expect(shared[0].trackingDeviation?.endDate).toBe(dates[5]);
    expect(shared[2].trackingDeviation?.startDate).toBe(dates[4]);
    expect(shared[2].trackingDeviation?.endDate).toBe(dates[9]);
  });

  it('prepared 只绑定同一指数序列引用：其他序列/窗口/口径/元数据不跨用，结果与独立计算一致', () => {
    const dates = BASE_DATES.slice(0, 10);
    const indexA = dates.map((date, i) => L(date, 1 + i * 0.01));
    const indexB = dates.map((date, i) => L(date, 2 + (i % 3 === 0 ? i * 0.05 : i * 0.015)));
    const profileA = makeProfile({ code: '159030', totalReturnSeries: seriesOn(dates, 0.1) });
    const preparedA = prepareProductCompareIndex(indexA);

    const withA = sharedInput(profileA, { indexLevels: indexA });
    const withB = sharedInput(profileA, { indexLevels: indexB });
    const resultA = compareProductProfile(withA, preparedA);
    const resultBShared = compareProductProfile(withB, preparedA);
    const resultBFresh = compareProductProfile(withB);
    expect(fingerprint(resultBShared)).toBe(fingerprint(resultBFresh));
    expect(fingerprint(resultBShared)).not.toBe(fingerprint(resultA));
    expect(resultA.trackingDeviation).toBeDefined();
    expect(resultBShared.trackingDeviation).toBeDefined();

    const window1 = { startDate: dates[2], endDate: dates[7] };
    const window2 = { startDate: dates[1], endDate: dates[8] };
    const firstW1 = compareProductProfile({ ...withA, window: window1 }, preparedA);
    const firstW2 = compareProductProfile({ ...withA, window: window2 }, preparedA);
    const reuseW1 = compareProductProfile({ ...withA, window: window1 }, preparedA);
    expect(fingerprint(firstW1)).toBe(fingerprint(compareProductProfile({ ...withA, window: window1 })));
    expect(fingerprint(firstW2)).toBe(fingerprint(compareProductProfile({ ...withA, window: window2 })));
    expect(fingerprint(reuseW1)).toBe(fingerprint(firstW1));
    expect(fingerprint(firstW1)).not.toBe(fingerprint(firstW2));

    const mismatch = compareProductProfile({
      ...withA,
      indexReturnType: 'price_return',
      requiredIndexReturnType: 'total_return',
    }, preparedA);
    expect(mismatch.trackingDeviation).toBeUndefined();
    expect(mismatch.trackingError).toBeUndefined();
    expect(fingerprint(mismatch)).toBe(fingerprint(compareProductProfile({
      ...withA,
      indexReturnType: 'price_return',
      requiredIndexReturnType: 'total_return',
    })));

    const badMetadata = compareProductProfile({
      ...withA,
      indexMetadata: { ...SHARED_INDEX_METADATA, responseSha256: 'xyz' },
    }, preparedA);
    expect(badMetadata.indexProvenance).toBeUndefined();
    expect(badMetadata.trackingDeviation).toBeDefined();
    expect(fingerprint(badMetadata)).toBe(fingerprint(compareProductProfile({
      ...withA,
      indexMetadata: { ...SHARED_INDEX_METADATA, responseSha256: 'xyz' },
    })));
  });

  it('边界与非法输入下共享路径与单产品路径结果/抛错完全一致（缺索引/冲突/非法值/样本不足/口径/窗口/空点）', () => {
    const dates = BASE_DATES.slice(0, 8);
    const baseIndex = dates.map((date, i) => L(date, 1 + i * 0.01));
    const baseSeries = seriesOn(dates, 0.1);
    const profileBase = makeProfile({ code: '159040', totalReturnSeries: baseSeries });
    const edgeInputs: Array<{ readonly name: string; readonly input: ProductCompareInput }> = [
      { name: 'no-index', input: { profile: profileBase } },
      { name: 'empty-index', input: { profile: profileBase, indexLevels: [] } },
      { name: 'one-point-index', input: { profile: profileBase, indexLevels: [baseIndex[0]] } },
      { name: 'unsorted-index', input: { profile: profileBase, indexLevels: [...baseIndex].reverse() } },
      { name: 'index-duplicate-equal', input: { profile: profileBase, indexLevels: [...baseIndex, { ...baseIndex[3] }] } },
      { name: 'index-duplicate-conflict', input: { profile: profileBase, indexLevels: [...baseIndex, { date: baseIndex[3].date, value: baseIndex[3].value + 1 }] } },
      { name: 'index-invalid-date', input: { profile: profileBase, indexLevels: [...baseIndex, { date: '2026/01/01', value: 1 }] } },
      { name: 'index-invalid-date-in-window', input: { profile: profileBase, indexLevels: [...baseIndex, { date: '2026/01/01', value: 1 }], window: { startDate: dates[0], endDate: '2026-12-31' } } },
      { name: 'index-nonpositive', input: { profile: profileBase, indexLevels: [...baseIndex, { date: '2026-12-31', value: 0 }] } },
      { name: 'index-null-point', input: { profile: profileBase, indexLevels: [...baseIndex, null as unknown as LevelPoint] } },
      { name: 'index-null-point-window', input: { profile: profileBase, indexLevels: [...baseIndex, null as unknown as LevelPoint], window: { startDate: dates[0], endDate: dates[7] } } },
      { name: 'etf-conflict', input: { profile: makeProfile({ code: '159041', totalReturnSeries: [...baseSeries, { date: dates[3], value: 9 }] }), indexLevels: baseIndex } },
      { name: 'etf-one-point', input: { profile: makeProfile({ code: '159042', totalReturnSeries: [baseSeries[0]] }), indexLevels: baseIndex } },
      { name: 'no-overlap', input: { profile: profileBase, indexLevels: baseIndex.map((p) => ({ date: p.date.replace('2026-', '2020-'), value: p.value })) } },
      { name: 'window-outside', input: { profile: profileBase, indexLevels: baseIndex, window: { startDate: '1990-01-01', endDate: '1990-12-31' } } },
      { name: 'window-partial', input: { profile: profileBase, indexLevels: baseIndex, window: { startDate: dates[2], endDate: dates[5] } } },
      { name: 'min-observations-high', input: { profile: profileBase, indexLevels: baseIndex, minObservations: 6 } },
      { name: 'missing-etf-series', input: { profile: makeProfile({ code: '159043', totalReturnSeries: undefined }), indexLevels: baseIndex } },
      { name: 'missing-fees-scale', input: { profile: makeProfile({ code: '159044', totalReturnSeries: baseSeries, fees: {}, latestScale: undefined }), indexLevels: baseIndex } },
      { name: 'caliber-mismatch', input: { profile: profileBase, indexLevels: baseIndex, indexReturnType: 'price_return', requiredIndexReturnType: 'total_return' } },
      { name: 'caliber-match', input: { profile: profileBase, indexLevels: baseIndex, indexReturnType: 'price_return', requiredIndexReturnType: 'price_return' } },
      { name: 'unavailable-reason', input: { profile: profileBase, indexLevelsUnavailableReason: '指数水平 HTTP 503' } },
      { name: 'valid-metadata', input: { profile: profileBase, indexLevels: baseIndex, indexCode: '000300', indexReturnType: 'total_return', requiredIndexReturnType: 'total_return', indexMetadata: SHARED_INDEX_METADATA } },
      { name: 'invalid-metadata', input: { profile: profileBase, indexLevels: baseIndex, indexCode: '000300', indexReturnType: 'total_return', requiredIndexReturnType: 'total_return', indexMetadata: { ...SHARED_INDEX_METADATA, httpStatus: 500 } } },
      { name: 'non-etf', input: { profile: { ...profileBase, name: '测试混合基金' }, indexLevels: baseIndex } },
    ];

    for (const { name, input } of edgeInputs) {
      const single = outcomeOf(() => compareProductProfile(input));
      const prepared = prepareProductCompareIndex(input.indexLevels);
      const withPrepared = outcomeOf(() => compareProductProfile(input, prepared));
      const batch = outcomeOf(() => compareProductProfiles([input])[0]);
      expect(withPrepared, name).toStrictEqual(single);
      expect(batch, name).toStrictEqual(single);
    }

    const conflictResult = compareProductProfile({
      profile: profileBase,
      indexLevels: [...baseIndex, { date: baseIndex[3].date, value: baseIndex[3].value + 1 }],
    });
    expect(conflictResult.trackingDeviation).toBeUndefined();
    expect(conflictResult.trackingError).toBeUndefined();
    expect(conflictResult.annualizedReturn).toBeDefined();
    expect(conflictResult.missing.map((m) => m.field)).toEqual(expect.arrayContaining(['trackingDeviation', 'trackingError']));
  });
});
