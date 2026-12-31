import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
  type UIEvent,
} from 'react';
import { ETF_SELECTABLE_STRATEGY_DEFINITIONS } from './etf-production-strategies';
import { ScanResultDetails } from './ScanResultDetails';
import type { OverallVerdict, PeriodVerdict } from './filter';
import { groupByIndex, type IndexGroup } from './group-by-index';
import { ProductComparePanel } from './ProductComparePanel';
import { dedupKey } from './import-plan';
import type { EtfScanRow, EtfScanSnapshot, PeriodKey } from './types';

export const PERIOD_LABEL: Record<PeriodKey, string> = { monthly: '月线', weekly: '周线', daily: '日线' };
const INSTRUMENT_STATUS_LABEL: Record<EtfScanRow['instrumentStatus'], string> = {
  active: '在市',
  suspended: '停牌',
  delisted: '已退市',
  stale: '状态过期',
  unknown: '未知（待核验）',
};

export interface EvaluatedScanRow {
  row: EtfScanRow;
  ev: { overall: OverallVerdict; periods: Record<PeriodKey, PeriodVerdict> };
}

export interface ScannerSummary {
  total: number;
  match: number;
  no_match: number;
  unjudgeable: number;
  invalid_config: boolean;
}

export interface ScannerResultsPanelProps {
  snapshot: EtfScanSnapshot;
  summary: ScannerSummary;
  evaluated: readonly EvaluatedScanRow[];
  existingKeys: ReadonlySet<string>;
  snapshotStale: boolean;
  /** 盘中预览临时快照：禁止写入基金，文案与过期确认结果区分。 */
  previewMode?: boolean;
  requiredBars: Record<PeriodKey, number>;
  onAddFunds: (rows: EtfScanRow[]) => void;
  onNotice: (message: string) => void;
}

const statusLabel = (o: OverallVerdict) => ({ match: '匹配', no_match: '不匹配', unjudgeable: '无法判断', invalid_config: '配置无效' }[o]);
const num = (v: number | undefined, d = 4) => (v === undefined ? '—' : v.toFixed(d));
const strategyName = (strategyId: string) =>
  ETF_SELECTABLE_STRATEGY_DEFINITIONS.find((definition) => definition.id === strategyId)?.name ?? strategyId;
const strategyStatusLabel = (status: string) => ({ MATCH: '匹配', NO_MATCH: '不匹配', UNKNOWN: '无法判断', 'N/A': 'N/A' }[status] ?? status);
const strategyText = (row: EtfScanRow) => {
  if (!row.strategyResults || row.strategyResults.length === 0) return '—';
  return row.strategyResults.map((result) => `${strategyName(result.strategyId)} ${strategyStatusLabel(result.status)}`).join('；');
};
const strategyTitle = (row: EtfScanRow) =>
  (row.strategyResults ?? []).map((result) => `${strategyName(result.strategyId)}: ${result.status}${result.reason ? ` (${result.reason})` : ''}`).join('；');

const ATTRIBUTE_LABEL: Record<'passive' | 'enhanced' | 'leveraged' | 'inverse' | 'other' | 'unknown', string> = {
  passive: '被动', enhanced: '增强', leveraged: '杠杆', inverse: '反向', other: '其它', unknown: '未核实',
};
const REPLICATION_LABEL: Record<'full' | 'sampling' | 'synthetic' | 'other' | 'unknown', string> = {
  full: '完全复制', sampling: '抽样复制', synthetic: '合成复制', other: '其它', unknown: '未核实',
};
/** 缺失 / unknown 一律显示"未核实"，不得按名称或代码前缀推断。 */
const attributeText = (value: string | undefined, labels: Record<string, string>): string =>
  value && value !== 'unknown' && labels[value] ? labels[value] : '未核实';

const tableHead = (
  <thead><tr><th>代码</th><th>名称</th><th>证券状态</th><th>问题原因</th><th>判断</th><th>策略</th><th>月线</th><th>周线</th><th>日线</th><th>DIF/DEA</th><th>barCount</th><th>来源</th><th>操作</th></tr></thead>
);
/** 分组视图逐只展示产品属性；平铺列表列结构与行为保持不变。 */
const groupedTableHead = (
  <thead><tr><th>代码</th><th>名称</th><th>证券状态</th><th>问题原因</th><th>判断</th><th>策略</th><th>月线</th><th>周线</th><th>日线</th><th>DIF/DEA</th><th>barCount</th><th>来源</th><th>策略类型</th><th>复制方式</th><th>操作</th></tr></thead>
);

