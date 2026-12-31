/**
 * Batch33 股票筛选引擎与结果模型。
 *
 * 只消费冻结契约 `StockHistoryResult`（stock-history-contract.ts）与官方股票池
 * listing（official-stock-universe.ts）；策略计算全部复用现有
 * `runStrategyPipeline` / `executeReadyStrategy` / `resolveStrategyReadiness` /
 * `aggregateStrategyResults` 与 Sequoia 策略实现，不新建指标、策略或行情 Provider。
 *
 * 股票适用范围与就绪门槛：
 * - 必须先有已验证的前复权历史（STOCK_SCREENING_ADJUSTMENT = 'qfq'）；
 * - 复权未验证、口径不一致、历史失败、身份不符、非法 as-of 日期时，适用策略一律
 *   UNKNOWN 并带明确原因，绝不输出 MATCH / NO_MATCH；
 * - HighTightFlag 仅 ETF，对股票恒为 N/A（不参与聚合）；
 * - 状态策略默认排除 ST / 退市 / 停牌 / 退市整理期（复用 filterStockUniverse），
 *   无法核实的字段保持 UNKNOWN 并显式计数，不猜测。
 */
import type { DailyBar } from '../etf-screener/history';
import { hasCompleteOhlcv } from '../etf-screener/history';
import { isIsoDate } from '../iso-date';
import {
  aggregateStrategyResults,
  notApplicableResult,
  type StrategyAggregation,
} from '../etf-screener/strategy-results';
import { runStrategyPipeline } from '../etf-screener/strategy-pipeline';
import type { StrategyReadinessEvidence } from '../etf-screener/strategy-readiness';
import {
  HIGH_TIGHT_FLAG_STRATEGY_DEFINITION,
  MA_ALIGNMENT_STRATEGY_DEFINITION,
  MA_VOLUME_STRATEGY_DEFINITION,
  TURTLE_TRADE_STRATEGY_DEFINITION,
  evaluateHighTightFlagStrategy,
  evaluateMaAlignmentStrategy,
  evaluateMaVolumeStrategy,
  evaluateTurtleTradeStrategy,
  type HighTightFlagParameters,
  type MaAlignmentParameters,
  type MaVolumeParameters,
  type TurtleTradeParameters,
} from '../etf-screener/sequoia-strategies';
import type { AssetType, StrategyCombine, StrategyDefinition, StrategyResult } from '../etf-screener/types';
import {
  filterStockUniverse,
  type OfficialStockListing,
  type StockBoard,
  type StockDelistingPeriodStatus,
  type StockExchange,
  type StockExclusionReason,
  type StockListingStatus,
  type StockStStatus,
  type StockSuspensionStatus,
  type StockUniverseFilterPolicy,
} from './official-stock-universe';
import {
  STOCK_SCREENING_ADJUSTMENT,
  type StockAdjustment,
  type StockAdjustmentVerification,
  type StockHistoryResult,
} from './stock-history-contract';

/**
 * 股票筛选使用的单证券策略定义：与 ETF 单证券集合相同，但 HighTightFlag
 * supportedAssets 仅 ['etf']，readiness 会对股票直接返回 N/A。
 */
export const STOCK_SCREENING_STRATEGY_DEFINITIONS: readonly StrategyDefinition[] = [
  MA_VOLUME_STRATEGY_DEFINITION,
  TURTLE_TRADE_STRATEGY_DEFINITION,
  HIGH_TIGHT_FLAG_STRATEGY_DEFINITION,
  MA_ALIGNMENT_STRATEGY_DEFINITION,
];

const MAX_REQUIRED_BARS = Math.max(
  ...STOCK_SCREENING_STRATEGY_DEFINITIONS.map((definition) => definition.requiredBars),
);

const OHLCV_AND_CLOSE_FIELDS = ['open', 'high', 'low', 'close', 'volume', 'amount'] as const;

export type StockScreeningVerdict = 'MATCH' | 'NO_MATCH' | 'UNKNOWN' | 'EXCLUDED';

/** 由官方 listing 状态字段派生的就绪状态；不猜测缺失字段。 */
export type StockInstrumentStatus = 'active' | 'suspended' | 'delisted' | 'unknown';

export interface StockScreeningOptions {
  /** 复用 official-stock-universe 的过滤策略；缺省为默认策略（排除 ST/退市/停牌/退市整理期）。 */
  statusPolicy?: Partial<StockUniverseFilterPolicy>;
  /** 策略聚合方式；缺省 AND（任一 UNKNOWN 则 UNKNOWN，N/A 排除，全部 MATCH 才 MATCH）。 */
  combine?: StrategyCombine;
}

