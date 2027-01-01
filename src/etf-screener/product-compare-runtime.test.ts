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
  type ProductCompareInput,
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
