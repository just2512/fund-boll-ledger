/** ETF 多周期扫描器 —— 数据契约类型（P0 v1.1）。
 *
 * 依据 docs/ETF_SCANNER_EXECUTION_HANDBOOK.md v1.1 §3.4、§4、§7。
 * 只声明类型；纯逻辑见 filter.ts / migration.ts。
 */

/** v1.2 通用证券扫描契约。股票与 ETF 共用策略执行语义，行情字段按资产扩展。 */
export type AssetType = 'stock' | 'etf';
export type StrategyOutcome = 'MATCH' | 'NO_MATCH' | 'UNKNOWN' | 'N/A';
export type StrategyCombine = 'AND' | 'OR';

/** v1.2 approved ETF strategy ids: four single-security strategies plus scan-level RPS. */
export const HIGH_TIGHT_FLAG_STRATEGY_ID = 'sequoia-high-tight-flag' as const;
/** Project-defined MA alignment rule (handbook §4 approved range); not a Sequoia-X port. */
export const MA_ALIGNMENT_STRATEGY_ID = 'ma-alignment' as const;
export const RPS_STRATEGY_ID = 'sequoia-rps-breakout' as const;
export const APPROVED_STRATEGY_IDS = [
  'sequoia-ma-volume',
  'sequoia-turtle-trade',
  HIGH_TIGHT_FLAG_STRATEGY_ID,
  MA_ALIGNMENT_STRATEGY_ID,
  RPS_STRATEGY_ID,
] as const;
export type ApprovedStrategyId = typeof APPROVED_STRATEGY_IDS[number];

export interface StrategyDefinition {
  id: string;
  name: string;
  algorithmVersion: string;
  supportedAssets: readonly AssetType[];
  requiredFields: readonly string[];
  requiredIndicators: readonly string[];
  requiredBars: number;
  /** 股票与 ETF 参数必须显式分开；未声明的资产不允许继承另一资产参数。 */
  parametersByAsset: Readonly<Partial<Record<AssetType, Readonly<Record<string, unknown>>>>>;
}

interface StrategyResultBase {
  strategyId: string;
  assetType: AssetType;
  /** Scan-level RPS diagnostics (optional; absent on legacy snapshots and single-security strategies). */
  rps?: number;
  periodReturn?: number;
  rollingHigh?: number;
  poolCoverage?: number;
  poolRankable?: number;
  poolTotal?: number;
}

/** UNKNOWN 必须携带可追溯原因；不允许用无原因 UNKNOWN 或默认值伪装成可判断结果。 */
export type StrategyResult =
  | (StrategyResultBase & {
      status: 'MATCH' | 'NO_MATCH' | 'N/A';
      reason?: string;
    })
  | (StrategyResultBase & {
      status: 'UNKNOWN';
      reason: string;
    });

export interface SecurityScanRow {
  assetType: AssetType;
  exchange: string;
  symbol: string;
  name: string;
  instrumentStatus: 'active' | 'suspended' | 'delisted' | 'stale' | 'unknown';
  source: string;
  adjustment: 'none' | 'qfq' | 'hfq';
  quotedAt?: string;
  lastBarDate?: string;
  provisional?: boolean;
  strategyResults: StrategyResult[];
  etf?: {
    assetClass?: EtfAssetClass;
    marketScope?: EtfMarketScope;
    benchmark?: EtfBenchmarkMetadata;
  };
}

/** 比较运算符（五值，容差边界互补）。 */
export type CompareOp = 'gt' | 'gte' | 'eq' | 'lte' | 'lt';

/** 可参与比较的 MACD 指标。histogram 进入比较前会归一化为 H/2（DIF-DEA）。 */
export type MacdMetric = 'dif' | 'dea' | 'histogram';

export type MetricTransform = 'identity' | 'abs';

/** 滞后根数：0=最新一根，1=前一根，…最大 5。 */
export type LagBars = 0 | 1 | 2 | 3 | 4 | 5;

/** 规范化后处于价格差值尺度。constant 的 unit 固定为 canonical-price-difference。 */
export type Operand =
  | { kind: 'metric'; metric: MacdMetric; lagBars: LagBars; transform?: MetricTransform }
  | { kind: 'constant'; value: number; unit: 'canonical-price-difference' };

export type Rule =
  | { kind: 'compare'; left: Operand; op: CompareOp; right: Operand }
  | { kind: 'cross'; metric: 'dif' | 'histogram'; direction: 'up' | 'down'; withinBars: 1 | 2 | 3 | 4 | 5 };

export interface PeriodCondition {
  enabled: boolean;
  /** 用户历史资格门槛，不得低于 MIN_MACD_BARS（35）。 */
  minBars: number;
  /** 周期内规则组合。 */
  combine: 'and' | 'or';
  rules: Rule[];
}

