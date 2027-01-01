/** P9 同指数 ETF 产品质量比较 —— 比较运行时（纯函数）。
 *
 * 只消费已验证的产品资料 profile（见 fund-product-source.ts）与调用方提供的同口径指数水平
 * 序列；不排名、不推荐、不按 MACD 排序。所有缺失/未核验字段显式返回 MISSING 与原因：
 * - TD / TE 复用 product-compare.ts 的 trackingDeviation / alignActiveReturns / trackingError，
 *   只有在“同口径指数水平 + 复权净值总收益水平（totalReturnSeries）、日期对齐、样本 ≥ 门槛”
 *   时才计算；否则 undefined + missing reason。
 * - 年化收益复用 annualize，交易日因子沿用 product-compare.ts 的 ANNUALIZATION_TRADING_DAYS
 *   （252，单一来源），输入为复权净值总收益水平，tradingDays = 窗口内相邻观测间隔数。
 * - IOPV / 折溢价 / 流动性（成交量、成交额、换手率）无已验证来源，固定标记 MISSING。
 */

import {
  ANNUALIZATION_TRADING_DAYS,
  annualize,
  trackingError,
  type LevelPoint,
  type IndexReturnType,
  type TrackingDeviationResult,
} from './product-compare';
import type {
  FundFeeEvidence,
  FundFeeKey,
  FundProductIssue,
  FundProductProfile,
} from './fund-product-source';
import { feeEvidenceMissingReason } from './fund-product-source';
import type { IndexLevelMetadata } from './index-level-source';

export { ANNUALIZATION_TRADING_DAYS } from './product-compare';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MIN_OBSERVATIONS_FLOOR = 2;

export interface CompareWindow {
  readonly startDate: string;
  readonly endDate: string;
}

export interface ProductCompareInput {
  readonly profile: FundProductProfile;
  /**
   * 同口径指数水平序列：需与 profile.totalReturnSeries 同口径（同指数编制机构/代码/收益口径，
   * 指数总收益水平）且日期为 YYYY-MM-DD。缺失时 TD / TE 返回 MISSING。
   */
  readonly indexLevels?: readonly LevelPoint[];
  readonly indexCode?: string;
  /** 指数水平序列的收益口径（来自 index-level-source 元数据）。 */
  readonly indexReturnType?: IndexReturnType;
  /** 该组要求的收益口径；与 indexReturnType 不一致时 TD/TE 不计算（不混用价格/总收益口径）。 */
  readonly requiredIndexReturnType?: IndexReturnType;
  /** 指数水平获取/校验失败的明确原因；只在缺少 indexLevels 时用于 MISSING 说明。 */
  readonly indexLevelsUnavailableReason?: string;
  /** 指数水平来源元数据（来自 index-level-source）；缺失或不完整时不产出 indexProvenance。 */
  readonly indexMetadata?: IndexLevelMetadata;
  /** 观察窗口；缺省取 ETF 与指数序列的最早/最晚日期。 */
  readonly window?: CompareWindow;
  /** 最小观测门槛（默认 2，对齐 product-compare.ts 的样本 <2 → MISSING 约定）。 */
  readonly minObservations?: number;
}

export interface ProductFeeView {
  readonly managementPercentPerYear?: number;
  readonly custodianPercentPerYear?: number;
  readonly salesServicePercentPerYear?: number;
  readonly display: {
    readonly management: string;
    readonly custodian: string;
    readonly salesService: string;
  };
}

export interface ProductScaleView {
  readonly date: string;
  readonly scaleYi: number;
  readonly display: string;
}

export interface ProductCompareIndexProvenance {
  readonly indexProvider: string;
  readonly indexCode: string;
  readonly seriesCode: string;
  readonly returnType: IndexReturnType;
  readonly sourceId: string;
  readonly url: string;
  readonly httpStatus: number;
  readonly responseBytes: number;
  readonly responseSha256: string;
  readonly fetchedAt: string;
}

