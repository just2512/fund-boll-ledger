/**
 * 股票筛选入口面板（Batch33 Worker B）。
 *
 * 只负责：加载官方股票池、按代码/勾选限定有界批量、逐只有界调用注入的
 * `StockHistoryLoader`、调用 `evaluateStockScreening` 并展示真实结果。
 * 不复制 Worker A 的历史/复权 Provider；未注入 loader 时明确显示不可用，
 * 不伪造结果，也不写基金账本（Fund）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  STOCK_SCREENING_STRATEGY_DEFINITIONS,
  buildStockScreeningResult,
  deriveStockInstrumentStatus,
  evaluateStockScreening,
  type StockScreeningResult,
  type StockScreeningRow,
  type StockScreeningVerdict,
} from './stock-screening';
import {
  STOCK_SCREENING_ADJUSTMENT,
  type StockHistoryLoader,
  type StockHistoryResult,
} from './stock-history-contract';
import type {
  OfficialStockListing,
  OfficialStockUniverseSnapshot,
  StockBoard,
  StockExchange,
} from './official-stock-universe';
import { fetchOfficialStockUniverse } from './official-stock-universe-fetch';

/**
 * 大批量二次确认阈值：选择超过该数量时需用户显式确认后才开始筛选。
 * 这不是数量上限，超过后仍按批次完整筛选。
 */
export const BULK_CONFIRMATION_THRESHOLD = 20;
/** 官方股票池勾选列表每次最多渲染的行数（配合筛选输入框），不是筛选数量上限。 */
export const MAX_UNIVERSE_LIST_ROWS = 50;

/** 选择数量超过确认阈值时需要二次确认；阈值及以下直接开始。 */
export function requiresBulkConfirmation(count: number): boolean {
  return count > BULK_CONFIRMATION_THRESHOLD;
}

export type StockScreeningRunDecision = 'none' | 'start' | 'confirm';

/**
 * 点击筛选按钮后的动作决策（纯函数，驱动 UI 状态）：
 * - 空选择 → 'none'（不发起请求）
 * - 非确认点击且数量超过阈值 → 'confirm'（只展示确认 UI，不发起请求）
 * - 已确认或数量 ≤ 阈值 → 'start'
 */
export function decideStockScreeningRun(count: number, confirmed: boolean): StockScreeningRunDecision {
  if (count <= 0) return 'none';
  if (!confirmed && requiresBulkConfirmation(count)) return 'confirm';
  return 'start';
}

export const STOCK_VERDICT_LABEL: Record<StockScreeningVerdict, string> = {
  MATCH: '匹配',
  NO_MATCH: '不匹配',
  UNKNOWN: '无法判断',
  EXCLUDED: '已排除',
};

const STRATEGY_STATUS_LABEL: Record<string, string> = {
  MATCH: '匹配',
  NO_MATCH: '不匹配',
  UNKNOWN: '无法判断',
  'N/A': '不适用',
};

const EXCLUSION_REASON_LABEL: Record<string, string> = {
  st: 'ST/*ST',
  delisting_period: '退市整理期',
  suspended: '停牌',
  not_listed: '非上市/已退市',
  new_listing: '新上市',
  listing_date_unknown: '上市日期未知',
  st_status_unknown: 'ST 状态未知',
  delisting_period_status_unknown: '退市整理期状态未知',
  suspended_status_unknown: '停牌状态未知',
  listing_status_unknown: '上市状态未知',
};

const INSTRUMENT_STATUS_LABEL: Record<string, string> = {
  active: '正常上市',
  suspended: '停牌',
  delisted: '退市/退市整理期',
  unknown: '状态未知',
};

const EXCHANGE_LABEL: Record<StockExchange, string> = { SSE: '上交所', SZSE: '深交所' };

