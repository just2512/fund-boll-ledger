import { Fragment, memo, useCallback, useMemo, useState } from 'react';
import { APPROVED_ETF_STRATEGY_DEFINITIONS } from './etf-production-strategies';
import { ScanResultDetails } from './ScanResultDetails';
import type { OverallVerdict, PeriodVerdict } from './filter';
import { groupByIndex } from './group-by-index';
import type { EtfScanRow, EtfScanSnapshot, PeriodKey, ScanMode } from './types';

export const PERIOD_LABEL: Record<PeriodKey, string> = { monthly: '月线', weekly: '周线', daily: '日线' };
const PERIODS: readonly PeriodKey[] = ['monthly', 'weekly', 'daily'];
const STRATEGY_NAME_BY_ID = new Map(APPROVED_ETF_STRATEGY_DEFINITIONS.map((definition) => [definition.id, definition.name]));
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
  requiredBars: Record<PeriodKey, number>;
  onAddFunds: (rows: EtfScanRow[]) => void;
  onNotice: (message: string) => void;
}

const statusLabel = (o: OverallVerdict) => ({ match: '匹配', no_match: '不匹配', unjudgeable: '无法判断', invalid_config: '配置无效' }[o]);
const num = (v: number | undefined, d = 4) => (v === undefined ? '—' : v.toFixed(d));
const strategyName = (strategyId: string) => STRATEGY_NAME_BY_ID.get(strategyId) ?? strategyId;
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

interface ScannerResultRowProps {
  rowKey: string;
  row: EtfScanRow;
  ev: EvaluatedScanRow['ev'];
  existingKeys: ReadonlySet<string>;
  snapshotStale: boolean;
  detailsExpanded: boolean;
  showProductAttributes: boolean;
  requiredBars: Record<PeriodKey, number>;
  mode: ScanMode;
  asOf: string;
  onToggleDetails: (key: string) => void;
  onAddRow: (row: EtfScanRow) => void;
}

