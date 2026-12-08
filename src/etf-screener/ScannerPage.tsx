import { useEffect, useMemo, useRef, useState } from 'react';
import type { Fund } from '../types';
import type {
  CompareOp,
  EtfScanSnapshot,
  FilterConfig,
  LagBars,
  MacdMetric,
  Operand,
  PeriodKey,
  Rule,
} from './types';
import { formatRule, validateFilterConfig, type OverallVerdict, type PeriodVerdict } from './filter';
import { evaluateEtfRowWithStrategyPipeline } from './etf-strategy-adapter';
import { migrateFilterConfig } from './migration';
import { groupByIndex } from './group-by-index';
import { emptyFilterConfig, applyLooseMonthlyPreset } from './presets';
import { loadScannerFilterConfig, saveScannerFilterConfig, loadScannerSnapshot, saveScannerSnapshot } from '../storage';
import { knownMarketFundKeys, dedupKey } from './import-plan';

const PERIOD_LABEL: Record<PeriodKey, string> = { monthly: '月线', weekly: '周线', daily: '日线' };
const INSTRUMENT_STATUS_LABEL: Record<import('./types').EtfScanRow['instrumentStatus'], string> = {
  active: '在市',
  suspended: '停牌',
  delisted: '已退市',
  stale: '状态过期',
  unknown: '未知（待核验）',
};
const METRICS: MacdMetric[] = ['dif', 'dea', 'histogram'];
const METRIC_NAME: Record<MacdMetric, string> = { dif: 'DIF', dea: 'DEA', histogram: '柱体' };
const OPS: CompareOp[] = ['gt', 'gte', 'eq', 'lte', 'lt'];
const OP_NAME: Record<CompareOp, string> = { gt: '大于', gte: '大于等于', eq: '等于', lte: '小于等于', lt: '小于' };
const LAGS: LagBars[] = [0, 1, 2, 3, 4, 5];

function emptyCompareRule(): Rule {
  return { kind: 'compare', left: { kind: 'metric', metric: 'dif', lagBars: 0 }, op: 'gt', right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' } };
}
function emptyCrossRule(): Rule {
  return { kind: 'cross', metric: 'dif', direction: 'up', withinBars: 1 };
}

function parseSnapshot(text: string): EtfScanSnapshot {
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || !Array.isArray(value.rows)) throw new Error('文件不是有效的扫描快照（缺少 rows 数组）');
  return value as EtfScanSnapshot;
}

function OperandEditor({ operand, onChange, label }: { operand: Operand; onChange: (o: Operand) => void; label: string }) {
  const kind = operand.kind;
  return (
    <span className="scanner-operand">
      <select value={kind} onChange={(e) => onChange(e.target.value === 'constant' ? { kind: 'constant', value: 0, unit: 'canonical-price-difference' } : { kind: 'metric', metric: 'dif', lagBars: 0 })}>
        <option value="metric">{label}指标</option>
        <option value="constant">常数</option>
      </select>
      {kind === 'metric' ? (
        <>
          <select value={operand.metric} onChange={(e) => onChange({ ...operand, metric: e.target.value as MacdMetric })}>{METRICS.map((m) => <option key={m} value={m}>{METRIC_NAME[m]}</option>)}</select>
          <select value={operand.lagBars} onChange={(e) => onChange({ ...operand, lagBars: Number(e.target.value) as LagBars })}>{LAGS.map((l) => <option key={l} value={l}>{l === 0 ? '当前' : `${l}根前`}</option>)}</select>
          <label><input type="checkbox" checked={operand.transform === 'abs'} onChange={(e) => onChange({ ...operand, transform: e.target.checked ? 'abs' : undefined })} /> abs</label>
        </>
      ) : (
        <input type="number" step="any" value={operand.value} onChange={(e) => onChange({ ...operand, value: Number(e.target.value) })} className="scanner-const" />
      )}
    </span>
  );
}