export interface StockScreeningInput {
  listing: OfficialStockListing;
  history: StockHistoryResult;
  /** 只计算该日期（含）及之前的 bars；非法日期 → 所有适用策略 UNKNOWN INVALID_AS_OF_DATE。 */
  asOfDate?: string;
  options?: StockScreeningOptions;
}

export interface StockScreeningRow {
  readonly assetType: 'stock';
  readonly exchange: StockExchange;
  readonly code: string;
  readonly name: string;
  readonly board: StockBoard;
  readonly listingStatus: StockListingStatus;
  readonly stStatus: StockStStatus;
  readonly delistingPeriod: StockDelistingPeriodStatus;
  readonly suspensionStatus: StockSuspensionStatus;
  readonly instrumentStatus: StockInstrumentStatus;
  /** 复权口径；history 失败时取失败结果的请求口径。 */
  readonly adjustment: StockAdjustment | null;
  readonly adjustmentVerification: StockAdjustmentVerification | null;
  readonly provider: string | null;
  readonly parserVersion: string | null;
  readonly sourceUrl: string | null;
  readonly fetchedAt: string | null;
  /** as-of 过滤后实际参与判定的 bar 数（history 失败时为 0）。 */
  readonly barCount: number;
  readonly firstBarDate: string | null;
  readonly lastBarDate: string | null;
  readonly asOfDate: string | null;
  /** 被状态策略排除（默认 ST/退市/停牌/退市整理期）；被排除行不输出 MATCH/NO_MATCH。 */
  readonly excluded: boolean;
  readonly exclusionReasons: readonly StockExclusionReason[];
  readonly strategyResults: readonly StrategyResult[];
  readonly aggregate: StrategyAggregation;
  readonly verdict: StockScreeningVerdict;
  /** 所有 UNKNOWN 策略原因去重（保留出现顺序）。 */
  readonly unknownReasons: readonly string[];
}

export interface StockScreeningStatusUnknownCounts {
  readonly stStatus: number;
  readonly delistingPeriod: number;
  readonly suspensionStatus: number;
  readonly listingStatus: number;
}

export interface StockScreeningSummary {
  readonly total: number;
  readonly verdictCounts: Readonly<Record<StockScreeningVerdict, number>>;
  /** 被状态策略排除的行数（同时计入 verdictCounts.EXCLUDED）。 */
  readonly excluded: number;
  /** 每种排除原因涉及的行数（同一行同原因计一次）。 */
  readonly exclusionReasonCounts: Readonly<Record<string, number>>;
  /** 每种 UNKNOWN 原因涉及的行数（同一行同一原因去重后计一次）。 */
  readonly unknownReasonCounts: Readonly<Record<string, number>>;
  readonly unknownStatusCounts: StockScreeningStatusUnknownCounts;
  readonly adjustment: StockAdjustment;
  readonly asOfDate: string | null;
}

export interface StockScreeningResult {
  readonly schemaVersion: 1;
  readonly assetType: 'stock';
  readonly adjustment: StockAdjustment;
  readonly asOfDate: string | null;
  readonly rows: readonly StockScreeningRow[];
  readonly summary: StockScreeningSummary;
}

function cloneVerification(verification: StockAdjustmentVerification): StockAdjustmentVerification {
  if (verification.status === 'unknown') {
    return { status: 'unknown', reason: verification.reason };
  }
  const refs = verification.evidenceRefsByAdjustment as Partial<Record<StockAdjustment, readonly string[]>> | undefined;
  const copy = (method: StockAdjustment): string[] => {
    const values = refs?.[method];
    return Array.isArray(values) ? values.map((value) => String(value)) : [];
  };
  return {
    status: 'verified',
    adjustment: verification.adjustment,
    evidenceRefsByAdjustment: { none: copy('none'), qfq: copy('qfq'), hfq: copy('hfq') },
  };
}

function hasCompleteEvidenceRefs(verification: StockAdjustmentVerification): boolean {
  if (verification.status !== 'verified') return false;
  const refs = verification.evidenceRefsByAdjustment as Partial<Record<StockAdjustment, readonly string[]>> | undefined;
  if (!refs) return false;
  return (['none', 'qfq', 'hfq'] as const).every((method) => {
    const values = refs[method];
    return Array.isArray(values) && values.length > 0 && values.every((ref) => typeof ref === 'string' && ref.trim().length > 0);
  });
}