/** 行级 memo：展开/收起单行只重新渲染该行，不重建其余 1,730 行。 */
const ScannerResultRow = memo(function ScannerResultRow({
  rowKey,
  row,
  ev,
  existingKeys,
  snapshotStale,
  detailsExpanded,
  showProductAttributes,
  requiredBars,
  mode,
  asOf,
  onToggleDetails,
  onAddRow,
}: ScannerResultRowProps) {
  const already = existingKeys.has(rowKey);
  const addDisabled = already || snapshotStale;
  const issueReasons = [
    ...(row.instrumentStatus === 'unknown' ? ['证券状态尚未核验'] : []),
    ...row.issues,
    ...PERIODS.flatMap((period) => row.periods[period].reason ? [`${PERIOD_LABEL[period]}：${row.periods[period].reason}`] : []),
  ];
  const issueText = [...new Set(issueReasons)].join('；');
  return (
    <Fragment>
      <tr>
        <td><strong>{row.code}</strong>{already ? '（已加入）' : ''}</td>
        <td>{row.name}</td>
        <td><span data-testid="instrument-status" title={row.instrumentStatus === 'unknown' ? '数据源尚未提供可核验的在市/退市状态；UNKNOWN 不表示在市。' : undefined}>{INSTRUMENT_STATUS_LABEL[row.instrumentStatus]}</span></td>
        <td className="note-cell" data-testid="issue-reason" title={issueText}>{issueText || '—'}</td>
        <td className={`scanner-verdict scanner-verdict-${ev.overall}`}>{statusLabel(ev.overall)}</td>
        <td data-testid="strategy-results" title={strategyTitle(row)}>{strategyText(row)}</td>
        {PERIODS.map((p) => (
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
            <button type="button" className="text-button" aria-expanded={detailsExpanded} onClick={() => onToggleDetails(rowKey)}>{detailsExpanded ? '收起详情' : '查看详情'}</button>
            <button type="button" className="text-button" disabled={addDisabled} onClick={() => onAddRow(row)}>{already ? '已加入' : snapshotStale ? '数据过期' : '加入'}</button>
          </div>
        </td>
      </tr>
      {detailsExpanded && (
        <tr>
          <td colSpan={showProductAttributes ? 15 : 13} style={{ whiteSpace: 'normal' }}>
            <ScanResultDetails
              row={row}
              requiredBars={requiredBars}
              mode={mode}
              asOf={asOf}
            />
          </td>
        </tr>
      )}
    </Fragment>
  );
});
ScannerResultRow.displayName = 'ScannerResultRow';

function ScannerResultsPanel({
  snapshot,
  summary,
  evaluated,
  existingKeys,
  snapshotStale,
  requiredBars,
  onAddFunds,
  onNotice,
}: ScannerResultsPanelProps) {
  const [search, setSearch] = useState('');
  const [overallFilter, setOverallFilter] = useState<'all' | OverallVerdict>('all');
  const [viewMode, setViewMode] = useState<'flat' | 'grouped'>('flat');
  const [expandedRowKeys, setExpandedRowKeys] = useState<Set<string>>(() => new Set());

  const toggleRowDetails = useCallback((key: string) => {
    setExpandedRowKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const requestAddRow = useCallback((row: EtfScanRow) => {
    onAddFunds([row]);
    onNotice(`${row.code} 加入请求已提交；写入时会按最新账本去重，需确认的资料不会自动创建。`);
  }, [onAddFunds, onNotice]);

  const searched = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return evaluated;
    return evaluated.filter(({ row }) => row.name.toLowerCase().includes(q) || row.code.includes(q));
  }, [evaluated, search]);

  const filtered = useMemo(
    () => searched.filter(({ ev }) => overallFilter === 'all' || ev.overall === overallFilter),
    [searched, overallFilter],
  );

  // 分组视图基于「仅搜索过滤」的全集，不按判定态过滤 —— P5 要求同组显示 match/no_match/unjudgeable 全部
  const groupedView = useMemo(
    () => groupByIndex(viewMode === 'grouped' ? searched.map(({ row }) => row) : []),
    [searched, viewMode],
  );
  const evaluatedByKey = useMemo(() => {
    const map = new Map<string, EvaluatedScanRow>();
    if (viewMode !== 'grouped') return map;
    for (const item of searched) map.set(`${item.row.exchange}:${item.row.code}`, item);
    return map;
  }, [searched, viewMode]);
  const issueRows = useMemo(() => snapshot.rows.filter((row) => row.issues.length > 0), [snapshot.rows]);

  const renderRow = (row: EtfScanRow, ev: EvaluatedScanRow['ev'], showProductAttributes: boolean) => {
    const rowKey = `${row.exchange}:${row.code}`;
    return (
      <ScannerResultRow
        key={rowKey}
        rowKey={rowKey}
        row={row}
        ev={ev}
        existingKeys={existingKeys}
        snapshotStale={snapshotStale}
        detailsExpanded={expandedRowKeys.has(rowKey)}
        showProductAttributes={showProductAttributes}
        requiredBars={requiredBars}
        mode={snapshot.mode}
        asOf={snapshot.asOf}
        onToggleDetails={toggleRowDetails}
        onAddRow={requestAddRow}
      />
    );
  };
  const renderGroupedRows = (rows: readonly EtfScanRow[]) => rows
    .map((row) => evaluatedByKey.get(`${row.exchange}:${row.code}`))
    .filter((item): item is EvaluatedScanRow => item !== undefined)
    .map(({ row, ev }) => renderRow(row, ev, true));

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
        <div className="table-scroll scanner-groups" data-testid="grouped">
          {groupedView.groups.map((g) => (
            <section className="scanner-group" key={`${g.indexProvider}|${g.indexCode}|${g.indexMethodologyVersion}|${g.returnType}|${g.currency}|${g.fxHedged}`}>
              <h3>{g.rows[0]?.benchmark?.indexName ?? g.indexCode} <small>{g.indexProvider} · {g.indexCode} · 方法版本 {g.indexMethodologyVersion} · {g.returnType} · {g.currency}{g.fxHedged ? ' · 汇率对冲' : ''}</small></h3>
              <table className="scanner-table">
                {groupedTableHead}
                <tbody>{renderGroupedRows(g.rows)}</tbody>
              </table>
            </section>
          ))}
          {groupedView.unresolved.length > 0 && (
            <section className="scanner-group scanner-group-unresolved">
              <h3>指数信息待核实 <small>缺失 / 冲突 / 待核验</small></h3>
              <table className="scanner-table">
                {groupedTableHead}
                <tbody>{renderGroupedRows(groupedView.unresolved)}</tbody>
              </table>
            </section>
          )}
        </div>
      ) : (
        <div className="table-scroll">
          <table className="scanner-table" data-testid="results">
            {tableHead}
            <tbody>
              {filtered.map(({ row, ev }) => renderRow(row, ev, false))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

const MemoizedScannerResultsPanel = memo(ScannerResultsPanel);
MemoizedScannerResultsPanel.displayName = 'ScannerResultsPanel';
export default MemoizedScannerResultsPanel;
