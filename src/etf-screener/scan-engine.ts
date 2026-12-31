/** ETF 扫描器 —— 单只 ETF 日线 → 三周期快照 → 整批快照（P3，§7）。
 *
 * 纯函数组装层：不请求网络、不写文件。输入是（已抓取并校验的）单只日线 +
 * 基础资料，输出 EtfScanRow / EtfScanSnapshot。三周期 snapshot 复用 snapshot.ts
 * 与现有 macd.ts。
 */
import { TECHNICAL_FORMULA_VERSION } from '../technical-state/config';
import { buildPeriodSnapshot } from './snapshot';
import {
  ETF_RPS_POOL_CONFIG,
  evaluateEtfProductionStrategies,
  type EtfRpsScanHistory,
} from './etf-production-strategies';
import type { MacdQuoteContext } from '../macd';
import { AGGREGATION_VERSION, COMPARISON_POLICY_VERSION, EMA_SEED_POLICY, SCAN_SNAPSHOT_SCHEMA_VERSION, SOURCE_UNIVERSE_VERSION } from './presets';
import type { DailyBar } from './history';
import { calendarForExchange, findMissingTradingDays, type TradingCalendar } from './trading-calendar';
import type {
  EtfAssetClass,
  EtfBenchmarkMetadata,
  EtfClassificationSourceEvidence,
  EtfListingSourceEvidence,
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
  benchmark?: EtfBenchmarkMetadata;
  classificationSource?: EtfClassificationSourceEvidence;
  sourceEvidence?: EtfListingSourceEvidence;
  daily: readonly DailyBar[];
  historySource?: string;
  quoteSource?: string;
  quoteTime?: string;
  tradingDate?: string;
  /** Exchange-verified trading calendar for this instrument (SH→SSE, SZ→SZSE). */
  calendar?: TradingCalendar;
}

export interface ScanSnapshotOptions {
  mode: ScanMode;
  asOf: string;
  adjustment?: 'none';
  rows: readonly ScanInputRow[];
}

export function buildEtfScanRow(input: ScanInputRow, expectedTradingDate?: string): EtfScanRow {
  // Quote provenance confirms the exchange trading date; one complete K-line provider
  // supplies the history. The two providers are independent and must not be forced equal.
  const hasSourceProvenance = Boolean(input.historySource && input.quoteSource);
  const dateMatchesSnapshot = !expectedTradingDate || input.tradingDate === expectedTradingDate;
  const quoteClock = input.quoteTime?.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})/);
  const quoteAfterClose = Boolean(
    quoteClock && quoteClock[1] === input.tradingDate && quoteClock[2] >= '15:00:00',
  );
  const latestDailyDate = input.daily.at(-1)?.date;
  const missingAfterCloseBar = quoteAfterClose && latestDailyDate !== input.tradingDate;
  // Production default is the exchange-verified calendar (SH→SSE, SZ→SZSE); callers may
  // override it explicitly. A bar missing on a verified open day is a data error, not an
  // excuse to publish stale values. Outside verified coverage the calendar says nothing,
  // so the existing provenance gate (unavailable) still applies.
  const calendar = input.calendar ?? calendarForExchange(input.exchange);
  const missingCalendarDays = quoteAfterClose && input.tradingDate && dateMatchesSnapshot && hasSourceProvenance
    ? latestDailyDate === input.tradingDate
      // The window (latestDailyDate, tradingDate] is empty either way; skip building
      // a full-pool date Set only to get { days: [], coverageComplete: true }.
      ? { days: [], coverageComplete: true }
      : findMissingTradingDays(
        latestDailyDate,
        input.tradingDate,
        calendar,
        new Set(input.daily.map((bar) => bar.date)),
      )
    : undefined;
  const verifiedMissingDays = missingCalendarDays?.coverageComplete ? missingCalendarDays.days : [];
  const dataErrorReason = verifiedMissingDays.length > 0
    ? `交易日历确认 ${verifiedMissingDays.join(', ')} 为已核验开市日，但历史 K 线缺失，拒绝发布 ready 指标`
    : undefined;
  const quoteContext: MacdQuoteContext | undefined = hasSourceProvenance && dateMatchesSnapshot
    && !missingAfterCloseBar && !dataErrorReason && input.tradingDate
    ? { tradingDate: input.tradingDate, quotedAt: input.quoteTime }
    : undefined;
  const unavailableReason = !input.tradingDate
    ? '缺少可信源端交易日期，拒绝将历史 K 线标记为已确认'
    : !dateMatchesSnapshot
      ? '报价交易日期与扫描快照 asOf 不一致，拒绝确认该序列'
      : !hasSourceProvenance
        ? '缺少报价来源或历史 K 线来源，拒绝确认该序列'
        : missingAfterCloseBar
          ? `收盘后报价日期 ${input.tradingDate} 缺少对应日线，最新历史为 ${latestDailyDate ?? '无'}，拒绝确认该序列`
          : undefined;
  const dailySnapshot = buildPeriodSnapshot('daily', input.daily, quoteContext, unavailableReason, dataErrorReason);
  const strategyResults = evaluateEtfProductionStrategies({
    daily: input.daily,
    instrumentStatus: input.instrumentStatus,
    ...(dailySnapshot.lastBarDate ? { asOfDate: dailySnapshot.lastBarDate } : {}),
    stale: Boolean(unavailableReason || dataErrorReason),
  });
  return {
    code: input.code,
    name: input.name,
    exchange: input.exchange,
    assetClass: input.assetClass,
    marketScope: input.marketScope,
    ...(input.listingDate ? { listingDate: input.listingDate } : {}),
    instrumentStatus: input.instrumentStatus,
    ...(input.benchmark ? { benchmark: input.benchmark } : {}),
    ...(input.classificationSource ? { classificationSource: input.classificationSource } : {}),
    ...(input.sourceEvidence ? { sourceEvidence: input.sourceEvidence } : {}),
    periods: {
      monthly: buildPeriodSnapshot('monthly', input.daily, quoteContext, unavailableReason, dataErrorReason),
      weekly: buildPeriodSnapshot('weekly', input.daily, quoteContext, unavailableReason, dataErrorReason),
      daily: dailySnapshot,
    },
    ...(input.historySource ? { historySource: input.historySource } : {}),
    ...(input.quoteSource ? { quoteSource: input.quoteSource } : {}),
    ...(input.quoteTime ? { quoteTime: input.quoteTime } : {}),
    ...(input.tradingDate ? { tradingDate: input.tradingDate } : {}),
    strategyResults,
    fetchedAt: new Date().toISOString(),
    issues: [],
  };
}