/** 历史/复权/身份层的前置门槛；返回 undefined 表示可以进入 readiness + 策略执行。 */
function preGateReason(
  listing: OfficialStockListing,
  history: StockHistoryResult,
  asOfDate: string | undefined,
): string | undefined {
  if (asOfDate !== undefined && !isIsoDate(asOfDate)) return 'INVALID_AS_OF_DATE';
  if (history.ok !== true) {
    const detail = typeof history.error === 'string' && history.error.trim().length > 0 ? `:${history.error}` : '';
    return `HISTORY_UNAVAILABLE${detail}`;
  }
  const series = history.history;
  if (series.code !== listing.code || series.exchange !== listing.exchange) {
    return `STOCK_IDENTITY_MISMATCH:expected=${listing.exchange}:${listing.code},actual=${series.exchange}:${series.code}`;
  }
  if (series.adjustment !== STOCK_SCREENING_ADJUSTMENT) {
    return `STOCK_ADJUSTMENT_MISMATCH:expected=${STOCK_SCREENING_ADJUSTMENT},actual=${series.adjustment}`;
  }
  const verification = series.adjustmentVerification;
  if (!verification || verification.status !== 'verified') {
    const reason = verification?.status === 'unknown' && verification.reason.trim().length > 0
      ? `:${verification.reason}`
      : '';
    return `STOCK_ADJUSTMENT_UNVERIFIED${reason}`;
  }
  if (verification.adjustment !== series.adjustment) {
    return `STOCK_ADJUSTMENT_UNVERIFIED:adjustment_mismatch:expected=${series.adjustment},actual=${verification.adjustment}`;
  }
  if (!hasCompleteEvidenceRefs(verification)) {
    return 'STOCK_ADJUSTMENT_UNVERIFIED:missing_evidence_refs';
  }
  return undefined;
}

/** 适用策略全部 UNKNOWN（带同一前置原因），不适用策略保持 N/A；不执行任何策略计算。 */
function preGateStrategyResults(reason: string): StrategyResult[] {
  return STOCK_SCREENING_STRATEGY_DEFINITIONS.map((definition): StrategyResult =>
    definition.supportedAssets.includes('stock')
      ? { strategyId: definition.id, assetType: 'stock', status: 'UNKNOWN', reason }
      : notApplicableResult(definition.id, 'stock'),
  );
}

export function deriveStockInstrumentStatus(listing: OfficialStockListing): StockInstrumentStatus {
  if (listing.listingStatus === 'delisted' || listing.delistingPeriod === 'yes') return 'delisted';
  if (listing.listingStatus === 'unknown') return 'unknown';
  if (listing.suspensionStatus === 'suspended') return 'suspended';
  return 'active';
}

/**
 * 股票筛选只接受完整 OHLCV：窗口内有任何一根缺字段/非法，availableFields 为空，
 * readiness 对适用策略返回 UNKNOWN MISSING_FIELD，而不是让 close-only 策略产出 MATCH。
 */
function stockAvailableFields(bars: readonly DailyBar[]): string[] {
  if (bars.length === 0) return [];
  const window = bars.slice(-MAX_REQUIRED_BARS);
  return window.every((bar) => hasCompleteOhlcv(bar)) ? [...OHLCV_AND_CLOSE_FIELDS] : [];
}

function executeStockStrategy(
  definition: StrategyDefinition,
  assetType: AssetType,
  bars: readonly DailyBar[],
): StrategyResult {
  if (assetType !== 'stock') {
    return {
      strategyId: definition.id,
      assetType,
      status: 'UNKNOWN',
      reason: 'UNSUPPORTED_ASSET_FOR_STOCK_SCREENING_STRATEGY',
    };
  }
  if (definition.id === MA_VOLUME_STRATEGY_DEFINITION.id) {
    const parameters = definition.parametersByAsset.stock as unknown as MaVolumeParameters | undefined;
    return evaluateMaVolumeStrategy({ bars, assetType, ...(parameters ? { parameters } : {}) });
  }
  if (definition.id === TURTLE_TRADE_STRATEGY_DEFINITION.id) {
    const parameters = definition.parametersByAsset.stock as unknown as TurtleTradeParameters | undefined;
    return evaluateTurtleTradeStrategy({ bars, assetType, ...(parameters ? { parameters } : {}) });
  }
  if (definition.id === HIGH_TIGHT_FLAG_STRATEGY_DEFINITION.id) {
    const parameters = definition.parametersByAsset.stock as unknown as HighTightFlagParameters | undefined;
    return evaluateHighTightFlagStrategy({ bars, assetType, ...(parameters ? { parameters } : {}) });
  }
  if (definition.id === MA_ALIGNMENT_STRATEGY_DEFINITION.id) {
    const parameters = definition.parametersByAsset.stock as unknown as MaAlignmentParameters | undefined;
    return evaluateMaAlignmentStrategy({ bars, assetType, ...(parameters ? { parameters } : {}) });
  }
  return {
    strategyId: definition.id,
    assetType,
    status: 'UNKNOWN',
    reason: `UNSUPPORTED_STOCK_SCREENING_STRATEGY:${definition.id}`,
  };
}