/** 版本化容差：eps = value × |close|。 */
export interface TolerancePolicy {
  version: string;
  mode: 'relative-to-close';
  value: number;
}

export interface FilterConfig {
  schemaVersion: 2;
  monthly: PeriodCondition;
  weekly: PeriodCondition;
  daily: PeriodCondition;
  /** 启用周期之间的组合。 */
  periodCombine: 'and' | 'or';
  tolerance: TolerancePolicy;
  /** v1.2 已批准策略的固定选择（非通用 DSL）；缺省视为未选择。 */
  strategies?: readonly ApprovedStrategyId[];
}

export type EtfAssetClass = 'stock' | 'bond' | 'commodity' | 'money' | 'other' | 'unknown';
export type EtfMarketScope = 'domestic' | 'cross_border' | 'unknown';
export type EtfExchange = 'SH' | 'SZ';
export type EtfInstrumentStatus = 'active' | 'suspended' | 'delisted' | 'stale' | 'unknown';

/** 指数基准元数据（P1 预留，可选；未核验不得猜测）。 */
export interface EtfBenchmarkMetadata {
  verification: 'verified' | 'pending' | 'conflict';
  indexProvider?: string;
  indexCode?: string;
  indexName?: string;
  indexMethodologyVersion?: string;
  returnType?: 'price_return' | 'total_return' | 'net_total_return' | 'unknown';
  currency?: string;
  fxHedged?: boolean;
  strategyType?: 'passive' | 'enhanced' | 'leveraged' | 'inverse' | 'other' | 'unknown';
  replicationMethod?: 'full' | 'sampling' | 'synthetic' | 'other' | 'unknown';
  evidenceSource?: string;
  sourceUpdatedAt?: string;
  verifiedAt?: string;
}

export type ScanMode = 'confirmed' | 'preview';
export type PeriodDataStatus = 'ready' | 'insufficient_history' | 'data_error' | 'unavailable';
export type PeriodKey = 'monthly' | 'weekly' | 'daily';

/** 指标历史尾部单根。histogram 为原始两倍定义值。 */
export interface MacdHistorySnapshotPoint {
  date: string;
  close: number;
  dif: number;
  dea: number;
  histogram: number;
  provisional: boolean;
}

export interface PeriodMetricSnapshot {
  period: PeriodKey;
  status: PeriodDataStatus;
  dif?: number;
  dea?: number;
  /** DIF - DEA，独立字段，与 histogram（2DIF-2DEA）不可混同。 */
  difMinusDea?: number;
  histogram?: number;
  close?: number;
  barCount: number;
  lastBarDate?: string;
  provisional: boolean;
  /** 最近 10 根指标历史，用于 lag / cross 判断（§7）。 */
  historyTail: MacdHistorySnapshotPoint[];
  source?: string;
  reason?: string;
}

/** Official exchange classification fields retained with each scanner row. */
export interface EtfClassificationSourceEvidence {
  exchange: 'SSE' | 'SZSE';
  field: 'subClass' | 'tzlb';
  value: string;
  referenceUrl: string;
}

/** Original source request metadata; missing source snapshot dates remain null. */
export interface EtfListingSourceEvidence {
  endpoint: string;
  queryId: string;
  requestParams: Readonly<Record<string, string>>;
  requestedAt: string | null;
  responseSnapshotDate: string | null;
}

export interface EtfScanRow {
  code: string;
  name: string;
  exchange: EtfExchange;
  assetClass: EtfAssetClass;
  marketScope: EtfMarketScope;
  listingDate?: string;
  instrumentStatus: EtfInstrumentStatus;
  benchmark?: EtfBenchmarkMetadata;
  classificationSource?: EtfClassificationSourceEvidence;
  sourceEvidence?: EtfListingSourceEvidence;
  periods: Record<PeriodKey, PeriodMetricSnapshot>;
  historySource?: string;
  quoteSource?: string;
  quoteTime?: string;
  /** Trusted source-side trading date used to confirm the last daily/weekly/monthly bar. */
  tradingDate?: string;
  /** Production strategy results computed from the same-source confirmed daily series. */
  strategyResults?: StrategyResult[];
  fetchedAt: string;
  issues: string[];
}

export interface EtfScanSnapshot {
  schemaVersion: number;
  mode: ScanMode;
  asOf: string;
  generatedAt: string;
  adjustment: 'none';
  macdFormulaVersion: string;
  emaSeedPolicy: string;
  aggregationVersion: string;
  comparisonPolicyVersion: string;
  sourceUniverseVersion: string;
  rows: EtfScanRow[];
}