/**
 * Retain only the minimal last 121 confirmed daily bars needed by scan-level RPS.
 * Full history arrays never leave the bounded worker.
 */
export function buildEtfRpsScanHistory(input: ScanInputRow, row: EtfScanRow): EtfRpsScanHistory {
  const hasProvenance = Boolean(input.historySource && input.quoteSource && row.tradingDate);
  const confirmedCutoff = row.periods.daily.lastBarDate;
  const selected = !hasProvenance
    ? []
    : confirmedCutoff
      ? input.daily.filter((bar) => bar.date <= confirmedCutoff)
      : input.daily;
  const recent = selected.slice(-ETF_RPS_POOL_CONFIG.minimumCloseBars);
  return {
    code: row.code,
    exchange: row.exchange,
    symbol: `${row.exchange}:${row.code}`,
    assetType: 'etf',
    provider: input.historySource ?? null,
    quoteSource: input.quoteSource ?? null,
    adjustment: 'none',
    tradingDate: row.tradingDate ?? null,
    dailyStatus: row.periods.daily.status,
    bars: recent.map((bar) => ({
      date: bar.date,
      close: bar.close,
      ...(bar.high !== undefined ? { high: bar.high } : {}),
    })),
  };
}

export interface ScanSnapshotRowsOptions {
  mode: ScanMode;
  asOf: string;
  adjustment?: 'none';
  rows: readonly EtfScanRow[];
}

/** Assemble the immutable snapshot envelope from rows already compacted by the scan workers. */
export function buildEtfScanSnapshotFromRows(options: ScanSnapshotRowsOptions): EtfScanSnapshot {
  const generatedAt = new Date().toISOString();
  return {
    schemaVersion: SCAN_SNAPSHOT_SCHEMA_VERSION,
    mode: options.mode,
    asOf: options.asOf,
    generatedAt,
    adjustment: 'none',
    macdFormulaVersion: TECHNICAL_FORMULA_VERSION,
    emaSeedPolicy: EMA_SEED_POLICY,
    aggregationVersion: AGGREGATION_VERSION,
    comparisonPolicyVersion: COMPARISON_POLICY_VERSION,
    sourceUniverseVersion: SOURCE_UNIVERSE_VERSION,
    rows: options.rows.map((row) => ({ ...row, fetchedAt: generatedAt })),
  };
}

export function buildEtfScanSnapshot(options: ScanSnapshotOptions): EtfScanSnapshot {
  const rows = options.rows.map((row) => buildEtfScanRow(row, options.asOf));
  return buildEtfScanSnapshotFromRows({ ...options, rows });
}