/**
 * Batch32 轻量虚拟化：固定行高 + 可视窗口 + 占位行。
 * 行高由 CSS 显式固定（`--scanner-result-row-height`），运行时再以真实 DOM 行高校准；
 * 展开详情行高度通过 ResizeObserver 实测并计入后续行位置，避免错位/裁剪。
 */
export const SCANNER_RESULT_ROW_HEIGHT = 30;
const VIRTUAL_OVERSCAN_ROWS = 6;
const DEFAULT_VIRTUAL_VIEWPORT_HEIGHT = 600;
const MIN_MEASURED_ROW_HEIGHT = 4;
const MAX_MEASURED_ROW_HEIGHT = 120;

const rowKeyOf = (row: EtfScanRow) => `${row.exchange}:${row.code}`;

interface VirtualLayout {
  /** 第 i 行顶部坐标（含前面已展开详情高度），长度 = 行数 + 1。 */
  positions: number[];
  totalHeight: number;
  expandedIndices: number[];
}

export function buildVirtualLayout(
  rows: readonly EvaluatedScanRow[],
  expandedRowKeys: ReadonlySet<string>,
  detailHeights: ReadonlyMap<string, number>,
  rowHeight: number,
): VirtualLayout {
  const positions = new Array<number>(rows.length + 1);
  positions[0] = 0;
  const expandedIndices: number[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const key = rowKeyOf(rows[index].row);
    const expanded = expandedRowKeys.has(key);
    if (expanded) expandedIndices.push(index);
    const detailHeight = expanded ? detailHeights.get(key) ?? 0 : 0;
    positions[index + 1] = positions[index] + rowHeight + detailHeight;
  }
  return { positions, totalHeight: positions[rows.length], expandedIndices };
}

