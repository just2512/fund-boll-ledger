/** ETF 扫描器 —— 单只 ETF 日线 → 三周期快照 → 整批快照（P3，§7）。
 *
 * 纯函数组装层：不请求网络、不写文件。输入是（已抓取并校验的）单只日线 +
 * 基础资料，输出 EtfScanRow / EtfScanSnapshot。三周期 snapshot 复用 snapshot.ts
 * 与现有 macd.ts。
 */
import { TECHNICAL_FORMULA_VERSION } from '../technical-state/config';
import { buildPeriodSnapshot } from './snapshot';
import { AGGREGATION_VERSION, COMPARISON_POLICY_VERSION, EMA_SEED_POLICY, SCAN_SNAPSHOT_SCHEMA_VERSION, SOURCE_UNIVERSE_VERSION } from './presets';
import type { DailyBar } from './history';
import type {
  EtfAssetClass,
  EtfExchange,
  EtfInstrumentStatus,
  EtfMarketScope,
  EtfScanRow,
  EtfScanSnapshot,
  ScanMode,
} from './types';

export interface ScanInputRow {
  code: string;
  name: string;
  exchange: EtfExchange;
  assetClass: EtfAssetClass;
  marketScope: EtfMarketScope;
  listingDate?: string;
  instrumentStatus: EtfInstrumentStatus;
  daily: readonly DailyBar[];
  historySource?: string;
  quoteSource?: string;
  quoteTime?: string;
}

export interface ScanSnapshotOptions {
  mode: ScanMode;
  asOf: string;
  adjustment?: 'none' | 'qfq';
  rows: readonly ScanInputRow[];
}

export function buildEtfScanRow(input: ScanInputRow): EtfScanRow {
  return {
    code: input.code,
    name: input.name,
    exchange: input.exchange,
    assetClass: input.assetClass,
    marketScope: input.marketScope,
    ...(input.listingDate ? { listingDate: input.listingDate } : {}),
    instrumentStatus: input.instrumentStatus,
    periods: {
      monthly: buildPeriodSnapshot('monthly', input.daily),
      weekly: buildPeriodSnapshot('weekly', input.daily),
      daily: buildPeriodSnapshot('daily', input.daily),
    },
    ...(input.historySource ? { historySource: input.historySource } : {}),
    ...(input.quoteSource ? { quoteSource: input.quoteSource } : {}),
    ...(input.quoteTime ? { quoteTime: input.quoteTime } : {}),
    fetchedAt: new Date().toISOString(),
    issues: [],
  };
}

export function buildEtfScanSnapshot(options: ScanSnapshotOptions): EtfScanSnapshot {
  return {
    schemaVersion: SCAN_SNAPSHOT_SCHEMA_VERSION,
    mode: options.mode,
    asOf: options.asOf,
    generatedAt: new Date().toISOString(),
    adjustment: options.adjustment ?? 'none',
    macdFormulaVersion: TECHNICAL_FORMULA_VERSION,
    emaSeedPolicy: EMA_SEED_POLICY,
    aggregationVersion: AGGREGATION_VERSION,
    comparisonPolicyVersion: COMPARISON_POLICY_VERSION,
    sourceUniverseVersion: SOURCE_UNIVERSE_VERSION,
    rows: options.rows.map(buildEtfScanRow),
  };
}