/** ETF 多周期扫描器 —— 数据契约类型（P0）。
 *
 * 依据 docs/ETF_SCANNER_EXECUTION_HANDBOOK.md §3、§4、§7。
 * 本模块只声明类型，不包含任何运行时逻辑；纯逻辑见 filter.ts。
 */

/** 比较运算符（§3.4）。gt / lte 与 gte / lt 在容差边界上分别互补。 */
export type CompareOp = 'gt' | 'gte' | 'eq' | 'lte' | 'lt';

/** 可参与比较的 MACD 指标（§3.4）。difMinusDea 是独立字段，不属于比较指标。 */
export type MacdMetric = 'dif' | 'dea' | 'histogram';

/** 比较规则右值：零轴，或另一个指标。 */
export type RuleRight =
  | { kind: 'zero' }
  | { kind: 'metric'; metric: MacdMetric };

export interface CompareRule {
  left: MacdMetric;
  op: CompareOp;
  right: RuleRight;
}

export type PeriodKey = 'monthly' | 'weekly' | 'daily';

export interface PeriodCondition {
  enabled: boolean;
  /** 用户历史资格门槛，不得低于 MIN_MACD_BARS（35）。 */
  minBars: number;
  rules: CompareRule[];
}

/** 版本化容差（§3.3）：mode=relative-to-close，eps = value * abs(close)。 */
export interface TolerancePolicy {
  version: string;
  mode: 'relative-to-close';
  value: number;
}

export interface FilterConfig {
  schemaVersion: 1;
  monthly: PeriodCondition;
  weekly: PeriodCondition;
  daily: PeriodCondition;
  combine: 'and';
  tolerance: TolerancePolicy;
}

/** 资产分类（§4.1）。跨境不是独立类别，可与股票 ETF 同时成立。 */
export type EtfAssetClass = 'stock' | 'bond' | 'commodity' | 'money' | 'other';
export type EtfMarketScope = 'domestic' | 'cross_border';
export type EtfExchange = 'SH' | 'SZ';
export type EtfInstrumentStatus =
  | 'active' | 'suspended' | 'delisted' | 'stale' | 'unknown';

export type ScanMode = 'confirmed' | 'preview';
export type PeriodDataStatus =
  | 'ready' | 'insufficient_history' | 'data_error' | 'unavailable';

export interface PeriodMetricSnapshot {
  period: PeriodKey;
  status: PeriodDataStatus;
  dif?: number;
  dea?: number;
  /** DIF - DEA，独立字段，绝不能与 histogram（2DIF-2DEA）混同。 */
  difMinusDea?: number;
  histogram?: number;
  close?: number;
  barCount: number;
  lastBarDate?: string;
  /** preview 模式下进行中周期为 true；confirmed 恒为 false。 */
  provisional: boolean;
  source?: string;
  reason?: string;
}

export interface EtfScanRow {
  code: string;
  name: string;
  exchange: EtfExchange;
  assetClass: EtfAssetClass;
  marketScope: EtfMarketScope;
  listingDate?: string;
  instrumentStatus: EtfInstrumentStatus;
  periods: Record<PeriodKey, PeriodMetricSnapshot>;
  historySource?: string;
  quoteSource?: string;
  quoteTime?: string;
  fetchedAt: string;
  issues: string[];
}

export interface EtfScanSnapshot {
  schemaVersion: number;
  mode: ScanMode;
  /** 指标确认 / 预览数据日期，不得用生成时间代替。 */
  asOf: string;
  generatedAt: string;
  adjustment: 'none' | 'qfq';
  macdFormulaVersion: string;
  emaSeedPolicy: string;
  aggregationVersion: string;
  comparisonPolicyVersion: string;
  sourceUniverseVersion: string;
  rows: EtfScanRow[];
}