/** 根据 [viewportTop, viewportBottom]（与 positions 同一坐标系）求含 overscan 的渲染范围。 */
export function visibleRange(
  positions: readonly number[],
  viewportTop: number,
  viewportBottom: number,
  overscan: number,
): { start: number; end: number } {
  const count = positions.length - 1;
  if (count <= 0) return { start: 0, end: 0 };
  if (viewportBottom <= 0 || viewportTop >= positions[count]) return { start: 0, end: 0 };
  const lowerBound = (target: number) => {
    let low = 0;
    let high = count;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (positions[mid] < target) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  const start = Math.max(0, lowerBound(viewportTop) - 1 - overscan);
  const end = Math.min(count, lowerBound(viewportBottom) + overscan);
  return { start, end: Math.max(start, end) };
}

interface VirtualBodyOptions {
  rowCount: number;
  layout: VirtualLayout;
  range: { start: number; end: number };
  colSpan: number;
  renderRow: (index: number) => ReactNode;
  renderDetail: (index: number) => ReactNode;
}

function buildVirtualTableBody({ rowCount, layout, range, colSpan, renderRow, renderDetail }: VirtualBodyOptions): ReactNode[] {
  const renderSet = new Set<number>();
  const visibleStart = Math.max(0, Math.min(rowCount, range.start));
  const visibleEnd = Math.max(visibleStart, Math.min(rowCount, range.end));
  for (let index = visibleStart; index < visibleEnd; index += 1) renderSet.add(index);
  // 已展开行始终挂载：保证展开详情高度稳定，不会被窗口滚动裁掉或引发坐标漂移。
  for (const index of layout.expandedIndices) {
    if (index >= 0 && index < rowCount) renderSet.add(index);
  }
  const ordered = [...renderSet].sort((a, b) => a - b);
  const expanded = new Set(layout.expandedIndices);
  const nodes: ReactNode[] = [];
  const pushSpacer = (key: string, height: number) => {
    if (height <= 0) return;
    nodes.push(
      <tr key={key} className="scanner-virtual-spacer" aria-hidden="true">
        <td colSpan={colSpan} style={{ height: `${height}px` }} />
      </tr>,
    );
  };
  let cursor = 0;
  for (const index of ordered) {
    if (index > cursor) pushSpacer(`spacer-before-${index}`, layout.positions[index] - layout.positions[cursor]);
    nodes.push(renderRow(index));
    if (expanded.has(index)) nodes.push(renderDetail(index));
    cursor = index + 1;
  }
  if (cursor < rowCount) pushSpacer(`spacer-after-${cursor}`, layout.positions[rowCount] - layout.positions[cursor]);
  return nodes;
}

interface ResultRowContext {
  rowHeight: number;
  expandedRowKeys: ReadonlySet<string>;
  detailHeights: ReadonlyMap<string, number>;
  existingKeys: ReadonlySet<string>;
  snapshotStale: boolean;
  previewMode: boolean;
  requiredBars: Record<PeriodKey, number>;
  snapshotMode: EtfScanSnapshot['mode'];
  snapshotAsOf: string;
  onDetailHeight: (key: string, height: number) => void;
  onRowHeight: (height: number) => void;
  toggleRowDetails: (key: string) => void;
  requestAddRow: (row: EtfScanRow) => void;
}

function ScanResultRow({
  evaluated,
  showProductAttributes,
  rowContext,
}: {
  evaluated: EvaluatedScanRow;
  showProductAttributes: boolean;
  rowContext: ResultRowContext;
}) {
  const { row, ev } = evaluated;
  const rowKey = rowKeyOf(row);
  const already = rowContext.existingKeys.has(dedupKey(row.exchange, row.code));
  const addDisabled = already || rowContext.snapshotStale || rowContext.previewMode;
  const detailsExpanded = rowContext.expandedRowKeys.has(rowKey);
  const issueReasons = [
    ...(row.instrumentStatus === 'unknown' ? ['证券状态尚未核验'] : []),
    ...row.issues,
    ...(['monthly', 'weekly', 'daily'] as PeriodKey[])
      .flatMap((period) => row.periods[period].reason ? [`${PERIOD_LABEL[period]}：${row.periods[period].reason}`] : []),
  ];
  const issueText = [...new Set(issueReasons)].join('；');
  return (
    <tr className="scanner-virtual-row">
      <td><strong>{row.code}</strong>{already ? '（已加入）' : ''}</td>
      <td>{row.name}</td>
      <td><span data-testid="instrument-status" title={row.instrumentStatus === 'unknown' ? '数据源尚未提供可核验的在市/退市状态；UNKNOWN 不表示在市。' : undefined}>{INSTRUMENT_STATUS_LABEL[row.instrumentStatus]}</span></td>
      <td className="note-cell" data-testid="issue-reason" title={issueText}>{issueText || '—'}</td>
      <td className={`scanner-verdict scanner-verdict-${ev.overall}`}>{statusLabel(ev.overall)}</td>
      <td data-testid="strategy-results" title={strategyTitle(row)}>{strategyText(row)}</td>
      {(['monthly', 'weekly', 'daily'] as PeriodKey[]).map((p) => (
        <td key={p}><span className={`scanner-period-verdict-${ev.periods[p]}`}>{PERIOD_LABEL[p]} {ev.periods[p]}</span></td>
      ))}
      <td>{num(row.periods.daily.dif)}/{num(row.periods.daily.dea)}</td>
      <td>{row.periods.daily.barCount}</td>
      <td>{row.historySource ?? '—'}</td>
      {showProductAttributes && (
        <>
          <td data-testid="grouped-strategy-type">{attributeText(row.benchmark?.strategyType, ATTRIBUTE_LABEL)}</td>
          <td data-testid="grouped-replication-method">{attributeText(row.benchmark?.replicationMethod, REPLICATION_LABEL)}</td>
        </>
      )}
      <td>
        <div className="row-actions">
          <button type="button" className="text-button" aria-expanded={detailsExpanded} onClick={() => rowContext.toggleRowDetails(rowKey)}>{detailsExpanded ? '收起详情' : '查看详情'}</button>
          <button type="button" className="text-button" disabled={addDisabled} onClick={() => rowContext.requestAddRow(row)}>{already ? '已加入' : rowContext.previewMode ? '预览不可加入' : rowContext.snapshotStale ? '数据过期' : '加入'}</button>
        </div>
      </td>
    </tr>
  );
}

function ScanResultDetailRow({
  detailKey,
  colSpan,
  row,
  requiredBars,
  mode,
  asOf,
  onHeight,
}: {
  detailKey: string;
  colSpan: number;
  row: EtfScanRow;
  requiredBars: Record<PeriodKey, number>;
  mode: EtfScanSnapshot['mode'];
  asOf: string;
  onHeight: (key: string, height: number) => void;
}) {
  const rowRef = useRef<HTMLTableRowElement | null>(null);
  useLayoutEffect(() => {
    const element = rowRef.current;
    if (!element) return;
    const report = () => onHeight(detailKey, element.getBoundingClientRect().height);
    report();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => observer.disconnect();
  }, [detailKey, onHeight]);
  return (
    <tr ref={rowRef} className="scanner-detail-row">
      <td colSpan={colSpan} style={{ whiteSpace: 'normal' }}>
        <ScanResultDetails row={row} requiredBars={requiredBars} mode={mode} asOf={asOf} />
      </td>
    </tr>
  );
}

function GroupResultsTable({
  rows,
  rowContext,
  showProductAttributes,
  scrollElementRef,
  registerUpdater,
}: {
  rows: readonly EvaluatedScanRow[];
  rowContext: ResultRowContext;
  showProductAttributes: boolean;
  scrollElementRef: RefObject<HTMLDivElement>;
  registerUpdater: (updater: () => void) => () => void;
}) {
  const tbodyRef = useRef<HTMLTableSectionElement | null>(null);
  const [range, setRange] = useState<{ start: number; end: number }>({ start: 0, end: 0 });
  const layout = useMemo(
    () => buildVirtualLayout(rows, rowContext.expandedRowKeys, rowContext.detailHeights, rowContext.rowHeight),
    [rows, rowContext.expandedRowKeys, rowContext.detailHeights, rowContext.rowHeight],
  );
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const measureRef = useRef<() => void>(() => undefined);
  measureRef.current = () => {
    const tbody = tbodyRef.current;
    const container = scrollElementRef.current;
    if (!tbody || !container) return;
    const containerRect = container.getBoundingClientRect();
    const bodyTop = tbody.getBoundingClientRect().top - containerRect.top + container.scrollTop;
    const localTop = container.scrollTop - bodyTop;
    const localBottom = localTop + container.clientHeight;
    const next = visibleRange(layoutRef.current.positions, localTop, localBottom, VIRTUAL_OVERSCAN_ROWS);
    setRange((current) => (current.start === next.start && current.end === next.end ? current : next));
  };
  useEffect(() => {
    const updater = () => measureRef.current();
    const unregister = registerUpdater(updater);
    measureRef.current();
    return unregister;
  }, [registerUpdater]);
  useLayoutEffect(() => {
    measureRef.current();
    const firstRow = tbodyRef.current?.querySelector('tr.scanner-virtual-row');
    if (firstRow) rowContext.onRowHeight(firstRow.getBoundingClientRect().height);
  }, [layout, range, rowContext]);
  const colSpan = showProductAttributes ? 15 : 13;
  const nodes = buildVirtualTableBody({
    rowCount: rows.length,
    layout,
    range,
    colSpan,
    renderRow: (index) => {
      const evaluated = rows[index];
      return <ScanResultRow key={rowKeyOf(evaluated.row)} evaluated={evaluated} showProductAttributes={showProductAttributes} rowContext={rowContext} />;
    },
    renderDetail: (index) => {
      const evaluated = rows[index];
      const key = rowKeyOf(evaluated.row);
      return (
        <ScanResultDetailRow
          key={`${key}:details`}
          detailKey={key}
          colSpan={colSpan}
          row={evaluated.row}
          requiredBars={rowContext.requiredBars}
          mode={rowContext.snapshotMode}
          asOf={rowContext.snapshotAsOf}
          onHeight={rowContext.onDetailHeight}
        />
      );
    },
  });
  return (
    <table className="scanner-table scanner-results-virtual">
      {groupedTableHead}
      <tbody ref={tbodyRef}>{nodes}</tbody>
    </table>
  );
}

const MemoizedProductComparePanel = memo(ProductComparePanel);

interface GroupSectionProps {
  group: IndexGroup;
  rowEv: ReadonlyMap<string, EvaluatedScanRow>;
  rowContext: ResultRowContext;
  scrollElementRef: RefObject<HTMLDivElement>;
  registerUpdater: (updater: () => void) => () => void;
  notifyLayout: () => void;
}

const GroupSection = memo(function GroupSection({
  group,
  rowEv,
  rowContext,
  scrollElementRef,
  registerUpdater,
  notifyLayout,
}: GroupSectionProps) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const rows = useMemo(
    () => group.rows
      .map((row) => rowEv.get(rowKeyOf(row)))
      .filter((value): value is EvaluatedScanRow => value !== undefined),
    [group, rowEv],
  );
  useEffect(() => {
    const section = sectionRef.current;
    if (!section || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => notifyLayout());
    observer.observe(section);
    return () => observer.disconnect();
  }, [notifyLayout]);
  return (
    <section ref={sectionRef} className="scanner-group">
      <h3>{group.rows[0]?.benchmark?.indexName ?? group.indexCode} <small>{group.indexProvider} · {group.indexCode} · 方法版本 {group.indexMethodologyVersion} · {group.returnType} · {group.currency}{group.fxHedged ? ' · 汇率对冲' : ''}</small></h3>
      <GroupResultsTable
        rows={rows}
        rowContext={rowContext}
        showProductAttributes
        scrollElementRef={scrollElementRef}
        registerUpdater={registerUpdater}
      />
      <MemoizedProductComparePanel group={group} />
    </section>
  );
});
GroupSection.displayName = 'ScannerGroupSection';