export interface ProductCompareResult {
  readonly code: string;
  readonly name: string;
  readonly indexCode?: string;
  readonly fees: ProductFeeView;
  /** 三项费率的逐项证据（披露/未披露/解析失败/抓取失败 + 来源 URL、抓取时间、单位）；旧 profile 无证据时为空数组。 */
  readonly feeEvidence: readonly FundFeeEvidence[];
  readonly scale?: ProductScaleView;
  readonly trackingDeviation?: TrackingDeviationResult;
  readonly trackingError?: number;
  readonly annualizedReturn?: number;
  readonly annualizationTradingDays: number;
  /** 本次 TD/TE 实际使用的同口径指数序列来源证据；未使用、口径不一致或元数据不完整时 undefined（不伪造）。 */
  readonly indexProvenance?: ProductCompareIndexProvenance;
  /** 缺失字段（含 profile 自带缺失与本次计算不满足口径的指标），status 固定 MISSING。 */
  readonly missing: readonly FundProductIssue[];
  /** 无已验证数据源的字段，固定显式 MISSING。 */
  readonly unverified: readonly FundProductIssue[];
}

const PROVENANCE_SHA256_RE = /^[0-9a-f]{64}$/;
const PROVENANCE_RETURN_TYPES: readonly IndexReturnType[] = ['price_return', 'total_return', 'net_total_return'];
const PROVENANCE_SOURCE_IDS: readonly string[] = ['eastmoney', 'tencent', 'csindex', 'cnindex'];

/**
 * 校验并冻结指数序列来源证据（HTTP 状态必须为实际 2xx、SHA-256 必须为 64 位小写十六进制）；
 * 不完整、与本次请求口径/代码不一致或没有同口径序列时不产出证据，调用方显示 MISSING。
 */
export function resolveIndexProvenance(args: {
  readonly metadata?: IndexLevelMetadata;
  readonly indexCode?: string;
  readonly indexReturnType?: IndexReturnType;
  readonly requiredIndexReturnType?: IndexReturnType;
  readonly hasLevels: boolean;
}): ProductCompareIndexProvenance | undefined {
  if (!args.hasLevels) return undefined;
  const meta = args.metadata;
  if (!meta || typeof meta !== 'object') return undefined;
  if (typeof meta.indexProvider !== 'string' || meta.indexProvider.trim() === '') return undefined;
  if (typeof meta.indexCode !== 'string' || meta.indexCode.trim() === '') return undefined;
  if (typeof meta.seriesCode !== 'string' || meta.seriesCode.trim() === '') return undefined;
  if (!PROVENANCE_RETURN_TYPES.includes(meta.returnType)) return undefined;
  if (typeof meta.sourceId !== 'string' || !PROVENANCE_SOURCE_IDS.includes(meta.sourceId)) return undefined;
  if (typeof meta.url !== 'string' || meta.url.trim() === '') return undefined;
  if (typeof meta.httpStatus !== 'number' || !Number.isInteger(meta.httpStatus) || meta.httpStatus < 200 || meta.httpStatus >= 300) {
    return undefined;
  }
  if (typeof meta.responseBytes !== 'number' || !Number.isInteger(meta.responseBytes) || meta.responseBytes <= 0) return undefined;
  if (typeof meta.responseSha256 !== 'string' || !PROVENANCE_SHA256_RE.test(meta.responseSha256)) return undefined;
  if (typeof meta.fetchedAt !== 'string' || meta.fetchedAt.trim() === '') return undefined;
  if (args.indexCode !== undefined && meta.indexCode !== args.indexCode) return undefined;
  if (args.indexReturnType !== undefined && meta.returnType !== args.indexReturnType) return undefined;
  if (args.requiredIndexReturnType !== undefined && meta.returnType !== args.requiredIndexReturnType) return undefined;
  return Object.freeze({
    indexProvider: meta.indexProvider,
    indexCode: meta.indexCode,
    seriesCode: meta.seriesCode,
    returnType: meta.returnType,
    sourceId: meta.sourceId,
    url: meta.url,
    httpStatus: meta.httpStatus,
    responseBytes: meta.responseBytes,
    responseSha256: meta.responseSha256,
    fetchedAt: meta.fetchedAt,
  });
}

export const P9_UNVERIFIED_FIELDS: readonly FundProductIssue[] = Object.freeze([
  Object.freeze({
    field: 'iopv',
    status: 'MISSING' as const,
    reason: 'IOPV 无已验证公开数据源，未核验',
  }),
  Object.freeze({
    field: 'premiumDiscountPercent',
    status: 'MISSING' as const,
    reason: '缺少可信 IOPV / 参考净值，折溢价不计算',
  }),
  Object.freeze({
    field: 'liquidity',
    status: 'MISSING' as const,
    reason: '成交量 / 成交额 / 换手率未从已验证产品资料源取得，不伪造',
  }),
]);

