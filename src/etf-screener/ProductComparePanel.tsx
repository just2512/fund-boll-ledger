/** P9 同指数 ETF 产品比较面板。
 *
 * 只挂在 groupByIndex 返回的「已验证同指数组」内（见 ScannerResultsPanel 分组视图）：
 * - 默认不选中任何 ETF；只有用户勾选 ≥ 2 只并点击「获取所选产品资料」后，才按所选代码调用
 *   fund-product-source 的 fetchFundProductProfiles（无 mount/渲染/定时/全市场请求）。
 * - 每只成功资料经 product-compare-runtime 的 compareProductProfile 计算并排展示；
 *   单只失败隔离显示错误；不排名、不推荐、不使用 MACD 打分。
 * - 缺失/未核验字段显式显示 MISSING 与原因，绝不填 0 或伪造。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchFundProductProfiles,
  type FundFeeKey,
  type FundFeeStatus,
  type FundProductBatchOptions,
  type FundProductFetchResult,
} from './fund-product-source';
import { dailyReturns, type IndexReturnType, type LevelPoint } from './product-compare';
import {
  fetchIndexLevels as defaultFetchIndexLevels,
  type IndexLevelFetchOptions,
  type IndexLevelMetadata,
  type IndexLevelRequest,
  type IndexLevelResult,
} from './index-level-source';
import {
  compareProductProfile,
  prepareProductCompareIndex,
  resolveIndexProvenance,
  type ProductCompareIndexProvenance,
  type ProductCompareResult,
} from './product-compare-runtime';
import type { IndexGroup } from './group-by-index';

export const MISSING = 'MISSING';
export const MIN_COMPARE_SELECTION = 2;
/** 产品复权净值总收益（totalReturnSeries）与指数比较只能用同口径总收益指数序列；不用组基准价格口径。 */
export const COMPARE_INDEX_RETURN_TYPE: IndexReturnType = 'total_return';
export const PRODUCT_COMPARE_DISCLAIMER = '仅并排展示已核验产品资料与指标，不排名、不推荐、不使用 MACD 打分。';

export type FetchFundProductProfiles = (
  codes: readonly string[],
  options?: FundProductBatchOptions,
) => Promise<Map<string, FundProductFetchResult>>;

export type FetchIndexLevels = (
  request: IndexLevelRequest,
  options?: IndexLevelFetchOptions,
) => Promise<IndexLevelResult>;

export interface CompareSelectionGate {
  /** 选中且属于当前已验证组的代码（去重，保持选择顺序）。 */
  readonly codes: readonly string[];
  readonly canFetch: boolean;
  readonly message?: string;
}

/** 仅当该组所有行都由 groupByIndex 以 verified 基准归入时才开放比较；绝不按名称/代码前缀猜测。 */
export function isVerifiedComparableGroup(group: IndexGroup): boolean {
  return group.rows.length > 0 && group.rows.every((row) => row.benchmark?.verification === 'verified');
}

/** 切换勾选状态，返回新 Set（不可变）。 */
export function toggleSelectedCode(current: ReadonlySet<string>, code: string): Set<string> {
  const next = new Set(current);
  if (next.has(code)) next.delete(code);
  else next.add(code);
  return next;
}

/** 选择门槛：只用当前已验证组内代码；至少 2 只才允许请求/比较。 */
export function evaluateCompareSelection(
  selection: Iterable<string>,
  allowedCodes: readonly string[],
): CompareSelectionGate {
  const allowed = new Set(allowedCodes);
  const codes = [...new Set(selection)].filter((code) => allowed.has(code));
  if (codes.length >= MIN_COMPARE_SELECTION) return { codes, canFetch: true };
  if (codes.length === 1) {
    return {
      codes,
      canFetch: false,
      message: '至少选择两只 ETF 才执行比较（当前已选 1 只）；不会自动请求资料。',
    };
  }
  return {
    codes,
    canFetch: false,
    message: '请先勾选至少两只 ETF；默认不选中，未点击「获取所选产品资料」前不会发起任何请求。',
  };
}