const BOARD_LABEL: Record<StockBoard, string> = {
  main: '主板',
  star: '科创板',
  chinext: '创业板',
  unknown: '板块未知',
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function listingKey(listing: Pick<OfficialStockListing, 'exchange' | 'code'>): string {
  return `${listing.exchange}:${listing.code}`;
}

export interface ParsedStockCodes {
  /** 去重后的 6 位数字代码（保留输入顺序）；仅显式传入 maxCodes 时截断。 */
  codes: string[];
  /** 非 6 位数字的输入片段。 */
  invalid: string[];
  /** 被去重掉的重复代码个数。 */
  duplicates: number;
  /** 仅显式传入 maxCodes 时，超过该数量而被丢弃的有效代码个数。 */
  truncated: number;
}

/**
 * 解析逗号/空白/换行分隔的股票代码输入。
 * 默认不截断（无单次数量硬上限）；仅显式传入 maxCodes 时按该值截断。
 */
export function parseStockCodeList(
  text: string,
  maxCodes?: number,
): ParsedStockCodes {
  const tokens = text.split(/[\s,，;；、]+/).map((token) => token.trim()).filter((token) => token.length > 0);
  const codes: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  for (const token of tokens) {
    if (!/^\d{6}$/.test(token)) {
      invalid.push(token);
      continue;
    }
    if (seen.has(token)) {
      duplicates += 1;
      continue;
    }
    seen.add(token);
    codes.push(token);
  }
  const limit = maxCodes === undefined || !Number.isFinite(maxCodes)
    ? codes.length
    : Math.max(0, Math.floor(maxCodes));
  const accepted = codes.slice(0, limit);
  return { codes: accepted, invalid, duplicates, truncated: codes.length - accepted.length };
}

export interface StockCodeResolution {
  selected: OfficialStockListing[];
  missing: string[];
}

/** 用官方证券池的 listing 解析代码；找不到的代码显式返回，不构造猜测的身份。 */
export function resolveListingsByCodes(
  codes: readonly string[],
  listings: readonly OfficialStockListing[],
): StockCodeResolution {
  const byCode = new Map<string, OfficialStockListing>();
  for (const listing of listings) {
    if (!byCode.has(listing.code)) byCode.set(listing.code, listing);
  }
  const selected: OfficialStockListing[] = [];
  const missing: string[] = [];
  for (const code of codes) {
    const listing = byCode.get(code);
    if (listing) selected.push(listing);
    else missing.push(code);
  }
  return { selected, missing };
}

/** 生成按代码定位后的提示文案：定位数量、非法/重复/未找到计数，超过确认阈值时说明分批请求。 */
export function formatCodeResolutionNotice(
  parsed: ParsedStockCodes,
  resolution: StockCodeResolution,
): string {
  const parts = [`已按官方股票池定位 ${resolution.selected.length} 只`];
  if (parsed.invalid.length > 0) parts.push(`忽略非法代码 ${parsed.invalid.length} 个：${parsed.invalid.slice(0, 5).join('、')}`);
  if (parsed.duplicates > 0) parts.push(`去除重复代码 ${parsed.duplicates} 个`);
  if (parsed.truncated > 0) parts.push(`超出显式上限，丢弃 ${parsed.truncated} 个`);
  if (resolution.missing.length > 0) parts.push(`官方股票池未找到：${resolution.missing.join('、')}`);
  if (parsed.codes.length === 0) parts.push('未输入有效的 6 位股票代码');
  if (requiresBulkConfirmation(resolution.selected.length)) {
    parts.push(
      `超过 ${BULK_CONFIRMATION_THRESHOLD} 只，开始前需二次确认；将分批请求 ${resolution.selected.length} 只（每批 ${STOCK_SCREENING_BATCH_SIZE} 只，批内并发上限 ${STOCK_SCREENING_CONCURRENCY_LIMIT}）`,
    );
  }
  return parts.join('；');
}

export interface ScreenStocksInput {
  listings: readonly OfficialStockListing[];
  loader: StockHistoryLoader;
  asOfDate?: string;
  signal?: AbortSignal;
  onProgress?: (progress: { completed: number; total: number }) => void;
  /** 可选并发上限；只能调小，最大为 STOCK_SCREENING_CONCURRENCY_LIMIT（默认值）。 */
  concurrency?: number;
}

/** 股票筛选默认/最大并发：不超过 Provider 共享限流（4 in-flight / 150ms 起点间隔）。 */
export const STOCK_SCREENING_CONCURRENCY_LIMIT = 4;
/**
 * 分批调度批次大小：每批 10 只，批内并发上限 4。
 * 值取 10（10–50 区间偏小值）：既能让 4 个 worker 吃饱（10 = 2.5 轮），
 * 又能让取消在每批边界及时生效，避免一次创建大量任务/Promise。
 */
export const STOCK_SCREENING_BATCH_SIZE = 10;

/** 解析并发上限：缺省或非法值取上限，传入值只允许调小，不能放大超过上限。 */
export function resolveStockScreeningConcurrency(requested?: number): number {
  if (requested === undefined || !Number.isFinite(requested)) return STOCK_SCREENING_CONCURRENCY_LIMIT;
  return Math.min(STOCK_SCREENING_CONCURRENCY_LIMIT, Math.max(1, Math.floor(requested)));
}

/**
 * 有界并发加载复权历史并评估（并发上限 ≤4，每次 loader 调用仍经其内部共享限流器）。
 * 结果行严格按输入 listings 顺序返回；loader 抛错按 history 失败处理
 * （HISTORY_UNAVAILABLE → UNKNOWN），不伪造 MATCH/NO_MATCH，不中断其他行。
 * 取消后不再启动新任务，在途任务收到同一 signal 并全部 settle 后抛出
 * STOCK_SCREENING_ABORTED；被取消任务的结果/错误不写成普通 UNKNOWN。
 */
export async function screenStocks(input: ScreenStocksInput): Promise<StockScreeningResult> {
  const { listings, loader, onProgress, signal, asOfDate } = input;
  if (signal?.aborted) throw new Error('STOCK_SCREENING_ABORTED');

  const total = listings.length;
  const rows = new Array<StockScreeningRow>(total);
  const concurrency = resolveStockScreeningConcurrency(input.concurrency);
  let nextIndex = 0;
  let completed = 0;
  let aborted = false;

  const loadOne = async (listing: OfficialStockListing, index: number): Promise<void> => {
    let history: StockHistoryResult;
    try {
      history = await loader({
        code: listing.code,
        exchange: listing.exchange,
        adjustment: STOCK_SCREENING_ADJUSTMENT,
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (signal?.aborted) {
        aborted = true;
        return;
      }
      history = {
        ok: false,
        code: listing.code,
        exchange: listing.exchange,
        adjustment: STOCK_SCREENING_ADJUSTMENT,
        error: errorMessage(error),
      };
    }
    if (signal?.aborted) {
      aborted = true;
      return;
    }
    rows[index] = evaluateStockScreening({
      listing,
      history,
      ...(asOfDate !== undefined ? { asOfDate } : {}),
    });
    completed += 1;
    onProgress?.({ completed, total });
  };

  const worker = async (): Promise<void> => {
    while (!aborted && !signal?.aborted) {
      const index = nextIndex;
      if (index >= total) return;
      nextIndex += 1;
      await loadOne(listings[index], index);
    }
    if (signal?.aborted) aborted = true;
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, () => worker()));
  if (aborted || signal?.aborted) throw new Error('STOCK_SCREENING_ABORTED');
  return buildStockScreeningResult(rows, asOfDate ?? null);
}

/** 解析分批大小：缺省或非法值取 STOCK_SCREENING_BATCH_SIZE，最小值 1。 */
export function resolveStockScreeningBatchSize(requested?: number): number {
  if (requested === undefined || !Number.isFinite(requested)) return STOCK_SCREENING_BATCH_SIZE;
  return Math.max(1, Math.floor(requested));
}

export interface ScreenStocksInBatchesInput extends ScreenStocksInput {
  /** 每批数量，默认 STOCK_SCREENING_BATCH_SIZE（10）。 */
  batchSize?: number;
}

/**
 * 分批调度：按 batchSize 顺序逐批调用 screenStocks（每批内并发 ≤4、批间串行，
 * 全局并发 ≤4；每次 loader 调用仍经其内部共享限流器）。不一次创建全部任务/Promise。
 * 结果行严格按原始 listings 顺序拼接；onProgress 分子为跨批已完成数，分母为全部总数。
 * 取消后不再启动下一批，由 screenStocks 等待在途任务 settle 后抛出 STOCK_SCREENING_ABORTED。
 */
export async function screenStocksInBatches(
  input: ScreenStocksInBatchesInput,
): Promise<StockScreeningResult> {
  const { listings, batchSize, asOfDate, onProgress, ...rest } = input;
  const size = resolveStockScreeningBatchSize(batchSize);
  const total = listings.length;
  if (rest.signal?.aborted) throw new Error('STOCK_SCREENING_ABORTED');
  if (total === 0) return buildStockScreeningResult([], asOfDate ?? null);

  const rows: StockScreeningRow[] = [];
  let completedBefore = 0;
  for (let start = 0; start < total; start += size) {
    if (rest.signal?.aborted) throw new Error('STOCK_SCREENING_ABORTED');
    const batchResult = await screenStocks({
      ...rest,
      listings: listings.slice(start, start + size),
      ...(asOfDate !== undefined ? { asOfDate } : {}),
      ...(onProgress
        ? {
            onProgress: ({ completed }: { completed: number; total: number }) => {
              onProgress({ completed: completedBefore + completed, total });
            },
          }
        : {}),
    });
    rows.push(...batchResult.rows);
    completedBefore += batchResult.rows.length;
  }
  return buildStockScreeningResult(rows, asOfDate ?? null);
}

function exclusionReasonLabel(reason: string): string {
  const label = EXCLUSION_REASON_LABEL[reason];
  return label ? `${label}(${reason})` : reason;
}

function unknownReasonCountEntries(counts: Readonly<Record<string, number>>): Array<[string, number]> {
  return Object.entries(counts);
}

export interface StockScreeningResultsProps {
  result: StockScreeningResult;
}

/** 纯展示：汇总 + 逐行结果（代码/名称/交易所/状态/复权/来源/策略/综合判断/UNKNOWN 原因）。 */
export function StockScreeningResults({ result }: StockScreeningResultsProps) {
  const { summary } = result;
  const unknownReasonEntries = unknownReasonCountEntries(summary.unknownReasonCounts);
  const exclusionEntries = unknownReasonCountEntries(summary.exclusionReasonCounts);
  return (
    <div className="stock-screening-output" data-testid="stock-screening-output">
      <div className="scanner-summary" data-testid="stock-screening-summary">
        <span>共 <strong>{summary.total}</strong> 只</span>
        <span>匹配 <strong>{summary.verdictCounts.MATCH}</strong></span>
        <span>不匹配 <strong>{summary.verdictCounts.NO_MATCH}</strong></span>
        <span>无法判断 <strong>{summary.verdictCounts.UNKNOWN}</strong></span>
        <span>已排除 <strong>{summary.verdictCounts.EXCLUDED}</strong></span>
        <span>复权口径 <strong>{summary.adjustment}</strong></span>
        <span>as-of <strong>{summary.asOfDate ?? '最新'}</strong></span>
      </div>
      <p className="stock-screening-note">
        官方字段未核实计数：ST 状态 unknown {summary.unknownStatusCounts.stStatus}；停牌状态 unknown {summary.unknownStatusCounts.suspensionStatus}；退市整理期 unknown {summary.unknownStatusCounts.delistingPeriod}；上市状态 unknown {summary.unknownStatusCounts.listingStatus}。未知字段不猜测。
      </p>
      {exclusionEntries.length > 0 && (
        <p className="stock-screening-note" data-testid="stock-screening-exclusion-counts">
          状态排除原因：{exclusionEntries.map(([reason, count]) => `${exclusionReasonLabel(reason)} × ${count}`).join('；')}
        </p>
      )}
      {unknownReasonEntries.length > 0 && (
        <p className="stock-screening-note" data-testid="stock-screening-unknown-counts">
          无法判断原因：{unknownReasonEntries.map(([reason, count]) => `${reason} × ${count}`).join('；')}
        </p>
      )}
      <div className="table-scroll">
        <table className="scanner-table stock-screening-table" aria-label="股票筛选结果">
          <thead>
            <tr>
              <th>代码</th>
              <th>名称</th>
              <th>交易所</th>
              <th>状态</th>
              <th>复权口径</th>
              <th>数据来源</th>
              {STOCK_SCREENING_STRATEGY_DEFINITIONS.map((definition) => (
                <th key={definition.id}>{definition.name}</th>
              ))}
              <th>综合判断</th>
              <th>UNKNOWN 原因</th>
            </tr>
          </thead>
          <tbody>
            {result.rows.map((row) => {
              const verification = row.adjustmentVerification;
              const verificationLabel = verification === null
                ? '未获取'
                : verification.status === 'verified'
                  ? `已验证(${verification.adjustment})`
                  : `未验证(${verification.reason})`;
              return (
                <tr
                  key={`${row.exchange}:${row.code}`}
                  data-testid={`stock-screening-row-${row.exchange}-${row.code}`}
                  className={row.verdict === 'EXCLUDED' ? 'stock-screening-row-excluded' : undefined}
                >
                  <td>{row.code}</td>
                  <td>{row.name}</td>
                  <td>{EXCHANGE_LABEL[row.exchange] ?? row.exchange} · {BOARD_LABEL[row.board] ?? row.board}</td>
                  <td>
                    {INSTRUMENT_STATUS_LABEL[row.instrumentStatus] ?? row.instrumentStatus}
                    {row.excluded && `（已排除：${row.exclusionReasons.map(exclusionReasonLabel).join('、')}）`}
                  </td>
                  <td>{row.adjustment ?? '—'} · {verificationLabel}</td>
                  <td title={row.sourceUrl ?? undefined}>{row.provider ?? '—'}</td>
                  {STOCK_SCREENING_STRATEGY_DEFINITIONS.map((definition) => {
                    const strategyResult = row.strategyResults.find((item) => item.strategyId === definition.id);
                    const status = strategyResult?.status ?? 'UNKNOWN';
                    return (
                      <td
                        key={definition.id}
                        data-testid={`stock-screening-strategy-${row.exchange}-${row.code}-${definition.id}`}
                      >
                        {STRATEGY_STATUS_LABEL[status] ?? status}
                      </td>
                    );
                  })}
                  <td
                    className={`scanner-verdict stock-screening-verdict-${row.verdict.toLowerCase()}`}
                    data-testid={`stock-screening-verdict-${row.exchange}-${row.code}`}
                  >
                    {STOCK_VERDICT_LABEL[row.verdict]}
                  </td>
                  <td className="stock-screening-reason">
                    {row.unknownReasons.length > 0 ? row.unknownReasons.join('；') : '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="stock-screening-note">
        股票筛选结果仅用于展示与研究，不会写入基金账本（Fund）。只有官方 listing 存在、历史复权验证为 verified 且口径为 qfq 时才会给出匹配/不匹配。
      </p>
    </div>
  );
}

export interface StockScreeningPanelProps {
  /** 由主集成注入的股票复权历史 loader；未注入时股票入口明确不可用。 */
  stockHistoryLoader?: StockHistoryLoader;
  /** 可注入的官方股票池加载函数（默认 fetchOfficialStockUniverse）。 */
  loadStockUniverse?: (signal: AbortSignal) => Promise<OfficialStockUniverseSnapshot>;
}

interface ScreenProgress {
  completed: number;
  total: number;
}

export default function StockScreeningPanel({
  stockHistoryLoader,
  loadStockUniverse,
}: StockScreeningPanelProps) {
  const [universe, setUniverse] = useState<OfficialStockUniverseSnapshot | null>(null);
  const [universeLoading, setUniverseLoading] = useState(false);
  const [universeError, setUniverseError] = useState('');
  const [universeFilter, setUniverseFilter] = useState('');
  const [codeInput, setCodeInput] = useState('');
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [selectionNotice, setSelectionNotice] = useState('');
  const [screening, setScreening] = useState(false);
  const [pendingBulkConfirm, setPendingBulkConfirm] = useState(false);
  const [progress, setProgress] = useState<ScreenProgress | null>(null);
  const [runError, setRunError] = useState('');
  const [result, setResult] = useState<StockScreeningResult | null>(null);
  const universeControllerRef = useRef<AbortController | null>(null);
  const runControllerRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    universeControllerRef.current?.abort();
    runControllerRef.current?.abort();
  }, []);

  const listingByKey = useMemo(() => {
    const map = new Map<string, OfficialStockListing>();
    for (const listing of universe?.rows ?? []) map.set(listingKey(listing), listing);
    return map;
  }, [universe]);

  const universeUnknownCounts = useMemo(() => {
    const rows = universe?.rows ?? [];
    return {
      stStatus: rows.filter((row) => row.stStatus === 'unknown').length,
      delistingPeriod: rows.filter((row) => row.delistingPeriod === 'unknown').length,
      suspensionStatus: rows.filter((row) => row.suspensionStatus === 'unknown').length,
      listingStatus: rows.filter((row) => row.listingStatus === 'unknown').length,
    };
  }, [universe]);

  const filteredUniverseRows = useMemo(() => {
    const rows = universe?.rows ?? [];
    const keyword = universeFilter.trim();
    if (keyword.length === 0) return { total: rows.length, visible: rows.slice(0, MAX_UNIVERSE_LIST_ROWS) };
    const matched = rows.filter((row) => row.code.includes(keyword) || row.name.includes(keyword));
    return { total: matched.length, visible: matched.slice(0, MAX_UNIVERSE_LIST_ROWS) };
  }, [universe, universeFilter]);

  if (!stockHistoryLoader) {
    return (
      <div className="stock-screening" data-testid="stock-screening-panel">
        <section className="panel scanner-config">
          <div className="section-title-row">
            <div>
              <h2>股票筛选</h2>
              <p>使用官方股票池与已验证复权历史执行股票适用策略；股票结果仅展示，不写入基金账本。</p>
            </div>
          </div>
          <p className="scanner-config-error" role="status" data-testid="stock-screening-loader-missing">
            未配置股票历史加载器（stockHistoryLoader），股票筛选暂不可用。需由主集成注入股票复权历史 loader 后才能加载行情并执行筛选；当前不会显示任何股票结果。
          </p>
        </section>
      </div>
    );
  }

  const loader = stockHistoryLoader;

  const clearPendingBulkConfirm = () => setPendingBulkConfirm(false);

  const handleToggleSelected = (listing: OfficialStockListing) => {
    const key = listingKey(listing);
    setSelectionNotice('');
    clearPendingBulkConfirm();
    if (selectedKeys.includes(key)) {
      setSelectedKeys(selectedKeys.filter((item) => item !== key));
      return;
    }
    setSelectedKeys([...selectedKeys, key]);
  };

  const handleResolveCodes = () => {
    setSelectionNotice('');
    clearPendingBulkConfirm();
    if (!universe) {
      setSelectionNotice('请先加载官方股票池，再按代码定位；不猜测证券身份与状态字段。');
      return;
    }
    const parsed = parseStockCodeList(codeInput);
    const resolution = resolveListingsByCodes(parsed.codes, universe.rows);
    setSelectedKeys(resolution.selected.map(listingKey));
    setSelectionNotice(formatCodeResolutionNotice(parsed, resolution));
  };

  const handleLoadUniverse = async () => {
    if (universeLoading) return;
    const controller = new AbortController();
    universeControllerRef.current = controller;
    setUniverseLoading(true);
    setUniverseError('');
    try {
      const load = loadStockUniverse ?? ((signal: AbortSignal) => fetchOfficialStockUniverse(signal));
      const snapshot = await load(controller.signal);
      if (!controller.signal.aborted) {
        setUniverse(snapshot);
        setSelectedKeys([]);
        setSelectionNotice('');
        clearPendingBulkConfirm();
      }
    } catch (error) {
      if (!controller.signal.aborted) setUniverseError(`官方股票池加载失败：${errorMessage(error)}`);
    } finally {
      if (universeControllerRef.current === controller) {
        universeControllerRef.current = null;
        setUniverseLoading(false);
      }
    }
  };

  const handleCancelUniverse = () => universeControllerRef.current?.abort();

  const selectedListings = (): OfficialStockListing[] =>
    selectedKeys
      .map((key) => listingByKey.get(key))
      .filter((listing): listing is OfficialStockListing => listing !== undefined);

  const startScreening = async (listings: OfficialStockListing[]): Promise<void> => {
    const controller = new AbortController();
    runControllerRef.current = controller;
    setScreening(true);
    setResult(null);
    setProgress({ completed: 0, total: listings.length });
    try {
      const next = await screenStocksInBatches({
        listings,
        loader,
        batchSize: STOCK_SCREENING_BATCH_SIZE,
        signal: controller.signal,
        onProgress: setProgress,
      });
      if (!controller.signal.aborted) setResult(next);
    } catch (error) {
      if (!controller.signal.aborted) setRunError(`股票筛选失败：${errorMessage(error)}`);
    } finally {
      if (runControllerRef.current === controller) runControllerRef.current = null;
      setScreening(false);
    }
  };

  const handleRun = () => {
    if (screening) return;
    setRunError('');
    if (!universe) {
      setRunError('请先加载官方股票池，再从官方列表中选择或按代码定位股票。');
      return;
    }
    const listings = selectedListings();
    const decision = decideStockScreeningRun(listings.length, false);
    if (decision === 'none') {
      setRunError('请先选择或输入至少一只股票代码。');
      return;
    }
    if (decision === 'confirm') {
      setPendingBulkConfirm(true);
      return;
    }
    setPendingBulkConfirm(false);
    void startScreening(listings);
  };

  const handleConfirmBulkRun = () => {
    if (screening) return;
    setPendingBulkConfirm(false);
    setRunError('');
    const listings = selectedListings();
    if (decideStockScreeningRun(listings.length, true) !== 'start') return;
    void startScreening(listings);
  };

  const handleCancelBulkRun = () => setPendingBulkConfirm(false);

  const handleCancelRun = () => runControllerRef.current?.abort();

  const selectedCount = selectedKeys.length;

  return (
    <div className="stock-screening" data-testid="stock-screening-panel">
      <section className="panel scanner-config">
        <div className="section-title-row">
          <div>
            <h2>股票筛选</h2>
            <p>
              先加载官方股票池，再按代码输入或勾选限定批量（超过 {BULK_CONFIRMATION_THRESHOLD} 只需二次确认，按每批 {STOCK_SCREENING_BATCH_SIZE} 只分批请求、批内并发上限 {STOCK_SCREENING_CONCURRENCY_LIMIT}），逐只加载复权历史后执行股票适用策略。
              复权口径固定为 {STOCK_SCREENING_ADJUSTMENT}，未验证复权或加载失败一律 UNKNOWN，不伪造匹配结果；股票结果不写入基金账本。
            </p>
          </div>
        </div>
        <div className="scanner-actions">
          {universeLoading
            ? <button type="button" className="button ghost" onClick={handleCancelUniverse}>取消加载</button>
            : <button type="button" className="button ghost" onClick={() => void handleLoadUniverse()}>加载官方股票池</button>}
        </div>
        {universeError && <p className="scanner-config-error" role="alert" data-testid="stock-universe-error">{universeError}</p>}
        {universe && (
          <p className="scanner-notice" role="status" data-testid="stock-universe-summary">
            官方股票池：共 {universe.rows.length} 只（上交所 {universe.sse.rows.length} / 深交所 {universe.szse.rows.length}），抓取时间 {universe.fetchedAt}。
            官方字段未核实计数：ST 状态 unknown {universeUnknownCounts.stStatus}；停牌状态 unknown {universeUnknownCounts.suspensionStatus}；退市整理期 unknown {universeUnknownCounts.delistingPeriod}；上市状态 unknown {universeUnknownCounts.listingStatus}。
          </p>
        )}
        <div className="stock-screening-source-grid">
          <label className="stock-screening-field">
            <span>按代码定位（逗号 / 空白 / 换行分隔，支持批量输入）</span>
            <textarea
              aria-label="股票代码列表"
              rows={3}
              value={codeInput}
              placeholder="例如：600519 000001"
              onChange={(event) => setCodeInput(event.target.value)}
            />
          </label>
          <div className="scanner-actions stock-screening-source-actions">
            <button type="button" className="button ghost" onClick={handleResolveCodes}>按代码在官方池定位</button>
            <button
              type="button"
              className="text-button"
              onClick={() => { setSelectedKeys([]); setSelectionNotice(''); clearPendingBulkConfirm(); }}
              disabled={selectedCount === 0}
            >
              清空已选
            </button>
          </div>
        </div>
        {selectionNotice && <p className="scanner-notice" role="status" data-testid="stock-selection-notice">{selectionNotice}</p>}
        {requiresBulkConfirmation(selectedCount) && (
          <p className="scanner-notice" role="status" data-testid="stock-screening-bulk-hint">
            已选 {selectedCount} 只（超过 {BULK_CONFIRMATION_THRESHOLD} 只确认阈值）；点击“开始股票筛选”后需二次确认，将分批请求 {selectedCount} 只（每批 {STOCK_SCREENING_BATCH_SIZE} 只，批内并发上限 {STOCK_SCREENING_CONCURRENCY_LIMIT}）。
          </p>
        )}
        {universe && (
          <div className="stock-screening-universe-picker">
            <label className="stock-screening-field">
              <span>在官方股票池中筛选并勾选（已选 {selectedCount} 只）</span>
              <input
                type="search"
                aria-label="按代码或名称筛选官方股票池"
                value={universeFilter}
                placeholder="输入代码或名称关键字"
                onChange={(event) => setUniverseFilter(event.target.value)}
              />
            </label>
            <p className="stock-screening-note">
              匹配 {filteredUniverseRows.total} 只，仅显示前 {Math.min(filteredUniverseRows.total, MAX_UNIVERSE_LIST_ROWS)} 条；请用关键字缩小范围。
            </p>
            <ul className="stock-screening-universe-list">
              {filteredUniverseRows.visible.map((listing) => {
                const key = listingKey(listing);
                const checked = selectedKeys.includes(key);
                return (
                  <li key={key}>
                    <label>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => handleToggleSelected(listing)}
                      />
                      <span>{listing.code} · {listing.name} · {EXCHANGE_LABEL[listing.exchange]} · {INSTRUMENT_STATUS_LABEL[deriveStockInstrumentStatus(listing)]}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>

      <section className="panel scanner-results">
        <div className="section-title-row">
          <div>
            <h2>股票筛选结果</h2>
            <p>逐只有界加载复权历史并评估；UNKNOWN 保留具体原因，不转为不匹配。</p>
          </div>
          <div className="scanner-actions">
            {screening
              ? <button type="button" className="button ghost" onClick={handleCancelRun}>取消筛选</button>
              : (
                <button
                  type="button"
                  className="button primary"
                  data-testid="stock-screening-run"
                  onClick={handleRun}
                  disabled={selectedCount === 0 || !universe}
                >
                  开始股票筛选
                </button>
              )}
          </div>
        </div>
        {progress && (
          <p className="scanner-notice" role="status" data-testid="stock-screening-progress">
            {screening ? '筛选进度' : '筛选完成'}：{progress.completed}/{progress.total}
          </p>
        )}
        {runError && <p className="scanner-config-error" role="alert" data-testid="stock-screening-error">{runError}</p>}
        {pendingBulkConfirm && !screening && (
          <div className="stock-screening-bulk-confirm" data-testid="stock-screening-confirm-dialog">
            <p className="scanner-notice" role="status" data-testid="stock-screening-bulk-notice">
              已选择 {selectedCount} 只股票，超过 {BULK_CONFIRMATION_THRESHOLD} 只确认阈值；将分批请求 {selectedCount} 只（每批 {STOCK_SCREENING_BATCH_SIZE} 只，批内并发上限 {STOCK_SCREENING_CONCURRENCY_LIMIT}），每次 loader 调用仍经共享 Provider 限流器。确认后才会开始筛选。
            </p>
            <div className="scanner-actions">
              <button
                type="button"
                className="button primary"
                data-testid="stock-screening-confirm"
                onClick={handleConfirmBulkRun}
              >
                确认筛选 {selectedCount} 只
              </button>
              <button
                type="button"
                className="button ghost"
                data-testid="stock-screening-confirm-cancel"
                onClick={handleCancelBulkRun}
              >
                取消
              </button>
            </div>
          </div>
        )}
        {result ? (
          <StockScreeningResults result={result} />
        ) : (
          <p className="scanner-empty">
            {universe && selectedCount > 0
              ? `已选择 ${selectedCount} 只股票，点击“开始股票筛选”加载复权历史并评估。`
              : '尚未筛选。加载官方股票池并选择股票代码后开始筛选。'}
          </p>
        )}
      </section>
    </div>
  );
}