function RuleEditor({ rule, onChange, onRemove }: { rule: Rule; onChange: (r: Rule) => void; onRemove: () => void }) {
  return (
    <div className="scanner-rule">
      <select value={rule.kind} onChange={(e) => onChange(e.target.value === 'cross' ? emptyCrossRule() : emptyCompareRule())}>
        <option value="compare">比较</option>
        <option value="cross">零轴穿越</option>
      </select>
      {rule.kind === 'compare' ? (
        <>
          <OperandEditor operand={rule.left} onChange={(left) => onChange({ ...rule, left })} label="左" />
          <select value={rule.op} onChange={(e) => onChange({ ...rule, op: e.target.value as CompareOp })}>{OPS.map((o) => <option key={o} value={o}>{OP_NAME[o]}</option>)}</select>
          <OperandEditor operand={rule.right} onChange={(right) => onChange({ ...rule, right })} label="右" />
        </>
      ) : (
        <>
          <select value={rule.metric} onChange={(e) => onChange({ ...rule, metric: e.target.value as 'dif' | 'histogram' })}><option value="dif">DIF</option><option value="histogram">柱体</option></select>
          <select value={rule.direction} onChange={(e) => onChange({ ...rule, direction: e.target.value as 'up' | 'down' })}><option value="up">上穿</option><option value="down">下穿</option></select>
          <select value={rule.withinBars} onChange={(e) => onChange({ ...rule, withinBars: Number(e.target.value) as 1 | 2 | 3 | 4 | 5 })}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}根内</option>)}</select>
        </>
      )}
      <span className="scanner-rule-summary">{formatRule(rule)}</span>
      <button type="button" className="text-button" onClick={onRemove}>删除</button>
    </div>
  );
}

export interface ScannerProgress { completed: number; total: number; failed: number; cacheHits?: number; cacheMisses?: number; cacheErrors?: number; }