function formatPercent(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

/** 复权净值总收益水平序列摘要（仅来自 totalReturnSeries）；缺失/样本不足 → MISSING。 */
export function describeTotalReturnSeries(series?: readonly LevelPoint[]): string {
  if (!series || series.length < 2) return MISSING;
  const returns = dailyReturns(series);
  if (!returns || returns.length === 0) return MISSING;
  let totalReturn = 1;
  for (const point of returns) totalReturn *= 1 + point.r;
  totalReturn -= 1;
  const dates = series.map((point) => point.date).sort();
  return `${dates[0]} ~ ${dates[dates.length - 1]}，${series.length} 期，累计总收益 ${formatPercent(totalReturn)}`;
}

export function missingReason(result: ProductCompareResult, field: string): string | undefined {
  return result.missing.find((entry) => entry.field === field)?.reason
    ?? result.unverified.find((entry) => entry.field === field)?.reason;
}

/** 费率项证据状态（disclosed/absent/parse_error/fetch_error）；无证据返回 undefined。 */
export function feeStatusOf(result: ProductCompareResult, field: FundFeeKey): FundFeeStatus | undefined {
  return result.feeEvidence.find((entry) => entry.field === field)?.status;
}

/** 费率来源/抓取时间/单位摘要；无证据返回 undefined。 */
export function formatFeeEvidenceSource(result: ProductCompareResult): string | undefined {
  const evidence = result.feeEvidence[0];
  if (!evidence) return undefined;
  return `费率来源：${evidence.sourceUrl} ｜ 抓取时间：${evidence.fetchedAt} ｜ 单位：${evidence.unit}`;
}

export function formatAnnualizedReturn(result: ProductCompareResult): string {
  if (result.annualizedReturn === undefined) return MISSING;
  return `${formatPercent(result.annualizedReturn)}（${result.annualizationTradingDays} 交易日年化）`;
}

export function formatTrackingDeviation(result: ProductCompareResult): string {
  const td = result.trackingDeviation;
  if (!td) return MISSING;
  return `${formatPercent(td.signed)}（${td.startDate} ~ ${td.endDate}，n=${td.n}）`;
}

export function formatTrackingError(result: ProductCompareResult): string {
  if (result.trackingError === undefined) return MISSING;
  return `${formatPercent(result.trackingError)}（${result.annualizationTradingDays} 交易日年化）`;
}

export interface ProductCompareIndexContext {
  /** 同口径指数水平序列；缺失时 TD/TE 显式 MISSING。 */
  readonly levels?: readonly LevelPoint[];
  readonly indexCode?: string;
  /** 指数序列返回的收益口径；与 requiredReturnType 不一致时 TD/TE 不计算。 */
  readonly indexReturnType?: IndexReturnType;
  readonly requiredReturnType?: IndexReturnType;
  readonly unavailableReason?: string;
  /** 指数序列来源证据（index-level-source metadata：实际 HTTP/SHA-256 等）；缺失时不展示来源。 */
  readonly metadata?: IndexLevelMetadata;
}

export interface ProductCompareViewRow {
  readonly code: string;
  readonly name: string;
  readonly result: ProductCompareResult;
  readonly totalReturnSummary: string;
}

export interface ProductCompareFailure {
  readonly code: string;
  readonly error: string;
}

export interface ProductCompareView {
  readonly rows: readonly ProductCompareViewRow[];
  readonly failures: readonly ProductCompareFailure[];
  /** 同口径指数序列来源证据（seriesCode/机构代码/口径/数据源/URL/HTTP/SHA-256/抓取时间）。 */
  readonly indexProvenance?: ProductCompareIndexProvenance;
  /** 指数序列来源缺失或不完整时的明确 MISSING 原因。 */
  readonly indexProvenanceMissingReason?: string;
}

/** 指数来源证据展示文本：全部字段来自实际响应 metadata，缺失时不调用（不伪造 HTTP/SHA）。 */
export function formatIndexProvenance(provenance: ProductCompareIndexProvenance): string {
  return `指数序列来源：${provenance.indexProvider}/${provenance.indexCode} → ${provenance.seriesCode} ｜ 收益口径：${provenance.returnType} ｜ 数据源：${provenance.sourceId} ｜ URL：${provenance.url} ｜ HTTP ${provenance.httpStatus} ｜ 原始响应字节：${provenance.responseBytes} ｜ SHA-256：${provenance.responseSha256} ｜ 抓取时间：${provenance.fetchedAt}`;
}

/** 把抓取结果转成展示行；保持输入（选择）顺序，不排序、不排名；单只失败/抛错隔离。
 *  传入同口径指数水平时 TD/TE 由 compareProductProfile 按既有公式计算，缺失时显式 MISSING。 */
export function buildProductCompareView(
  results: ReadonlyMap<string, FundProductFetchResult>,
  index?: ProductCompareIndexContext,
): ProductCompareView {
  const rows: ProductCompareViewRow[] = [];
  const failures: ProductCompareFailure[] = [];
  const levels = index?.levels && index.levels.length > 0 ? index.levels : undefined;
  // 同一次视图内所有产品共享同一指数序列的窗口过滤/日期→值 Map/日收益，只计算一次（不跨序列复用）。
  const preparedIndex = prepareProductCompareIndex(levels);
  for (const entry of results.values()) {
    if (!entry.ok) {
      failures.push({ code: entry.code, error: entry.error });
      continue;
    }
    try {
      const result = compareProductProfile({
        profile: entry.profile,
        indexLevels: levels,
        indexCode: index?.indexCode,
        indexReturnType: index?.indexReturnType,
        requiredIndexReturnType: index?.requiredReturnType,
        indexLevelsUnavailableReason: levels ? undefined : index?.unavailableReason,
        indexMetadata: levels ? index?.metadata : undefined,
      }, preparedIndex);
      rows.push({
        code: entry.code,
        name: entry.profile.name,
        result,
        totalReturnSummary: describeTotalReturnSeries(entry.profile.totalReturnSeries),
      });
    } catch (error) {
      failures.push({ code: entry.code, error: error instanceof Error ? error.message : String(error) });
    }
  }
  const indexProvenance = resolveIndexProvenance({
    metadata: index?.metadata,
    indexCode: index?.indexCode,
    indexReturnType: index?.indexReturnType,
    requiredIndexReturnType: index?.requiredReturnType,
    hasLevels: Boolean(levels),
  });
  let indexProvenanceMissingReason: string | undefined;
  if (index && !indexProvenance) {
    const unavailable = index.unavailableReason?.trim();
    if (!levels) {
      indexProvenanceMissingReason = unavailable
        ? `指数序列来源缺失：${unavailable}`
        : '缺少同口径指数水平序列（未取得指数来源证据）';
    } else {
      indexProvenanceMissingReason = '指数序列来源元数据缺失或不完整（需实际 HTTP 2xx 状态、原始响应 SHA-256 且口径一致），不展示来源证据';
    }
  }
  return { rows, failures, indexProvenance, indexProvenanceMissingReason };
}

export interface FetchSelectedOptions {
  readonly fetchProfiles: FetchFundProductProfiles;
  readonly signal?: AbortSignal;
}

export interface FetchSelectedOutcome {
  readonly requested: readonly string[];
  readonly results: Map<string, FundProductFetchResult>;
}

/**
 * 用户点击「获取所选产品资料」后的唯一请求入口：未达门槛不发请求；单只失败隔离；
 * 整体抛错也降级为每只失败条目，不吞掉错误信息。
 */
export async function fetchSelectedProductProfiles(
  selection: Iterable<string>,
  allowedCodes: readonly string[],
  options: FetchSelectedOptions,
): Promise<FetchSelectedOutcome> {
  const gate = evaluateCompareSelection(selection, allowedCodes);
  if (!gate.canFetch) return { requested: [], results: new Map() };
  try {
    const fetched = await options.fetchProfiles(gate.codes, { signal: options.signal });
    const results = new Map<string, FundProductFetchResult>();
    for (const code of gate.codes) {
      const entry = fetched.get(code);
      results.set(code, entry ?? { code, ok: false, error: '资料源未返回该代码的结果' });
    }
    return { requested: gate.codes, results };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const results = new Map<string, FundProductFetchResult>();
    for (const code of gate.codes) {
      results.set(code, { code, ok: false, error: `资料请求失败：${message}` });
    }
    return { requested: gate.codes, results };
  }
}

/**
 * 用户点击后获取该已核验组的同口径指数水平：未核验组不请求；透传 AbortSignal。
 * 产品序列 totalReturnSeries 是复权净值总收益，因此始终请求 total_return 指数序列
 * （如 CSI/000016 → H00016、CNI/399006 → 399606），不使用 group.returnType 的价格口径；
 * 返回代码/机构/口径与请求不一致时视为不可用（不混用价格/总收益口径）。
 */
export async function fetchSelectedIndexLevels(
  group: IndexGroup,
  options: { readonly fetchIndexLevels: FetchIndexLevels; readonly signal?: AbortSignal },
): Promise<IndexLevelResult> {
  if (!isVerifiedComparableGroup(group)) {
    return { ok: false, code: group.indexCode, error: '该指数组未通过核验，不请求指数水平' };
  }
  const requiredReturnType = COMPARE_INDEX_RETURN_TYPE;
  const request: IndexLevelRequest = {
    indexProvider: group.indexProvider,
    indexCode: group.indexCode,
    returnType: requiredReturnType,
  };
  try {
    const result = await options.fetchIndexLevels(request, { signal: options.signal });
    if (!result || !result.ok) {
      return result ?? { ok: false, code: group.indexCode, error: '指数水平源未返回结果' };
    }
    const meta = result.metadata;
    if (
      meta.indexProvider !== group.indexProvider
      || meta.indexCode !== group.indexCode
      || meta.returnType !== requiredReturnType
    ) {
      return {
        ok: false,
        code: group.indexCode,
        error: `指数水平口径不一致：需要 ${group.indexProvider}/${group.indexCode}/${requiredReturnType}，收到 ${meta.indexProvider}/${meta.indexCode}/${meta.returnType}（不混用价格/总收益口径）`,
      };
    }
    return result;
  } catch (error) {
    return {
      ok: false,
      code: group.indexCode,
      error: `指数水平请求失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function MetricValue({ value, reason, testId, feeStatus }: {
  value: string;
  reason?: string;
  testId: string;
  feeStatus?: FundFeeStatus;
}) {
  if (value !== MISSING) {
    return <span data-testid={testId} data-fee-status={feeStatus}>{value}</span>;
  }
  return (
    <span className="product-compare-missing" data-testid={testId} data-fee-status={feeStatus} title={reason}>
      {MISSING}{reason && <small>（{reason}）</small>}
    </span>
  );
}

export function ProductCompareResults({ view }: { view: ProductCompareView }) {
  if (view.rows.length === 0 && view.failures.length === 0) return null;
  return (
    <div className="product-compare-results" data-testid="product-compare-results">
      {view.rows.length > 0 && (
        <div className="table-scroll">
          <table className="scanner-table" data-testid="product-compare-table">
            <thead>
              <tr>
                <th>代码</th><th>名称</th><th>管理费</th><th>托管费</th><th>销售服务费</th><th>基金规模</th>
                <th>复权净值总收益水平</th><th>年化收益</th><th>跟踪偏离 TD</th><th>跟踪误差 TE</th>
                <th>IOPV</th><th>折溢价</th><th>流动性</th>
              </tr>
            </thead>
            <tbody>
              {view.rows.map(({ code, name, result, totalReturnSummary }) => (
                <tr key={code} data-testid={`product-compare-row-${code}`}>
                  <td><strong>{code}</strong></td>
                  <td>{name}</td>
                  <td><MetricValue value={result.fees.display.management} reason={missingReason(result, 'fees.managementPercentPerYear')} testId={`${code}-management`} feeStatus={feeStatusOf(result, 'managementPercentPerYear')} /></td>
                  <td><MetricValue value={result.fees.display.custodian} reason={missingReason(result, 'fees.custodianPercentPerYear')} testId={`${code}-custodian`} feeStatus={feeStatusOf(result, 'custodianPercentPerYear')} /></td>
                  <td><MetricValue value={result.fees.display.salesService} reason={missingReason(result, 'fees.salesServicePercentPerYear')} testId={`${code}-sales-service`} feeStatus={feeStatusOf(result, 'salesServicePercentPerYear')} /></td>
                  <td><MetricValue value={result.scale?.display ?? MISSING} reason={missingReason(result, 'scale')} testId={`${code}-scale`} /></td>
                  <td><MetricValue value={totalReturnSummary} reason={missingReason(result, 'totalReturnSeries')} testId={`${code}-total-return`} /></td>
                  <td><MetricValue value={formatAnnualizedReturn(result)} reason={missingReason(result, 'annualizedReturn')} testId={`${code}-annualized`} /></td>
                  <td><MetricValue value={formatTrackingDeviation(result)} reason={missingReason(result, 'trackingDeviation')} testId={`${code}-td`} /></td>
                  <td><MetricValue value={formatTrackingError(result)} reason={missingReason(result, 'trackingError')} testId={`${code}-te`} /></td>
                  <td><MetricValue value={MISSING} reason={missingReason(result, 'iopv')} testId={`${code}-iopv`} /></td>
                  <td><MetricValue value={MISSING} reason={missingReason(result, 'premiumDiscountPercent')} testId={`${code}-premium-discount`} /></td>
                  <td><MetricValue value={MISSING} reason={missingReason(result, 'liquidity')} testId={`${code}-liquidity`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(view.indexProvenance || view.indexProvenanceMissingReason) && (
        <div className="product-compare-index-source" data-testid="product-compare-index-source">
          {view.indexProvenance ? (
            <p data-testid="index-source-provenance">{formatIndexProvenance(view.indexProvenance)}</p>
          ) : (
            <p className="product-compare-missing" data-testid="index-source-missing">
              {MISSING}（{view.indexProvenanceMissingReason}）
            </p>
          )}
        </div>
      )}
      {view.rows.some((row) => row.result.feeEvidence.length > 0) && (
        <div className="product-compare-fee-source" data-testid="product-compare-fee-source">
          {view.rows.map(({ code, result }) => {
            const source = formatFeeEvidenceSource(result);
            if (!source) return null;
            return (
              <p key={code} data-testid={`fee-source-${code}`}>
                {code} {source}
              </p>
            );
          })}
        </div>
      )}
      {view.failures.length > 0 && (
        <ul className="product-compare-failures" data-testid="product-compare-failures">
          {view.failures.map((failure) => (
            <li key={failure.code} data-testid={`product-compare-failure-${failure.code}`}>
              {failure.code}：{failure.error}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export interface ProductComparePanelProps {
  group: IndexGroup;
  /** 测试注入；默认调用 fund-product-source 的 fetchFundProductProfiles。 */
  fetchProfiles?: FetchFundProductProfiles;
  /** 测试注入；默认调用 index-level-source 的 fetchIndexLevels。 */
  fetchIndexLevels?: FetchIndexLevels;
}

export function ProductComparePanel({
  group,
  fetchProfiles = fetchFundProductProfiles,
  fetchIndexLevels = defaultFetchIndexLevels,
}: ProductComparePanelProps) {
  const verified = isVerifiedComparableGroup(group);
  const rowsByCode = useMemo(() => new Map(group.rows.map((row) => [row.code, row])), [group.rows]);
  const allowedCodes = useMemo(() => [...rowsByCode.keys()], [rowsByCode]);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [phase, setPhase] = useState<'idle' | 'loading' | 'done'>('idle');
  const [results, setResults] = useState<ReadonlyMap<string, FundProductFetchResult>>(() => new Map());
  const [indexContext, setIndexContext] = useState<ProductCompareIndexContext | undefined>(undefined);
  const [requestError, setRequestError] = useState<string | undefined>(undefined);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const gate = useMemo(() => evaluateCompareSelection(selected, allowedCodes), [selected, allowedCodes]);
  const view = useMemo(() => buildProductCompareView(results, indexContext), [results, indexContext]);

  const handleToggle = useCallback((code: string) => {
    abortRef.current?.abort();
    abortRef.current = null;
    setSelected((current) => toggleSelectedCode(current, code));
    setResults(new Map());
    setIndexContext(undefined);
    setPhase('idle');
    setRequestError(undefined);
  }, []);

  const handleFetch = useCallback(async () => {
    const currentGate = evaluateCompareSelection(selected, allowedCodes);
    if (!currentGate.canFetch || phase === 'loading') return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setPhase('loading');
    setRequestError(undefined);
    setResults(new Map());
    setIndexContext(undefined);
    try {
      // 同一次点击并行获取所选产品资料与该组同口径指数水平；指数失败只让 TD/TE MISSING。
      const [outcome, indexResult] = await Promise.all([
        fetchSelectedProductProfiles(selected, allowedCodes, {
          fetchProfiles,
          signal: controller.signal,
        }),
        fetchSelectedIndexLevels(group, {
          fetchIndexLevels,
          signal: controller.signal,
        }),
      ]);
      if (controller.signal.aborted || !mountedRef.current) return;
      setResults(outcome.results);
      setIndexContext(indexResult.ok
        ? {
            levels: indexResult.series,
            indexCode: group.indexCode,
            indexReturnType: indexResult.metadata.returnType,
            requiredReturnType: COMPARE_INDEX_RETURN_TYPE,
            metadata: indexResult.metadata,
          }
        : {
            indexCode: group.indexCode,
            requiredReturnType: COMPARE_INDEX_RETURN_TYPE,
            unavailableReason: indexResult.error,
          });
      setPhase('done');
    } catch (error) {
      if (controller.signal.aborted || !mountedRef.current) return;
      setRequestError(error instanceof Error ? error.message : String(error));
      setPhase('done');
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [allowedCodes, fetchIndexLevels, fetchProfiles, group, phase, selected]);

  if (!verified) {
    return (
      <section className="product-compare" data-testid="product-compare-unverified">
        <p className="product-compare-note">该指数组未通过核验，不提供产品比较；不会按名称或代码前缀猜测同组。</p>
      </section>
    );
  }

  return (
    <section className="product-compare" data-testid="product-compare" aria-label="同指数 ETF 产品比较">
      <h4>同指数 ETF 产品比较</h4>
      <p className="product-compare-note">{PRODUCT_COMPARE_DISCLAIMER} 默认不选中；点击「获取所选产品资料」后才按所选代码发起请求。</p>
      <div className="product-compare-select" data-testid="product-compare-select">
        {allowedCodes.map((code) => (
          <label key={code}>
            <input
              type="checkbox"
              checked={selected.has(code)}
              disabled={phase === 'loading'}
              onChange={() => handleToggle(code)}
              data-testid={`product-compare-select-${code}`}
            />
            {code} {rowsByCode.get(code)?.name ?? ''}
          </label>
        ))}
      </div>
      <div className="product-compare-actions">
        <button
          type="button"
          className="text-button"
          disabled={!gate.canFetch || phase === 'loading'}
          onClick={() => { void handleFetch(); }}
          data-testid="product-compare-fetch"
        >
          {phase === 'loading' ? '获取中…' : '获取所选产品资料'}
        </button>
        {gate.message && <span className="product-compare-note" data-testid="product-compare-gate">{gate.message}</span>}
      </div>
      {phase === 'loading' && <p className="product-compare-note" role="status" data-testid="product-compare-loading">正在获取所选产品资料（仅所选代码）…</p>}
      {requestError && <p className="product-compare-error" role="alert" data-testid="product-compare-error">{requestError}</p>}
      {phase === 'done' && <ProductCompareResults view={view} />}
    </section>
  );
}

export default ProductComparePanel;
