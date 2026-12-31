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
  type FundProductBatchOptions,
  type FundProductFetchResult,
} from './fund-product-source';
import { dailyReturns, type LevelPoint } from './product-compare';
import { compareProductProfile, type ProductCompareResult } from './product-compare-runtime';
import type { IndexGroup } from './group-by-index';

export const MISSING = 'MISSING';
export const MIN_COMPARE_SELECTION = 2;
export const PRODUCT_COMPARE_DISCLAIMER = '仅并排展示已核验产品资料与指标，不排名、不推荐、不使用 MACD 打分。';

export type FetchFundProductProfiles = (
  codes: readonly string[],
  options?: FundProductBatchOptions,
) => Promise<Map<string, FundProductFetchResult>>;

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
}

/** 把抓取结果转成展示行；保持输入（选择）顺序，不排序、不排名；单只失败/抛错隔离。 */
export function buildProductCompareView(results: ReadonlyMap<string, FundProductFetchResult>): ProductCompareView {
  const rows: ProductCompareViewRow[] = [];
  const failures: ProductCompareFailure[] = [];
  for (const entry of results.values()) {
    if (!entry.ok) {
      failures.push({ code: entry.code, error: entry.error });
      continue;
    }
    try {
      const result = compareProductProfile({ profile: entry.profile });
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
  return { rows, failures };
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

function MetricValue({ value, reason, testId }: { value: string; reason?: string; testId: string }) {
  if (value !== MISSING) return <span data-testid={testId}>{value}</span>;
  return (
    <span className="product-compare-missing" data-testid={testId} title={reason}>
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
                  <td><MetricValue value={result.fees.display.management} reason={missingReason(result, 'fees.managementPercentPerYear')} testId={`${code}-management`} /></td>
                  <td><MetricValue value={result.fees.display.custodian} reason={missingReason(result, 'fees.custodianPercentPerYear')} testId={`${code}-custodian`} /></td>
                  <td><MetricValue value={result.fees.display.salesService} reason={missingReason(result, 'fees.salesServicePercentPerYear')} testId={`${code}-sales-service`} /></td>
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
}

export function ProductComparePanel({ group, fetchProfiles = fetchFundProductProfiles }: ProductComparePanelProps) {
  const verified = isVerifiedComparableGroup(group);
  const rowsByCode = useMemo(() => new Map(group.rows.map((row) => [row.code, row])), [group.rows]);
  const allowedCodes = useMemo(() => [...rowsByCode.keys()], [rowsByCode]);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [phase, setPhase] = useState<'idle' | 'loading' | 'done'>('idle');
  const [results, setResults] = useState<ReadonlyMap<string, FundProductFetchResult>>(() => new Map());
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
  const view = useMemo(() => buildProductCompareView(results), [results]);

  const handleToggle = useCallback((code: string) => {
    abortRef.current?.abort();
    abortRef.current = null;
    setSelected((current) => toggleSelectedCode(current, code));
    setResults(new Map());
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
    try {
      const outcome = await fetchSelectedProductProfiles(selected, allowedCodes, {
        fetchProfiles,
        signal: controller.signal,
      });
      if (controller.signal.aborted || !mountedRef.current) return;
      setResults(outcome.results);
      setPhase('done');
    } catch (error) {
      if (controller.signal.aborted || !mountedRef.current) return;
      setRequestError(error instanceof Error ? error.message : String(error));
      setPhase('done');
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [allowedCodes, fetchProfiles, phase, selected]);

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