export default function ScannerPage({ funds, onAddFunds, onRefreshScan }: { funds: Fund[]; onAddFunds: (rows: import('./types').EtfScanRow[]) => void; onRefreshScan?: (signal: AbortSignal, onProgress: (progress: ScannerProgress) => void) => Promise<EtfScanSnapshot> }) {
  const [config, setConfig] = useState<FilterConfig>(emptyFilterConfig());
  const [snapshot, setSnapshot] = useState<EtfScanSnapshot | null>(null);
  const snapshotRef = useRef<EtfScanSnapshot | null>(null);
  const [snapshotStale, setSnapshotStale] = useState(false);
  const [search, setSearch] = useState('');
  const [overallFilter, setOverallFilter] = useState<'all' | OverallVerdict>('all');
  const [viewMode, setViewMode] = useState<'flat' | 'grouped'>('flat');
  const [notice, setNotice] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);
  const scanControllerRef = useRef<AbortController | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<ScannerProgress | null>(null);

  useEffect(() => {
    loadScannerFilterConfig()
      .then((stored: unknown) => {
        if (!stored || typeof stored !== 'object') return;
        const migrated = migrateFilterConfig(stored);
        if (migrated.ok) setConfig(migrated.config);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    let active = true;
    loadScannerSnapshot()
      .then((stored) => {
        if (!active || !stored || snapshotRef.current) return;
        snapshotRef.current = stored;
        setSnapshot(stored);
        setSnapshotStale(true);
        setNotice(`已恢复上次扫描结果（asOf ${stored.asOf}）；数据可能已过期，请手动刷新后再加入基金。`);
      })
      .catch((error: unknown) => {
        if (!active) return;
        const message = error instanceof Error ? error.message : String(error);
        setNotice('上次 ETF 扫描快照恢复失败：' + message);
      });
    return () => { active = false; };
  }, []);

  const updateConfig = (next: FilterConfig) => { setConfig(next); void saveScannerFilterConfig(next); setNotice(''); };

  const configErrors = useMemo(() => validateFilterConfig(config), [config]);
  const isConfigValid = configErrors.length === 0;
  const rows = snapshot?.rows ?? [];

  const evaluated = useMemo(() => rows.map((row) => ({
    row,
    ev: isConfigValid
      ? evaluateEtfRowWithStrategyPipeline(row, config, snapshot?.adjustment ?? 'none')
      : { overall: 'invalid_config' as OverallVerdict, periods: { monthly: 'disabled', weekly: 'disabled', daily: 'disabled' } as Record<PeriodKey, PeriodVerdict> },
  })), [rows, config, isConfigValid, snapshot?.adjustment]);

  const summary = useMemo(() => {
    const counts = { total: evaluated.length, match: 0, no_match: 0, unjudgeable: 0, invalid_config: !isConfigValid };
    for (const { ev } of evaluated) {
      if (ev.overall === 'match') counts.match += 1;
      else if (ev.overall === 'no_match') counts.no_match += 1;
      else if (ev.overall === 'unjudgeable') counts.unjudgeable += 1;
    }
    return counts;
  }, [evaluated, isConfigValid]);
  const existingKeys = useMemo(() => knownMarketFundKeys(funds), [funds]);

  const searched = useMemo(() => evaluated.filter(({ row }) => {
    if (!search) return true;
    const q = search.trim().toLowerCase();
    return row.name.toLowerCase().includes(q) || row.code.includes(q);
  }), [evaluated, search]);

  const filtered = searched.filter(({ ev }) => overallFilter === 'all' || ev.overall === overallFilter);

  // 分组视图基于「仅搜索过滤」的全集，不按判定态过滤 —— P5 要求同组显示 match/no_match/unjudgeable 全部
  const groupedView = useMemo(() => groupByIndex(searched.map(({ row }) => row)), [searched]);

  const renderRow = ({ row, ev }: {
    row: import('./types').EtfScanRow;
    ev: { overall: OverallVerdict; periods: Record<PeriodKey, PeriodVerdict> };
  }) => {
    const already = existingKeys.has(dedupKey(row.exchange, row.code));
    const addDisabled = already || snapshotStale;
    const issueReasons = [
      ...(row.instrumentStatus === 'unknown' ? ['证券状态尚未核验'] : []),
      ...row.issues,
      ...(['monthly', 'weekly', 'daily'] as PeriodKey[])
        .flatMap((period) => row.periods[period].reason ? [`${PERIOD_LABEL[period]}：${row.periods[period].reason}`] : []),
    ];
    const issueText = [...new Set(issueReasons)].join('；');
    return (
      <tr key={`${row.exchange}:${row.code}`}>
        <td><strong>{row.code}</strong>{already ? '（已加入）' : ''}</td>
        <td>{row.name}</td>
        <td><span data-testid="instrument-status" title={row.instrumentStatus === 'unknown' ? '数据源尚未提供可核验的在市/退市状态；UNKNOWN 不表示在市。' : undefined}>{INSTRUMENT_STATUS_LABEL[row.instrumentStatus]}</span></td>
        <td className="note-cell" data-testid="issue-reason" title={issueText}>{issueText || '—'}</td>
        <td className={`scanner-verdict scanner-verdict-${ev.overall}`}>{statusLabel(ev.overall)}</td>
        {(['monthly', 'weekly', 'daily'] as PeriodKey[]).map((p) => (
          <td key={p}><span className={`scanner-period-verdict-${ev.periods[p]}`}>{PERIOD_LABEL[p]} {ev.periods[p]}</span></td>
        ))}
        <td>{num(row.periods.daily.dif)}/{num(row.periods.daily.dea)}</td>
        <td>{row.periods.daily.barCount}</td>
        <td>{row.historySource ?? '—'}</td>
        <td><button type="button" className="text-button" disabled={addDisabled} onClick={() => {
          onAddFunds([row]);
          setNotice(`${row.code} 加入请求已提交；写入时会按最新账本去重，需确认的资料不会自动创建。`);
        }}>{already ? '已加入' : snapshotStale ? '数据过期' : '加入'}</button></td>
      </tr>
    );
  };

  const tableHead = (
    <thead><tr><th>代码</th><th>名称</th><th>证券状态</th><th>问题原因</th><th>判断</th><th>月线</th><th>周线</th><th>日线</th><th>DIF/DEA</th><th>barCount</th><th>来源</th><th>操作</th></tr></thead>
  );

  const setPeriod = (period: PeriodKey, patch: Partial<FilterConfig[PeriodKey]>) => updateConfig({ ...config, [period]: { ...config[period], ...patch } });
  const addRule = (period: PeriodKey) => setPeriod(period, { rules: [...config[period].rules, emptyCompareRule()] });
  const patchRule = (period: PeriodKey, index: number, rule: Rule) => setPeriod(period, { rules: config[period].rules.map((r, i) => (i === index ? rule : r)) });
  const removeRule = (period: PeriodKey, index: number) => setPeriod(period, { rules: config[period].rules.filter((_, i) => i !== index) });

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const snap = parseSnapshot(await file.text());
      snapshotRef.current = snap;
      setSnapshot(snap);
      setSnapshotStale(false);
      setNotice(`已加载快照：${snap.rows.length} 只 ETF（asOf ${snap.asOf}，${snap.mode === 'confirmed' ? '确认' : '预览'}模式）`);
    } catch (error) { setNotice('快照加载失败：' + (error instanceof Error ? error.message : String(error))); }
  };

  const handleRefreshScan = async () => {
    if (!onRefreshScan || scanning) return;
    if (!isConfigValid) {
      setNotice(`配置无效：${configErrors.join('；')}`);
      return;
    }
    const controller = new AbortController();
    scanControllerRef.current = controller;
    setScanning(true);
    setScanProgress({ completed: 0, total: 0, failed: 0 });
    setNotice('正在手动刷新 ETF 行情…');
    try {
      const next = await onRefreshScan(controller.signal, setScanProgress);
      if (!controller.signal.aborted) {
        snapshotRef.current = next;
        setSnapshot(next);
        setSnapshotStale(false);
        try {
          await saveScannerSnapshot(next);
          setNotice(`扫描完成：${next.rows.length} 只 ETF（asOf ${next.asOf}）`);
        } catch (persistError) {
          const message = persistError instanceof Error ? persistError.message : String(persistError);
          setNotice(`扫描完成：${next.rows.length} 只 ETF（asOf ${next.asOf}），但本地快照保存失败：${message}`);
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = error instanceof Error ? error.message : String(error);
        if (snapshot) {
          setSnapshotStale(true);
          setNotice(`扫描失败：${message}；已保留上次成功结果并标记为过期`);
        } else {
          setNotice('扫描失败：' + message);
        }
      }
    } finally {
      if (controller.signal.aborted) setNotice('扫描已取消');
      if (scanControllerRef.current === controller) scanControllerRef.current = null;
      setScanning(false);
    }
  };

  const cancelScan = () => scanControllerRef.current?.abort();

  useEffect(() => () => scanControllerRef.current?.abort(), []);

  const addMatched = () => {
    if (snapshotStale) {
      setNotice('上次成功结果已过期，请重新刷新扫描后再加入基金。');
      return;
    }
    const matched = evaluated.filter(({ ev }) => ev.overall === 'match').map(({ row }) => row);
    if (matched.length === 0) { setNotice('当前没有 match 行可加入'); return; }
    onAddFunds(matched);
    setNotice(`已提交 ${matched.length} 只匹配 ETF 的加入请求；实际写入按最新账本去重，需确认的资料不会自动创建。`);
  };

  const statusLabel = (o: OverallVerdict) => ({ match: '匹配', no_match: '不匹配', unjudgeable: '无法判断', invalid_config: '配置无效' }[o]);
  const num = (v: number | undefined, d = 4) => (v === undefined ? '—' : v.toFixed(d));

  return (
    <div className="scanner-page">
      <section className="panel scanner-config">
        <div className="section-title-row"><div><h2>筛选条件</h2><p>改变条件只重求值，不重新抓行情；柱体比较已按 H/2 归一。</p></div>
          <span className="tag">容差 ×{config.tolerance.value}</span></div>
        {!isConfigValid && <p className="scanner-config-error">配置无效：{configErrors.join('；')}</p>}
        <div className="scanner-config-actions">
          <label className="scanner-minbars-label">周期间组合
            <select value={config.periodCombine} onChange={(e) => updateConfig({ ...config, periodCombine: e.target.value as 'and' | 'or' })}><option value="and">AND</option><option value="or">OR</option></select>
          </label>
          <button type="button" className="button ghost" onClick={() => updateConfig(emptyFilterConfig())}>清空配置</button>
          <button type="button" className="button ghost" onClick={() => updateConfig(applyLooseMonthlyPreset(config))}>月线宽松 60 预设</button>
        </div>
        <div className="scanner-periods">
          {(['monthly', 'weekly', 'daily'] as PeriodKey[]).map((period) => (
            <div className="scanner-period" key={period}>
              <label className="scanner-period-head">
                <input type="checkbox" checked={config[period].enabled} onChange={(e) => setPeriod(period, { enabled: e.target.checked })} />
                <strong>{PERIOD_LABEL[period]}</strong>
                <label className="scanner-minbars-label">minBars <input type="number" min={35} value={config[period].minBars} onChange={(e) => setPeriod(period, { minBars: Number(e.target.value) })} disabled={!config[period].enabled} /></label>
                <label className="scanner-minbars-label">组合
                  <select value={config[period].combine} onChange={(e) => setPeriod(period, { combine: e.target.value as 'and' | 'or' })} disabled={!config[period].enabled}><option value="and">AND</option><option value="or">OR</option></select>
                </label>
              </label>
              <div className="scanner-rules" data-testid={`rules-${period}`}>
                {config[period].rules.map((rule, i) => (
                  <RuleEditor key={i} rule={rule} onChange={(r) => patchRule(period, i, r)} onRemove={() => removeRule(period, i)} />
                ))}
                <button type="button" className="text-button" onClick={() => addRule(period)} disabled={!config[period].enabled}>＋ 加规则</button>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="panel scanner-results">
        <div className="section-title-row">
          <div><h2>扫描结果</h2><p>加载快照 JSON 后按条件求值；仅展示公开指标。</p></div>
          <div className="scanner-actions">
            {onRefreshScan && (scanning
              ? <button type="button" className="button ghost" onClick={cancelScan}>取消扫描</button>
              : <button type="button" className="button primary" onClick={() => void handleRefreshScan()} disabled={!isConfigValid}>手动刷新扫描</button>)}
            <button type="button" className="button ghost" onClick={() => fileRef.current?.click()}>加载快照 JSON</button>
            <button type="button" className="button primary" onClick={addMatched} disabled={!isConfigValid || summary?.match === 0 || snapshotStale}>加入匹配基金</button>
            <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={(e) => void handleFile(e.target.files?.[0])} />
          </div>
        </div>
        {notice && <p className="scanner-notice">{notice}</p>}
        {snapshotStale && snapshot && <p className="scanner-notice" role="status" data-testid="scanner-stale">上次成功扫描结果已过期，仅保留查看；请重新刷新后再加入基金。</p>}
        {scanProgress && <p className="scanner-notice" role="status">{scanning ? '扫描进度' : '上次扫描'}：{scanProgress.completed}/{scanProgress.total || '…'}，失败 {scanProgress.failed}{typeof scanProgress.cacheHits === 'number' && <>，缓存命中 {scanProgress.cacheHits}、未命中 {scanProgress.cacheMisses ?? 0}、缓存异常 {scanProgress.cacheErrors ?? 0}</>}</p>}
        {snapshot?.rows.some((row) => row.issues.length > 0) && (
          <section className="scanner-issues" aria-label="扫描失败和数据异常标的">
            <h3>失败 / 数据异常标的</h3>
            <ul>
              {snapshot.rows.filter((row) => row.issues.length > 0).map((row) => (
                <li key={`${row.exchange}:${row.code}`}>
                  <strong>{row.code} · {row.name}</strong>
                  <span>：{row.issues.join('；')}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {!snapshot && <p className="scanner-empty">{onRefreshScan ? '尚未扫描。点击“手动刷新扫描”获取当前 ETF 行情。' : '尚未加载快照。用 scripts/etf-screener 生成 confirmed JSON 后在此加载。'}</p>}
        {snapshot && (<>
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
            (() => {
              const rowEv = new Map(searched.map(({ row, ev }) => [`${row.exchange}:${row.code}`, { row, ev }]));
              return (
                <div className="table-scroll scanner-groups" data-testid="grouped">
                  {groupedView.groups.map((g) => (
                    <section className="scanner-group" key={`${g.indexProvider}|${g.indexCode}|${g.returnType}|${g.currency}|${g.fxHedged}`}>
                      <h3>{g.rows[0]?.benchmark?.indexName ?? g.indexCode} <small>{g.indexProvider} · {g.indexCode} · {g.returnType} · {g.currency}{g.fxHedged ? ' · 汇率对冲' : ''}</small></h3>
                      <table className="scanner-table">
                        {tableHead}
                        <tbody>{g.rows.map((row) => rowEv.get(`${row.exchange}:${row.code}`)).filter(Boolean).map((f) => renderRow(f!))}</tbody>
                      </table>
                    </section>
                  ))}
                  {groupedView.unresolved.length > 0 && (
                    <section className="scanner-group scanner-group-unresolved">
                      <h3>指数信息待核实 <small>缺失 / 冲突 / 待核验</small></h3>
                      <table className="scanner-table">
                        {tableHead}
                        <tbody>{groupedView.unresolved.map((row) => rowEv.get(`${row.exchange}:${row.code}`)).filter(Boolean).map((f) => renderRow(f!))}</tbody>
                      </table>
                    </section>
                  )}
                </div>
              );
            })()
          ) : (
            <div className="table-scroll">
              <table className="scanner-table" data-testid="results">
                {tableHead}
                <tbody>
                  {filtered.map(({ row, ev }) => renderRow({ row, ev }))}
                </tbody>
              </table>
            </div>
          )}
        </>)}
      </section>
    </div>
  );
}