/**
 * 被状态策略排除的行不得输出 MATCH / NO_MATCH：可判定的策略结果改写为带排除原因的
 * UNKNOWN；已有的 UNKNOWN（如 INSTRUMENT_DELISTED）与 N/A 原样保留。
 */
function applyExclusion(results: readonly StrategyResult[], reasons: readonly StockExclusionReason[]): StrategyResult[] {
  const reason = `STOCK_STATUS_EXCLUDED:${reasons.join(',')}`;
  return results.map((result) => {
    if (result.status !== 'MATCH' && result.status !== 'NO_MATCH') return result;
    return { strategyId: result.strategyId, assetType: result.assetType, status: 'UNKNOWN', reason };
  });
}

function collectUnknownReasons(results: readonly StrategyResult[]): string[] {
  const seen = new Set<string>();
  const reasons: string[] = [];
  for (const result of results) {
    if (result.status !== 'UNKNOWN') continue;
    if (seen.has(result.reason)) continue;
    seen.add(result.reason);
    reasons.push(result.reason);
  }
  return reasons;
}

function freezeAggregation(aggregate: StrategyAggregation): StrategyAggregation {
  Object.freeze(aggregate.includedStrategyIds);
  Object.freeze(aggregate.excludedStrategyIds);
  return Object.freeze(aggregate);
}

function freezeRow(row: StockScreeningRow): StockScreeningRow {
  Object.freeze(row.exclusionReasons);
  Object.freeze(row.unknownReasons);
  for (const result of row.strategyResults) Object.freeze(result);
  Object.freeze(row.strategyResults);
  if (row.adjustmentVerification) {
    if (row.adjustmentVerification.status === 'verified') {
      const refs = row.adjustmentVerification.evidenceRefsByAdjustment;
      Object.freeze(refs.none);
      Object.freeze(refs.qfq);
      Object.freeze(refs.hfq);
      Object.freeze(refs);
    }
    Object.freeze(row.adjustmentVerification);
  }
  freezeAggregation(row.aggregate);
  return Object.freeze(row);
}

interface HistoryFields {
  adjustment: StockAdjustment | null;
  adjustmentVerification: StockAdjustmentVerification | null;
  provider: string | null;
  parserVersion: string | null;
  sourceUrl: string | null;
  fetchedAt: string | null;
  barCount: number;
  firstBarDate: string | null;
  lastBarDate: string | null;
}

function historyFields(history: StockHistoryResult, selectedBars: readonly DailyBar[]): HistoryFields {
  if (history.ok !== true) {
    return {
      adjustment: history.adjustment,
      adjustmentVerification: null,
      provider: null,
      parserVersion: null,
      sourceUrl: null,
      fetchedAt: null,
      barCount: 0,
      firstBarDate: null,
      lastBarDate: null,
    };
  }
  const series = history.history;
  return {
    adjustment: series.adjustment,
    adjustmentVerification: cloneVerification(series.adjustmentVerification),
    provider: series.provider,
    parserVersion: series.parserVersion,
    sourceUrl: series.sourceUrl,
    fetchedAt: series.fetchedAt,
    barCount: selectedBars.length,
    firstBarDate: selectedBars.length > 0 ? selectedBars[0].date : null,
    lastBarDate: selectedBars.length > 0 ? selectedBars[selectedBars.length - 1].date : null,
  };
}