function ScannerResultsPanel({
  snapshot,
  summary,
  evaluated,
  existingKeys,
  snapshotStale,
  previewMode = false,
  requiredBars,
  onAddFunds,
  onNotice,
}: ScannerResultsPanelProps) {
  const [search, setSearch] = useState('');
  const [overallFilter, setOverallFilter] = useState<'all' | OverallVerdict>('all');
  const [viewMode, setViewMode] = useState<'flat' | 'grouped'>('flat');
  const [expandedRowKeys, setExpandedRowKeys] = useState<Set<string>>(() => new Set());
  const [rowHeight, setRowHeight] = useState(SCANNER_RESULT_ROW_HEIGHT);
  const [detailHeights, setDetailHeights] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [flatScrollTop, setFlatScrollTop] = useState(0);
  const [flatViewportHeight, setFlatViewportHeight] = useState(DEFAULT_VIRTUAL_VIEWPORT_HEIGHT);
  const flatScrollRef = useRef<HTMLDivElement | null>(null);
  const flatTableRef = useRef<HTMLTableElement | null>(null);
  const groupScrollRef = useRef<HTMLDivElement | null>(null);
  const groupUpdatersRef = useRef<Set<() => void>>(new Set());

  const toggleRowDetails = useCallback((key: string) => {
    setExpandedRowKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const requestAddRow = useCallback((row: EtfScanRow) => {
    if (previewMode) {
      onNotice('盘中预览为临时数据，不可加入基金；请先退出预览。');
      return;
    }
    onAddFunds([row]);
    onNotice(`${row.code} 加入请求已提交；写入时会按最新账本去重，需确认的资料不会自动创建。`);
  }, [onAddFunds, onNotice, previewMode]);

  const handleRowHeight = useCallback((height: number) => {
    if (!Number.isFinite(height) || height < MIN_MEASURED_ROW_HEIGHT || height > MAX_MEASURED_ROW_HEIGHT) return;
    const rounded = Math.round(height * 100) / 100;
    setRowHeight((current) => (Math.abs(current - rounded) < 0.25 ? current : rounded));
  }, []);

  const handleDetailHeight = useCallback((key: string, height: number) => {
    if (!Number.isFinite(height) || height < 0) return;
    const rounded = Math.round(height * 100) / 100;
    setDetailHeights((current) => {
      if (current.get(key) === rounded) return current;
      const next = new Map(current);
      next.set(key, rounded);
      return next;
    });
  }, []);

  const registerGroupUpdater = useCallback((updater: () => void) => {
    groupUpdatersRef.current.add(updater);
    return () => { groupUpdatersRef.current.delete(updater); };
  }, []);

  const notifyGroupLayout = useCallback(() => {
    groupUpdatersRef.current.forEach((updater) => updater());
  }, []);

  const searched = useMemo(() => evaluated.filter(({ row }) => {
    if (!search) return true;
    const q = search.trim().toLowerCase();
    return row.name.toLowerCase().includes(q) || row.code.includes(q);
  }), [evaluated, search]);

  const filtered = useMemo(
    () => searched.filter(({ ev }) => overallFilter === 'all' || ev.overall === overallFilter),
    [searched, overallFilter],
  );

  // 分组视图基于「仅搜索过滤」的全集，不按判定态过滤 —— P5 要求同组显示 match/no_match/unjudgeable 全部
  const groupedView = useMemo(() => groupByIndex(searched.map(({ row }) => row)), [searched]);
  const issueRows = useMemo(() => snapshot.rows.filter((row) => row.issues.length > 0), [snapshot.rows]);
  const rowEv = useMemo(
    () => new Map(searched.map(({ row, ev }) => [rowKeyOf(row), { row, ev }])),
    [searched],
  );
  const unresolvedEvaluated = useMemo(
    () => groupedView.unresolved
      .map((row) => rowEv.get(rowKeyOf(row)))
      .filter((value): value is EvaluatedScanRow => value !== undefined),
    [groupedView, rowEv],
  );

  const rowContext = useMemo<ResultRowContext>(() => ({
    rowHeight,
    expandedRowKeys,
    detailHeights,
    existingKeys,
    snapshotStale,
    previewMode,
    requiredBars,
    snapshotMode: snapshot.mode,
    snapshotAsOf: snapshot.asOf,
    onDetailHeight: handleDetailHeight,
    onRowHeight: handleRowHeight,
    toggleRowDetails,
    requestAddRow,
  }), [
    rowHeight,
    expandedRowKeys,
    detailHeights,
    existingKeys,
    snapshotStale,
    previewMode,
    requiredBars,
    snapshot.mode,
    snapshot.asOf,
    handleDetailHeight,
    handleRowHeight,
    toggleRowDetails,
    requestAddRow,
  ]);

  const flatLayout = useMemo(
    () => buildVirtualLayout(filtered, expandedRowKeys, detailHeights, rowHeight),
    [filtered, expandedRowKeys, detailHeights, rowHeight],
  );
  const flatRange = useMemo(
    () => visibleRange(flatLayout.positions, flatScrollTop, flatScrollTop + flatViewportHeight, VIRTUAL_OVERSCAN_ROWS),
    [flatLayout, flatScrollTop, flatViewportHeight],
  );

  const flatHasRows = viewMode === 'flat' && filtered.length > 0;
  useEffect(() => {
    setFlatScrollTop(0);
    if (flatScrollRef.current) flatScrollRef.current.scrollTop = 0;
  }, [search, overallFilter, viewMode]);

  useEffect(() => {
    const element = flatScrollRef.current;
    if (!element) return;
    const sync = () => {
      setFlatScrollTop(element.scrollTop);
      const height = element.clientHeight;
      if (height > 0) setFlatViewportHeight((current) => (current === height ? current : height));
    };
    sync();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', sync);
      return () => window.removeEventListener('resize', sync);
    }
    const observer = new ResizeObserver(sync);
    observer.observe(element);
    return () => observer.disconnect();
  }, [flatHasRows]);

  const handleFlatScroll = (event: UIEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    setFlatScrollTop(element.scrollTop);
    const height = element.clientHeight;
    if (height > 0) setFlatViewportHeight((current) => (current === height ? current : height));
  };

  useLayoutEffect(() => {
    if (viewMode !== 'flat') return;
    const firstRow = flatTableRef.current?.querySelector('tr.scanner-virtual-row');
    if (!firstRow) return;
    handleRowHeight(firstRow.getBoundingClientRect().height);
  }, [viewMode, filtered, rowHeight, handleRowHeight]);

  useEffect(() => {
    if (viewMode !== 'grouped') return;
    const element = groupScrollRef.current;
    if (!element) return;
    notifyGroupLayout();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', notifyGroupLayout);
      return () => window.removeEventListener('resize', notifyGroupLayout);
    }
    const observer = new ResizeObserver(() => notifyGroupLayout());
    observer.observe(element);
    return () => observer.disconnect();
  }, [viewMode, notifyGroupLayout]);

  useLayoutEffect(() => {
    if (viewMode !== 'grouped') return;
    notifyGroupLayout();
  }, [viewMode, groupedView, expandedRowKeys, detailHeights, rowHeight, notifyGroupLayout]);

  const flatBody = buildVirtualTableBody({
    rowCount: filtered.length,
    layout: flatLayout,
    range: flatRange,
    colSpan: 13,
    renderRow: (index) => {
      const evaluated = filtered[index];
      return <ScanResultRow key={rowKeyOf(evaluated.row)} evaluated={evaluated} showProductAttributes={false} rowContext={rowContext} />;
    },
    renderDetail: (index) => {
      const evaluated = filtered[index];
      const key = rowKeyOf(evaluated.row);
      return (
        <ScanResultDetailRow
          key={`${key}:details`}
          detailKey={key}
          colSpan={13}
          row={evaluated.row}
          requiredBars={requiredBars}
          mode={snapshot.mode}
          asOf={snapshot.asOf}
          onHeight={handleDetailHeight}
        />
      );
    },
  });

  return (
    <>
      {issueRows.length > 0 && (
        <section className="scanner-issues" aria-label="扫描失败和数据异常标的">
          <h3>失败 / 数据异常标的</h3>
          <ul>
            {issueRows.map((row) => (
              <li key={`${row.exchange}:${row.code}`}>
                <strong>{row.code} · {row.name}</strong>
                <span>：{row.issues.join('；')}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="scanner-summary" data-testid="summary">
        <span>总数 <strong>{summary.total}</strong></span>
        <span>匹配 <strong>{summary.match}</strong></span>
        <span>不匹配 <strong>{summary.no_match}</strong></span>
        <span>无法判断 <strong>{summary.unjudgeable}</strong></span>
      </div>
      <div className="scanner-toolbar">
        <input type="search" placeholder="按代码 / 名称过滤" value={search} onChange={(e) => setSearch(e.target.value)} />
        {(['all', 'match', 'no_match', 'unjudgeable'] as const).map((f) => (
          <button key={f} type="button" className={overallFilter === f ? 'text-button active' : 'text-button'} onClick={() => setOverallFilter(f)}>{f === 'all' ? '全部' : statusLabel(f as OverallVerdict)}</button>
        ))}
        <button type="button" className={viewMode === 'grouped' ? 'text-button active' : 'text-button'} onClick={() => setViewMode(viewMode === 'grouped' ? 'flat' : 'grouped')}>{viewMode === 'grouped' ? '平铺列表' : '按指数分组'}</button>
      </div>
      {(viewMode === 'grouped' ? searched.length === 0 : filtered.length === 0) ? <p className="scanner-empty">无符合当前条件的行。</p> : viewMode === 'grouped' ? (
        <div
          className="table-scroll scanner-results-scroll scanner-groups"
          data-testid="grouped"
          ref={groupScrollRef}
          onScroll={notifyGroupLayout}
        >
          {groupedView.groups.map((g) => (
            <GroupSection
              key={`${g.indexProvider}|${g.indexCode}|${g.indexMethodologyVersion}|${g.returnType}|${g.currency}|${g.fxHedged}`}
              group={g}
              rowEv={rowEv}
              rowContext={rowContext}
              scrollElementRef={groupScrollRef}
              registerUpdater={registerGroupUpdater}
              notifyLayout={notifyGroupLayout}
            />
          ))}
          {groupedView.unresolved.length > 0 && (
            <section className="scanner-group scanner-group-unresolved">
              <h3>指数信息待核实 <small>缺失 / 冲突 / 待核验</small></h3>
              <p className="product-compare-note" data-testid="product-compare-unverified-note">以下标的指数信息未通过核验，不提供同指数产品比较；不会按名称或代码前缀猜测同组或请求产品资料。</p>
              <GroupResultsTable
                rows={unresolvedEvaluated}
                rowContext={rowContext}
                showProductAttributes
                scrollElementRef={groupScrollRef}
                registerUpdater={registerGroupUpdater}
              />
            </section>
          )}
        </div>
      ) : (
        <div className="table-scroll scanner-results-scroll" ref={flatScrollRef} onScroll={handleFlatScroll}>
          <table className="scanner-table scanner-results-virtual" data-testid="results" ref={flatTableRef}>
            {tableHead}
            <tbody>{flatBody}</tbody>
          </table>
        </div>
      )}
    </>
  );
}

const MemoizedScannerResultsPanel = memo(ScannerResultsPanel);
MemoizedScannerResultsPanel.displayName = 'ScannerResultsPanel';
export default MemoizedScannerResultsPanel;