function formatFee(value: number | undefined): string {
  return value === undefined ? 'MISSING' : `${value.toFixed(2)}%（每年）`;
}

function safeFee(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function filterByWindow(series: readonly LevelPoint[], window: CompareWindow): LevelPoint[] {
  return series.filter((point) => point.date >= window.startDate && point.date <= window.endDate);
}

function resolveWindow(
  etfSeries: readonly LevelPoint[] | undefined,
  indexRange: CompareWindow | undefined,
): CompareWindow | undefined {
  let startDate = indexRange?.startDate;
  let endDate = indexRange?.endDate;
  if (etfSeries) {
    for (const point of etfSeries) {
      if (!point || typeof point.date !== 'string') continue;
      if (startDate === undefined || point.date < startDate) startDate = point.date;
      if (endDate === undefined || point.date > endDate) endDate = point.date;
    }
  }
  return startDate !== undefined && endDate !== undefined ? { startDate, endDate } : undefined;
}

/** 与 product-compare.ts 的 toMap 同规则（该文件不在本任务可改范围）：校验日期/值/同日冲突。 */
function toValueMap(series: readonly LevelPoint[]): Map<string, number> | undefined {
  const map = new Map<string, number>();
  for (const point of series) {
    if (!point || !ISO_DATE_RE.test(point.date) || !Number.isFinite(point.value) || point.value <= 0) return undefined;
    const existing = map.get(point.date);
    if (existing !== undefined && existing !== point.value) return undefined;
    map.set(point.date, point.value);
  }
  return map;
}

/** 与 product-compare.ts 的 dailyReturns 同规则：从已校验的日期→值 Map 生成升序日收益（丢弃首根）。 */
function dailyReturnsFromMap(map: Map<string, number> | undefined): Array<{ date: string; r: number }> | undefined {
  if (!map || map.size < 2) return undefined;
  const dates = [...map.keys()].sort();
  const out: Array<{ date: string; r: number }> = [];
  for (let i = 1; i < dates.length; i += 1) {
    const prev = map.get(dates[i - 1])!;
    const curr = map.get(dates[i])!;
    out.push({ date: dates[i], r: curr / prev - 1 });
  }
  return out;
}

/** 与 product-compare.ts 的 trackingDeviation 同公式；复用已构建的 ETF/指数窗口 Map。 */
function trackingDeviationFromMaps(
  etfValues: ReadonlyMap<string, number> | undefined,
  indexValues: ReadonlyMap<string, number> | undefined,
): TrackingDeviationResult | undefined {
  if (!etfValues || !indexValues) return undefined;
  const dates = [...etfValues.keys()].filter((date) => indexValues.has(date)).sort();
  if (dates.length < 2) return undefined;
  const first = dates[0];
  const last = dates[dates.length - 1];
  const etfTotal = etfValues.get(last)! / etfValues.get(first)! - 1;
  const indexTotal = indexValues.get(last)! / indexValues.get(first)! - 1;
  const signed = etfTotal - indexTotal;
  return { signed, absolute: Math.abs(signed), startDate: first, endDate: last, n: dates.length };
}

/** 与 product-compare.ts 的 alignActiveReturns 同规则；复用已构建的 ETF/指数窗口日收益。 */
function alignActiveReturnsFromReturns(
  etfReturns: ReadonlyArray<{ readonly date: string; readonly r: number }> | undefined,
  indexReturns: ReadonlyArray<{ readonly date: string; readonly r: number }> | undefined,
  indexReturnByDate: ReadonlyMap<string, number> | undefined,
): Array<{ date: string; etfReturn: number; indexReturn: number; activeReturn: number }> | undefined {
  if (!etfReturns || !indexReturns || !indexReturnByDate) return undefined;
  const out: Array<{ date: string; etfReturn: number; indexReturn: number; activeReturn: number }> = [];
  for (const point of etfReturns) {
    const indexReturn = indexReturnByDate.get(point.date);
    if (indexReturn === undefined) continue;
    out.push({ date: point.date, etfReturn: point.r, indexReturn, activeReturn: point.r - indexReturn });
  }
  return out;
}

/** 单个比较窗口内已校验的指数派生数据（同一次比较内按窗口复用，不跨口径）。 */
export interface PreparedIndexWindowData {
  /** 窗口内指数水平 日期→值；存在非法值/日期或同日冲突时为 undefined。 */
  readonly values: ReadonlyMap<string, number> | undefined;
  /** 窗口内指数日度收益（按日期升序）；样本 <2 或非法时为 undefined。 */
  readonly returns: ReadonlyArray<{ readonly date: string; readonly r: number }> | undefined;
  /** 日度收益按日期查找表；与 returns 同时为 undefined。 */
  readonly returnByDate: ReadonlyMap<string, number> | undefined;
}

/** 可复用的已准备指数序列：同一比较内多只产品共享窗口解析与指数派生计算。 */
export interface PreparedProductCompareIndex {
  /** 本 context 绑定的指数序列；只有引用完全相同的输入才复用（不跨序列复用）。 */
  readonly indexLevels: readonly LevelPoint[] | undefined;
  /** 指数序列自身的日期范围（等价于 resolveWindow 对 indexSeries 的扫描结果）。 */
  dateRange(): CompareWindow | undefined;
  /** 取指定窗口内的指数派生数据（同一窗口只过滤/校验/求日收益一次）。 */
  windowData(window: CompareWindow): PreparedIndexWindowData;
}

const EMPTY_INDEX_WINDOW_DATA: PreparedIndexWindowData = Object.freeze({
  values: undefined,
  returns: undefined,
  returnByDate: undefined,
});

function deriveIndexWindowData(
  indexLevels: readonly LevelPoint[] | undefined,
  window: CompareWindow,
): PreparedIndexWindowData {
  if (!indexLevels) return EMPTY_INDEX_WINDOW_DATA;
  const inWindow = filterByWindow(indexLevels, window);
  const values = toValueMap(inWindow);
  const returns = dailyReturnsFromMap(values);
  const returnByDate = returns ? new Map(returns.map((point) => [point.date, point.r])) : undefined;
  return Object.freeze({ values, returns, returnByDate });
}

/**
 * 为一条指数水平序列创建可复用的已准备 context：日期范围、窗口过滤、日期→值 Map、
 * 日度收益与查找表都按窗口只计算一次，供同一次多产品比较共享；不缓存任何跨序列/跨口径结果。
 */
export function prepareProductCompareIndex(indexLevels?: readonly LevelPoint[]): PreparedProductCompareIndex {
  let dateRangeResolved = false;
  let dateRangeValue: CompareWindow | undefined;
  const windowCache = new Map<string, Map<string, PreparedIndexWindowData>>();
  return Object.freeze({
    indexLevels,
    dateRange(): CompareWindow | undefined {
      if (!dateRangeResolved) {
        dateRangeResolved = true;
        if (indexLevels) {
          let startDate: string | undefined;
          let endDate: string | undefined;
          for (const point of indexLevels) {
            if (!point || typeof point.date !== 'string') continue;
            if (startDate === undefined || point.date < startDate) startDate = point.date;
            if (endDate === undefined || point.date > endDate) endDate = point.date;
          }
          if (startDate !== undefined && endDate !== undefined) dateRangeValue = { startDate, endDate };
        }
      }
      return dateRangeValue;
    },
    windowData(window: CompareWindow): PreparedIndexWindowData {
      let byEnd = windowCache.get(window.startDate);
      if (!byEnd) {
        byEnd = new Map<string, PreparedIndexWindowData>();
        windowCache.set(window.startDate, byEnd);
      }
      let data = byEnd.get(window.endDate);
      if (!data) {
        data = deriveIndexWindowData(indexLevels, window);
        byEnd.set(window.endDate, data);
      }
      return data;
    },
  });
}

function resolveMinObservations(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return MIN_OBSERVATIONS_FLOOR;
  return Math.max(MIN_OBSERVATIONS_FLOOR, Math.floor(value));
}

function issue(field: string, reason: string): FundProductIssue {
  return Object.freeze({ field, status: 'MISSING' as const, reason });
}

/**
 * 比较单只 ETF 产品。仅接受名称含 ETF 的 profile（非 ETF 抛错），不排名、不推荐。
 * 可选的 preparedIndex 仅在绑定到同一条指数序列引用时复用；否则按本次输入现算（不跨序列复用）。
 */
export function compareProductProfile(
  input: ProductCompareInput,
  preparedIndex?: PreparedProductCompareIndex,
): ProductCompareResult {
  const { profile } = input;
  if (!/ETF/i.test(profile.name)) {
    throw new Error(`仅支持 ETF 产品比较：${profile.code}「${profile.name}」名称不含 ETF`);
  }

  const missing: FundProductIssue[] = profile.missing.map((entry) => Object.freeze({ ...entry }));
  const missingFields = new Set(missing.map((entry) => entry.field));
  const addMissing = (field: string, reason: string): void => {
    if (missingFields.has(field)) return;
    missing.push(issue(field, reason));
    missingFields.add(field);
  };

  const management = safeFee(profile.fees.managementPercentPerYear);
  const custodian = safeFee(profile.fees.custodianPercentPerYear);
  const salesService = safeFee(profile.fees.salesServicePercentPerYear);
  const feeEvidence = Object.freeze((profile.feeEvidence ?? []).map((entry) => Object.freeze({ ...entry })));
  const evidenceFor = (key: FundFeeKey): FundFeeEvidence | undefined =>
    feeEvidence.find((entry) => entry.field === key);
  const addFeeMissing = (key: FundFeeKey, fallback: string): void => {
    const evidence = evidenceFor(key);
    addMissing(`fees.${key}`, evidence && evidence.status !== 'disclosed'
      ? feeEvidenceMissingReason(evidence)
      : fallback);
  };
  if (management === undefined) addFeeMissing('managementPercentPerYear', '管理费率缺失或非法（未披露不填 0）');
  if (custodian === undefined) addFeeMissing('custodianPercentPerYear', '托管费率缺失或非法（未披露不填 0）');
  if (salesService === undefined) addFeeMissing('salesServicePercentPerYear', '销售服务费率缺失或非法（未披露不填 0）');
  const fees: ProductFeeView = Object.freeze({
    managementPercentPerYear: management,
    custodianPercentPerYear: custodian,
    salesServicePercentPerYear: salesService,
    display: Object.freeze({
      management: formatFee(management),
      custodian: formatFee(custodian),
      salesService: formatFee(salesService),
    }),
  });

  let scale: ProductScaleView | undefined;
  if (
    profile.latestScale
    && ISO_DATE_RE.test(profile.latestScale.date)
    && Number.isFinite(profile.latestScale.scaleYi)
    && profile.latestScale.scaleYi > 0
  ) {
    scale = Object.freeze({
      date: profile.latestScale.date,
      scaleYi: profile.latestScale.scaleYi,
      display: `${profile.latestScale.scaleYi.toFixed(2)} 亿元（${profile.latestScale.date}）`,
    });
  } else {
    addMissing('scale', '基金规模数据缺失或非法（亿元，需带日期）');
  }

  const minObservations = resolveMinObservations(input.minObservations);
  const etfSeries = profile.totalReturnSeries;
  const indexSeries = input.indexLevels;
  // 只复用绑定到同一条指数序列引用的已准备数据；否则按本次输入现算（不跨序列/口径复用）。
  const prepared = preparedIndex && preparedIndex.indexLevels === indexSeries
    ? preparedIndex
    : prepareProductCompareIndex(indexSeries);
  const window = input.window ?? resolveWindow(etfSeries, prepared.dateRange());

  if (!etfSeries) {
    addMissing('totalReturnSeries', '缺少复权净值总收益水平序列');
  }
  if (!window) {
    addMissing('annualizedReturn', '无可计算日期范围');
  }

  let td: TrackingDeviationResult | undefined;
  let te: number | undefined;
  let annualizedReturn: number | undefined;
  let etfValues: Map<string, number> | undefined;
  let etfReturns: Array<{ date: string; r: number }> | undefined;

  // 年化总收益：仅用复权净值总收益水平（equityReturn 复利口径），不用累计净值。
  // ETF 窗口过滤/校验/日收益在此构建一次，供年化、TD、TE 共用。
  if (etfSeries && window) {
    const etfWindow = filterByWindow(etfSeries, window);
    etfValues = toValueMap(etfWindow);
    etfReturns = dailyReturnsFromMap(etfValues);
    if (etfWindow.length < minObservations) {
      addMissing('annualizedReturn', `窗口 ${window.startDate}~${window.endDate} 内复权净值总收益水平样本 ${etfWindow.length} < 门槛 ${minObservations}`);
    } else if (!etfReturns || etfReturns.length === 0) {
      addMissing('annualizedReturn', '复权净值总收益序列在窗口内样本不足 2、存在同日冲突或非法值');
    } else {
      const totalReturn = etfReturns.reduce((acc, point) => acc * (1 + point.r), 1) - 1;
      const value = annualize(totalReturn, etfReturns.length);
      if (value === undefined) {
        addMissing('annualizedReturn', '年化输入非法（总收益 <= -100% 或交易日数 <= 0）');
      } else {
        annualizedReturn = value;
      }
    }
  } else if (!etfSeries) {
    addMissing('annualizedReturn', '缺少复权净值总收益水平序列（totalReturnSeries）');
  }

  // TD / TE：需要同口径指数水平序列；缺失/样本不足/日期不对齐一律 MISSING。
  if (!etfSeries) {
    addMissing('trackingDeviation', '缺少复权净值总收益水平序列（totalReturnSeries）');
    addMissing('trackingError', '缺少复权净值总收益水平序列（totalReturnSeries）');
  } else if (!indexSeries || indexSeries.length === 0) {
    const unavailable = input.indexLevelsUnavailableReason?.trim();
    const reason = unavailable
      ? `缺少同口径指数水平序列（${unavailable}）；无法与复权净值总收益水平对齐`
      : '缺少同口径指数水平序列（需传入同指数编制机构/代码/收益口径的指数总收益水平 LevelPoint[]，并与复权净值总收益水平日期对齐）';
    addMissing('trackingDeviation', reason);
    addMissing('trackingError', reason);
  } else if (
    input.indexReturnType !== undefined
    && input.requiredIndexReturnType !== undefined
    && input.indexReturnType !== input.requiredIndexReturnType
  ) {
    const reason = `指数收益口径不一致：需要 ${input.requiredIndexReturnType}，收到 ${input.indexReturnType}（价格/总收益口径不混用）`;
    addMissing('trackingDeviation', reason);
    addMissing('trackingError', reason);
  } else if (!window) {
    addMissing('trackingDeviation', '无可对齐日期范围');
    addMissing('trackingError', '无可对齐日期范围');
  } else {
    const indexWindow = prepared.windowData(window);
    const deviation = trackingDeviationFromMaps(etfValues, indexWindow.values);
    if (!deviation) {
      addMissing('trackingDeviation', `窗口 ${window.startDate}~${window.endDate} 内 ETF 与指数同日对齐观测不足 2、存在同日冲突或非法值`);
    } else if (deviation.n < minObservations) {
      addMissing('trackingDeviation', `窗口内同日对齐观测 ${deviation.n} < 门槛 ${minObservations}`);
    } else {
      td = deviation;
    }

    const aligned = alignActiveReturnsFromReturns(etfReturns, indexWindow.returns, indexWindow.returnByDate);
    if (!aligned) {
      addMissing('trackingError', '窗口内 ETF 或指数序列样本不足 2、存在同日冲突或非法值');
    } else if (aligned.length < minObservations) {
      addMissing('trackingError', `窗口内对齐日度主动收益样本 ${aligned.length} < 门槛 ${minObservations}`);
    } else {
      const error = trackingError(aligned.map((point) => point.activeReturn));
      if (error === undefined) {
        addMissing('trackingError', '主动收益样本不足 2 或方差非法');
      } else {
        te = error;
      }
    }
  }

  const indexProvenance = resolveIndexProvenance({
    metadata: input.indexMetadata,
    indexCode: input.indexCode,
    indexReturnType: input.indexReturnType,
    requiredIndexReturnType: input.requiredIndexReturnType,
    hasLevels: Boolean(indexSeries && indexSeries.length > 0),
  });

  return Object.freeze({
    code: profile.code,
    name: profile.name,
    indexCode: input.indexCode,
    fees,
    feeEvidence,
    scale,
    trackingDeviation: td,
    trackingError: te,
    annualizedReturn,
    annualizationTradingDays: ANNUALIZATION_TRADING_DAYS,
    indexProvenance,
    missing: Object.freeze(missing),
    unverified: P9_UNVERIFIED_FIELDS,
  });
}

/** 同行产品批量比较：共享同一指数序列引用（===）的已准备指数数据，按输入顺序返回，不做排名/推荐/筛选。 */
export function compareProductProfiles(inputs: readonly ProductCompareInput[]): ProductCompareResult[] {
  const preparedByIndex = new Map<readonly LevelPoint[], PreparedProductCompareIndex>();
  return inputs.map((input) => {
    const series = input.indexLevels;
    if (!series) return compareProductProfile(input);
    let prepared = preparedByIndex.get(series);
    if (!prepared) {
      prepared = prepareProductCompareIndex(series);
      preparedByIndex.set(series, prepared);
    }
    return compareProductProfile(input, prepared);
  });
}