/** 评估单只股票：status 过滤 → 复权/身份前置门槛 → readiness/策略 → 聚合 → 不可变行。 */
export function evaluateStockScreening(input: StockScreeningInput): StockScreeningRow {
  const { listing, history, asOfDate } = input;
  const combine: StrategyCombine = input.options?.combine ?? 'AND';
  const selection = filterStockUniverse([listing], input.options?.statusPolicy ?? {});
  const exclusionReasons = selection.included.length === 1
    ? []
    : (selection.excluded[0]?.reasons ?? []);
  const excluded = exclusionReasons.length > 0;

  const gateReason = preGateReason(listing, history, asOfDate);
  const selectedBars = history.ok === true && (asOfDate === undefined || isIsoDate(asOfDate))
    ? history.history.bars.filter((bar) => asOfDate === undefined || bar.date <= asOfDate)
    : [];

  let results: StrategyResult[];
  if (gateReason !== undefined) {
    results = preGateStrategyResults(gateReason);
  } else if (history.ok === true) {
    const evidence: StrategyReadinessEvidence = {
      availableFields: stockAvailableFields(selectedBars),
      availableIndicators: [],
      availableBars: selectedBars.length,
      stale: false,
      instrumentStatus: deriveStockInstrumentStatus(listing),
      sourceMismatch: false,
      adjustment: history.history.adjustment,
      adjustmentVerification: history.history.adjustmentVerification,
    };
    results = runStrategyPipeline({
      assetType: 'stock',
      definitions: STOCK_SCREENING_STRATEGY_DEFINITIONS,
      evidence,
      combine,
      execute: (definition, assetType) => executeStockStrategy(definition, assetType, selectedBars),
    }).results;
  } else {
    // 类型不可达：history.ok !== true 已在 preGateReason 返回 HISTORY_UNAVAILABLE。
    results = preGateStrategyResults('HISTORY_UNAVAILABLE');
  }

  if (excluded) results = applyExclusion(results, exclusionReasons);
  const aggregate = freezeAggregation(aggregateStrategyResults('stock', results, combine));
  const verdict: StockScreeningVerdict = excluded ? 'EXCLUDED' : aggregate.status;
  const fields = historyFields(history, selectedBars);

  return freezeRow({
    assetType: 'stock',
    exchange: listing.exchange,
    code: listing.code,
    name: listing.name,
    board: listing.board,
    listingStatus: listing.listingStatus,
    stStatus: listing.stStatus,
    delistingPeriod: listing.delistingPeriod,
    suspensionStatus: listing.suspensionStatus,
    instrumentStatus: deriveStockInstrumentStatus(listing),
    ...fields,
    asOfDate: asOfDate ?? null,
    excluded,
    exclusionReasons: [...exclusionReasons],
    strategyResults: [...results],
    aggregate,
    verdict,
    unknownReasons: collectUnknownReasons(results),
  });
}

function freezeCounts(counts: Record<string, number>): Readonly<Record<string, number>> {
  return Object.freeze({ ...counts });
}

/** 按行汇总各 verdict、排除原因、UNKNOWN 原因与官方状态未知计数。 */
export function summarizeStockScreening(
  rows: readonly StockScreeningRow[],
  asOfDate: string | null = null,
): StockScreeningSummary {
  const verdictCounts: Record<StockScreeningVerdict, number> = { MATCH: 0, NO_MATCH: 0, UNKNOWN: 0, EXCLUDED: 0 };
  const exclusionReasonCounts: Record<string, number> = {};
  const unknownReasonCounts: Record<string, number> = {};
  const unknownStatusCounts = { stStatus: 0, delistingPeriod: 0, suspensionStatus: 0, listingStatus: 0 };

  for (const row of rows) {
    verdictCounts[row.verdict] += 1;
    if (row.stStatus === 'unknown') unknownStatusCounts.stStatus += 1;
    if (row.delistingPeriod === 'unknown') unknownStatusCounts.delistingPeriod += 1;
    if (row.suspensionStatus === 'unknown') unknownStatusCounts.suspensionStatus += 1;
    if (row.listingStatus === 'unknown') unknownStatusCounts.listingStatus += 1;
    for (const reason of new Set(row.exclusionReasons)) {
      exclusionReasonCounts[reason] = (exclusionReasonCounts[reason] ?? 0) + 1;
    }
    for (const reason of new Set(row.unknownReasons)) {
      unknownReasonCounts[reason] = (unknownReasonCounts[reason] ?? 0) + 1;
    }
  }

  return Object.freeze({
    total: rows.length,
    verdictCounts: Object.freeze(verdictCounts),
    excluded: verdictCounts.EXCLUDED,
    exclusionReasonCounts: freezeCounts(exclusionReasonCounts),
    unknownReasonCounts: freezeCounts(unknownReasonCounts),
    unknownStatusCounts: Object.freeze(unknownStatusCounts),
    adjustment: STOCK_SCREENING_ADJUSTMENT,
    asOfDate,
  });
}

/** 汇总为可序列化、不可变的筛选结果。 */
export function buildStockScreeningResult(
  rows: readonly StockScreeningRow[],
  asOfDate: string | null = null,
): StockScreeningResult {
  const frozenRows = Object.freeze([...rows]);
  return Object.freeze({
    schemaVersion: 1 as const,
    assetType: 'stock' as const,
    adjustment: STOCK_SCREENING_ADJUSTMENT,
    asOfDate,
    rows: frozenRows,
    summary: summarizeStockScreening(frozenRows, asOfDate),
  });
}
