import { useEffect, useMemo, useRef, useState } from 'react';
import type { Fund } from '../types';
import type { EtfScanSnapshot, FilterConfig, Operand, PeriodKey, Rule } from './types';
import { validateFilterConfig, type OverallVerdict, type PeriodVerdict } from './filter';
import { evaluateEtfRowWithStrategyPipeline } from './etf-strategy-adapter';
import { migrateFilterConfig } from './migration';
import { groupByIndex } from './group-by-index';
import { DEFAULT_MIN_BARS, emptyFilterConfig } from './presets';
import { loadScannerFilterConfig, saveScannerFilterConfig } from '../storage';
import { knownMarketFundKeys, dedupKey } from './import-plan';
import { compileHistogramChange, identifyHistogramChange, type HistogramChangeKind } from './histogram-change';
import type { OfficialUniverseReconciliation } from './official-universe-reconciliation';

const PERIOD_LABEL: Record<PeriodKey, string> = { monthly: '月线', weekly: '周线', daily: '日线' };
const INSTRUMENT_STATUS_LABEL: Record<import('./types').EtfScanRow['instrumentStatus'], string> = {
  active: '在市',
  suspended: '停牌',
  delisted: '已退市',
  stale: '状态过期',
  unknown: '未知（待核验）',
};
function emptyCompareRule(): Rule {
  return { kind: 'compare', left: { kind: 'metric', metric: 'dif', lagBars: 0 }, op: 'gt', right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' } };
}

type SimpleCondition =
  | 'dif-positive' | 'dif-zero' | 'dif-negative'
  | 'dif-above-dea' | 'dif-equal-dea' | 'dif-below-dea'
  | 'golden-cross' | 'death-cross'
  | 'histogram-rising' | 'histogram-falling' | 'histogram-unchanged'
  | 'histogram-expanding' | 'histogram-contracting' | 'histogram-length-unchanged'
  | 'legacy';

const SIMPLE_LABEL: Record<SimpleCondition, string> = {
  'dif-positive': 'DIF 在零轴上方', 'dif-zero': 'DIF 等于零轴', 'dif-negative': 'DIF 在零轴下方',
  'dif-above-dea': 'DIF 大于 DEA', 'dif-equal-dea': 'DIF 等于 DEA', 'dif-below-dea': 'DIF 小于 DEA',
  'golden-cross': '本根发生金叉', 'death-cross': '本根发生死叉',
  'histogram-rising': '柱体数值上升', 'histogram-falling': '柱体数值下降', 'histogram-unchanged': '柱体数值基本不变',
  'histogram-expanding': '柱体绝对长度扩张', 'histogram-contracting': '柱体绝对长度收缩', 'histogram-length-unchanged': '柱体绝对长度基本不变',
  legacy: '旧条件（保留原规则，需重新选择）',
};

const HISTOGRAM_KIND_BY_CONDITION: Partial<Record<SimpleCondition, HistogramChangeKind>> = {
  'histogram-rising': 'value-rising',
  'histogram-falling': 'value-falling',
  'histogram-unchanged': 'value-unchanged',
  'histogram-expanding': 'length-expanding',
  'histogram-contracting': 'length-contracting',
  'histogram-length-unchanged': 'length-unchanged',
};

const CONDITION_BY_HISTOGRAM_KIND: Record<HistogramChangeKind, SimpleCondition> = {
  'value-rising': 'histogram-rising',
  'value-falling': 'histogram-falling',
  'value-unchanged': 'histogram-unchanged',
  'length-expanding': 'histogram-expanding',
  'length-contracting': 'histogram-contracting',
  'length-unchanged': 'histogram-length-unchanged',
};


function simpleConditionFor(rule: Rule): SimpleCondition {
  if (rule.kind === 'cross') return rule.metric === 'histogram' && rule.withinBars === 1 ? (rule.direction === 'up' ? 'golden-cross' : 'death-cross') : 'legacy';
  const { left, op, right } = rule;
  if (left.kind !== 'metric' || left.lagBars !== 0) return 'legacy';
  if (right.kind === 'constant' && right.value === 0 && left.metric === 'dif' && !left.transform) return op === 'gt' ? 'dif-positive' : op === 'eq' ? 'dif-zero' : op === 'lt' ? 'dif-negative' : 'legacy';
  if (right.kind === 'metric' && right.lagBars === 0 && left.metric === 'dif' && right.metric === 'dea' && !left.transform && !right.transform) return op === 'gt' ? 'dif-above-dea' : op === 'eq' ? 'dif-equal-dea' : op === 'lt' ? 'dif-below-dea' : 'legacy';
  const histogramGroup = identifyHistogramChange([rule], 0);
  return histogramGroup ? CONDITION_BY_HISTOGRAM_KIND[histogramGroup.kind] : 'legacy';
}

function ruleForSimpleCondition(value: SimpleCondition): Rule {
  const metric = (name: 'dif' | 'dea', lagBars: 0): Operand => ({ kind: 'metric', metric: name, lagBars });
  const zero: Operand = { kind: 'constant', value: 0, unit: 'canonical-price-difference' };
  switch (value) {
    case 'dif-positive': return { kind: 'compare', left: metric('dif', 0), op: 'gt', right: zero };
    case 'dif-zero': return { kind: 'compare', left: metric('dif', 0), op: 'eq', right: zero };
    case 'dif-negative': return { kind: 'compare', left: metric('dif', 0), op: 'lt', right: zero };
    case 'dif-above-dea': return { kind: 'compare', left: metric('dif', 0), op: 'gt', right: metric('dea', 0) };
    case 'dif-equal-dea': return { kind: 'compare', left: metric('dif', 0), op: 'eq', right: metric('dea', 0) };
    case 'dif-below-dea': return { kind: 'compare', left: metric('dif', 0), op: 'lt', right: metric('dea', 0) };
    case 'golden-cross': return { kind: 'cross', metric: 'histogram', direction: 'up', withinBars: 1 };
    case 'death-cross': return { kind: 'cross', metric: 'histogram', direction: 'down', withinBars: 1 };
    case 'legacy': return emptyCompareRule();
    default: return emptyCompareRule();
  }
}

function rulesForSimpleCondition(value: SimpleCondition, count = 1): Rule[] {
  const histogramKind = HISTOGRAM_KIND_BY_CONDITION[value];
  return histogramKind ? compileHistogramChange(histogramKind, count) : [ruleForSimpleCondition(value)];
}

interface RuleGroup {
  startIndex: number;
  ruleCount: number;
  rules: Rule[];
}

function groupRuleRows(rules: Rule[]): RuleGroup[] {
  const groups: RuleGroup[] = [];
  let index = 0;
  while (index < rules.length) {
    const histogramGroup = identifyHistogramChange(rules, index);
    const ruleCount = histogramGroup?.count ?? 1;
    groups.push({ startIndex: index, ruleCount, rules: rules.slice(index, index + ruleCount) });
    index += ruleCount;
  }
  return groups;
}

function RuleEditor({ rules, onChange, onRemove }: { rules: Rule[]; onChange: (rules: Rule[]) => void; onRemove: () => void }) {
  const histogramGroup = identifyHistogramChange(rules, 0);
  const selected = histogramGroup ? CONDITION_BY_HISTOGRAM_KIND[histogramGroup.kind] : simpleConditionFor(rules[0]);
  const count = histogramGroup?.count ?? 1;
  const histogramKind = HISTOGRAM_KIND_BY_CONDITION[selected];
  return (
    <div className="scanner-rule">
      <select aria-label="MACD 筛选条件" value={selected} onChange={(e) => onChange(rulesForSimpleCondition(e.target.value as SimpleCondition, count))}>
        {(Object.keys(SIMPLE_LABEL) as SimpleCondition[]).map((key) => <option key={key} value={key} disabled={key === 'legacy' && selected !== 'legacy'}>{SIMPLE_LABEL[key]}</option>)}
      </select>
      {selected === 'legacy' && <span className="scanner-rule-summary">旧条件仍按原规则执行；选择新条件后才会替换。</span>}
      {histogramKind && (
        <label className="scanner-rule-count">
          连续变化次数
          <select aria-label="连续变化次数" value={String(count)} onChange={(e) => onChange(compileHistogramChange(histogramKind, Number(e.target.value)))}>
            {[1, 2, 3, 4, 5].map((value) => <option key={value} value={value}>{value} 次</option>)}
          </select>
        </label>
      )}
      <button type="button" className="text-button" onClick={onRemove}>删除</button>
    </div>
  );
}
function parseSnapshot(text: string): EtfScanSnapshot {
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || !Array.isArray(value.rows)) throw new Error('文件不是有效的扫描快照（缺少 rows 数组）');
  return value as EtfScanSnapshot;
}

export interface ScannerProviderDiagnostic {
  firstRoundAssigned: number;
  firstRoundValid: number;
  firstRoundSufficient: number;
  attempts: number;
  nonEmptyResponses: number;
  emptyResponses: number;
  timeoutErrors: number;
  transportErrors: number;
  invalidResponses: number;
  otherErrors: number;
  overlapRejected: number;
  probePersisted: number;
  checkpointWriteFailures: number;
  cooldownHits: number;
}
export interface ScannerProgress {
  completed: number;
  total: number;
  failed: number;
  cacheHits?: number;
  cacheMisses?: number;
  cacheErrors?: number;
  providerDiagnostics?: Record<'东方财富' | 'BaoStock' | '腾讯行情', ScannerProviderDiagnostic>;
}


export default function ScannerPage({ funds, onAddFunds, onRefreshScan, onRefreshOfficialUniverse }: {
  funds: Fund[];
  onAddFunds: (rows: import('./types').EtfScanRow[]) => void;
  onRefreshScan?: (signal: AbortSignal, onProgress: (progress: ScannerProgress) => void, config: FilterConfig) => Promise<EtfScanSnapshot>;
  onRefreshOfficialUniverse?: (signal: AbortSignal) => Promise<OfficialUniverseReconciliation>;
}) {
  const [config, setConfig] = useState<FilterConfig>(emptyFilterConfig());
  const [snapshot, setSnapshot] = useState<EtfScanSnapshot | null>(null);
  const [snapshotStale, setSnapshotStale] = useState(false);
  const [search, setSearch] = useState('');
  const [overallFilter, setOverallFilter] = useState<'all' | OverallVerdict>('all');
  const [viewMode, setViewMode] = useState<'flat' | 'grouped'>('flat');
  const [notice, setNotice] = useState('');
  const [needsAndConfirmation, setNeedsAndConfirmation] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const scanControllerRef = useRef<AbortController | null>(null);
  const officialControllerRef = useRef<AbortController | null>(null);
  const [officialChecking, setOfficialChecking] = useState(false);
  const [officialStatus, setOfficialStatus] = useState('');
  const [officialResult, setOfficialResult] = useState<OfficialUniverseReconciliation | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<ScannerProgress | null>(null);

  useEffect(() => {
    loadScannerFilterConfig()
      .then((stored: unknown) => {
        if (!stored || typeof stored !== 'object') return;
        const migrated = migrateFilterConfig(stored);
        if (migrated.ok) { setConfig(migrated.config); const needsConfirm = migrated.config.periodCombine !== 'and' || migrated.config.monthly.combine !== 'and' || migrated.config.weekly.combine !== 'and' || migrated.config.daily.combine !== 'and'; if (needsConfirm) { setNeedsAndConfirmation(true); setNotice('检测到旧配置使用 OR。为遵守固定 AND 规则，请确认转换；确认前不会执行筛选。'); } }
      })
      .catch(() => undefined);
  }, []);

  const updateConfig = (next: FilterConfig) => { const fixed = { ...next, periodCombine: 'and' as const, monthly: { ...next.monthly, combine: 'and' as const }, weekly: { ...next.weekly, combine: 'and' as const }, daily: { ...next.daily, combine: 'and' as const } }; setConfig(fixed); setNeedsAndConfirmation(false); void saveScannerFilterConfig(fixed); setNotice(''); };

  const configErrors = useMemo(() => [...validateFilterConfig(config), ...(needsAndConfirmation ? ['旧配置的 OR 组合尚未确认转换为 AND'] : [])], [config, needsAndConfirmation]);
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

  const ATTRIBUTE_LABEL: Record<'passive' | 'enhanced' | 'leveraged' | 'inverse' | 'other' | 'unknown', string> = {
    passive: '被动', enhanced: '增强', leveraged: '杠杆', inverse: '反向', other: '其它', unknown: '未核实',
  };
  const REPLICATION_LABEL: Record<'full' | 'sampling' | 'synthetic' | 'other' | 'unknown', string> = {
    full: '完全复制', sampling: '抽样复制', synthetic: '合成复制', other: '其它', unknown: '未核实',
  };
  /** 缺失 / unknown 一律显示"未核实"，不得按名称或代码前缀推断。 */
  const attributeText = (value: string | undefined, labels: Record<string, string>): string =>
    value && value !== 'unknown' && labels[value] ? labels[value] : '未核实';

  const renderRow = ({ row, ev, showProductAttributes }: {
    row: import('./types').EtfScanRow;
    ev: { overall: OverallVerdict; periods: Record<PeriodKey, PeriodVerdict> };
    /** 仅分组视图展示逐只产品属性；平铺列表列结构保持不变。 */
    showProductAttributes?: boolean;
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
        {showProductAttributes && (
          <>
            <td data-testid="grouped-strategy-type">{attributeText(row.benchmark?.strategyType, ATTRIBUTE_LABEL)}</td>
            <td data-testid="grouped-replication-method">{attributeText(row.benchmark?.replicationMethod, REPLICATION_LABEL)}</td>
          </>
        )}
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

  /** 分组视图逐只展示产品属性；平铺列表列结构与行为保持不变。 */
  const groupedTableHead = (
    <thead><tr><th>代码</th><th>名称</th><th>证券状态</th><th>问题原因</th><th>判断</th><th>月线</th><th>周线</th><th>日线</th><th>DIF/DEA</th><th>barCount</th><th>来源</th><th>策略类型</th><th>复制方式</th><th>操作</th></tr></thead>
  );

  const setPeriod = (period: PeriodKey, patch: Partial<FilterConfig[PeriodKey]>) => updateConfig({ ...config, [period]: { ...config[period], ...patch, ...(patch.enabled === true && config[period].minBars < 35 ? { minBars: DEFAULT_MIN_BARS[period] } : {}) } });
  const addRule = (period: PeriodKey) => setPeriod(period, { rules: [...config[period].rules, emptyCompareRule()] });
  const patchRuleGroup = (period: PeriodKey, startIndex: number, ruleCount: number, nextRules: Rule[]) => {
    const rules = config[period].rules;
    setPeriod(period, { rules: [...rules.slice(0, startIndex), ...nextRules, ...rules.slice(startIndex + ruleCount)] });
  };
  const removeRuleGroup = (period: PeriodKey, startIndex: number, ruleCount: number) => {
    const rules = config[period].rules;
    setPeriod(period, { rules: [...rules.slice(0, startIndex), ...rules.slice(startIndex + ruleCount)] });
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const snap = parseSnapshot(await file.text());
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
      const next = await onRefreshScan(controller.signal, setScanProgress, config);
      if (!controller.signal.aborted) {
        setSnapshot(next);
        setSnapshotStale(false);
        setNotice(`扫描完成：${next.rows.length} 只 ETF（asOf ${next.asOf}）`);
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

  const handleOfficialUniverseCheck = async () => {
    if (!onRefreshOfficialUniverse || officialChecking) return;
    const controller = new AbortController();
    officialControllerRef.current = controller;
    setOfficialChecking(true);
    setOfficialResult(null);
    setOfficialStatus('正在请求上交所、深交所官方 ETF 名单和东方财富 ETF 列表…');
    try {
      const result = await onRefreshOfficialUniverse(controller.signal);
      if (!controller.signal.aborted) {
        setOfficialResult(result);
        setOfficialStatus(`来源对照完成：SSE ${result.official.sse.total} 条；SZSE ${result.official.szse.total} 条；东方财富 ${result.eastmoney.total} 条；共同代码 ${result.commonCount}；官方独有 ${result.officialOnly.length}；东方财富独有 ${result.eastmoneyOnly.length}；官方重复代码 ${result.duplicateOfficialCodes.length}；跨所重复代码 ${result.crossExchangeDuplicateCodes.length}。此结果仅作来源差异核验，不代表证券在市状态，也未改变当前扫描池。`);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setOfficialResult(null);
        setOfficialStatus(`官方名单 / 东方财富来源对照失败：${error instanceof Error ? error.message : String(error)}；当前扫描池未改变。`);
      }
    } finally {
      if (officialControllerRef.current === controller) officialControllerRef.current = null;
      setOfficialChecking(false);
      if (controller.signal.aborted) setOfficialStatus('官方名单核验已取消；当前扫描池未改变。');
    }
  };

  useEffect(() => () => {
    scanControllerRef.current?.abort();
    officialControllerRef.current?.abort();
  }, []);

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
        <div className="section-title-row"><div><h2>筛选条件</h2><p>月线、周线、日线分别设置；启用的周期和条件均须同时满足。改变条件只重新计算，不重新抓取行情。</p></div>
          </div>
        {!isConfigValid && <p className="scanner-config-error">配置无效：{configErrors.join('；')}</p>}
        {needsAndConfirmation && <button type="button" className="button primary" onClick={() => updateConfig(config)}>确认将旧配置统一为 AND</button>}
        <div className="scanner-config-actions">
          <button type="button" className="button ghost" onClick={() => updateConfig(emptyFilterConfig())}>清空配置</button>
        </div>
        <div className="scanner-periods">
          {(['monthly', 'weekly', 'daily'] as PeriodKey[]).map((period) => (
            <div className="scanner-period" key={period}>
              <label className="scanner-period-head">
                <input type="checkbox" checked={config[period].enabled} onChange={(e) => setPeriod(period, { enabled: e.target.checked })} />
                <strong>{PERIOD_LABEL[period]}</strong>
                <span className="scanner-minbars-label">历史数据门槛由系统检查</span>
              </label>
              <div className="scanner-rules" data-testid={`rules-${period}`}>
                {groupRuleRows(config[period].rules).map((group) => (
                  <RuleEditor
                    key={group.startIndex}
                    rules={group.rules}
                    onChange={(nextRules) => patchRuleGroup(period, group.startIndex, group.ruleCount, nextRules)}
                    onRemove={() => removeRuleGroup(period, group.startIndex, group.ruleCount)}
                  />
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
            {onRefreshOfficialUniverse && (officialChecking
              ? <button type="button" className="button ghost" onClick={() => officialControllerRef.current?.abort()}>取消官方名单核验</button>
              : <button type="button" className="button ghost" onClick={() => void handleOfficialUniverseCheck()}>核验交易所官方名单</button>)}
            <button type="button" className="button ghost" onClick={() => fileRef.current?.click()}>加载快照 JSON</button>
            <button type="button" className="button primary" onClick={addMatched} disabled={!isConfigValid || summary?.match === 0 || snapshotStale}>加入匹配基金</button>
            <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={(e) => void handleFile(e.target.files?.[0])} />
          </div>
        </div>
        {notice && <p className="scanner-notice">{notice}</p>}
        {officialStatus && <p className="scanner-notice" role="status" data-testid="official-universe-status">{officialStatus}</p>}
        {officialResult && (
          <section className="scanner-issues" aria-label="官方名单与东方财富代码差异" data-testid="official-universe-diff">
            <p>官方名单整体抓取完成时间：{officialResult.official.fetchedAt}。</p>
            <p>
              SSE 请求开始时间：{officialResult.official.sse.requestedAt}；SSE 源端快照日期：{officialResult.official.sse.snapshotDate ?? '未提供'}；记录：{officialResult.official.sse.total} 条；分页：{officialResult.official.sse.pageSize} 条/页 × {officialResult.official.sse.pageCount} 页。
            </p>
            <p>
              SZSE 请求开始时间：{officialResult.official.szse.requestedAt}；SZSE 源端快照日期：{officialResult.official.szse.snapshotDate ?? '未提供'}；记录：{officialResult.official.szse.total} 条；分页：{officialResult.official.szse.pageSize} 条/页 × {officialResult.official.szse.pageCount} 页。
            </p>
            <p>
              东方财富请求开始时间：{officialResult.eastmoney.requestedAt}；东方财富抓取完成时间：{officialResult.eastmoney.fetchedAt}；东方财富源端快照日期：{officialResult.eastmoney.snapshotDate ?? '未提供'}；记录：{officialResult.eastmoney.total} 条；分页：{officialResult.eastmoney.pageSize} 条/页 × {officialResult.eastmoney.pageCount} 页；接口：{officialResult.eastmoney.endpoint}。不同来源的请求和快照时间不完全同步。
            </p>
            {officialResult.officialOnly.length > 0 && (
              <details>
                <summary>官方名单独有代码（{officialResult.officialOnly.length}）</summary>
                <ul>{officialResult.officialOnly.map((row) => <li key={row.exchange + ':' + row.code}>{row.code} · {row.name} · {row.exchange}</li>)}</ul>
              </details>
            )}
            {officialResult.eastmoneyOnly.length > 0 && (
              <details>
                <summary>东方财富独有代码（{officialResult.eastmoneyOnly.length}）</summary>
                <ul>{officialResult.eastmoneyOnly.map((row) => <li key={row.exchange + ':' + row.code}>{row.code} · {row.name} · {row.exchange}</li>)}</ul>
              </details>
            )}
            {officialResult.duplicateOfficialCodes.length > 0 && <p>官方列表重复代码：{officialResult.duplicateOfficialCodes.join('、')}</p>}
            {officialResult.duplicateEastmoneyCodes.length > 0 && <p>东方财富重复代码：{officialResult.duplicateEastmoneyCodes.join('、')}</p>}
            {officialResult.crossExchangeDuplicateCodes.length > 0 && <p>跨交易所重复代码：{officialResult.crossExchangeDuplicateCodes.join('、')}</p>}
            <p>该差异报告只展示来源差异；不将官方名单成员资格解释为 active，不修改当前扫描池，也不触发扫描。</p>
          </section>
        )}
        {snapshotStale && snapshot && <p className="scanner-notice" role="status" data-testid="scanner-stale">上次成功扫描结果已过期，仅保留查看；请重新刷新后再加入基金。</p>}
        {scanProgress && <p className="scanner-notice" role="status">{scanning ? '扫描进度' : '上次扫描'}：{scanProgress.completed}/{scanProgress.total || '…'}，失败 {scanProgress.failed}{typeof scanProgress.cacheHits === 'number' && <>，缓存命中 {scanProgress.cacheHits}、未命中 {scanProgress.cacheMisses ?? 0}、缓存异常 {scanProgress.cacheErrors ?? 0}</>}</p>}
        {scanProgress?.providerDiagnostics && <details className="scanner-notice" data-testid="provider-history-diagnostics">
          <summary>历史数据源诊断</summary>
          <ul>
            {(['东方财富', 'BaoStock', '腾讯行情'] as const).map((provider) => {
              const item = scanProgress.providerDiagnostics![provider];
              return <li key={provider}>
                {provider}：首轮冷标的分配 / 有效 / 深度满足 {item.firstRoundAssigned} / {item.firstRoundValid} / {item.firstRoundSufficient}；
                尝试 {item.attempts}，非空响应 {item.nonEmptyResponses}，空响应 {item.emptyResponses}，
                超时 {item.timeoutErrors}，传输错误 {item.transportErrors}，无效响应 {item.invalidResponses}，
                其他错误 {item.otherErrors}，重叠拒绝 {item.overlapRejected}，
                探测持久化 {item.probePersisted}，持久化失败 {item.checkpointWriteFailures}，冷却命中 {item.cooldownHits}
              </li>;
            })}
          </ul>
        </details>}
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
                    <section className="scanner-group" key={`${g.indexProvider}|${g.indexCode}|${g.indexMethodologyVersion}|${g.returnType}|${g.currency}|${g.fxHedged}`}>
                      <h3>{g.rows[0]?.benchmark?.indexName ?? g.indexCode} <small>{g.indexProvider} · {g.indexCode} · 方法版本 {g.indexMethodologyVersion} · {g.returnType} · {g.currency}{g.fxHedged ? ' · 汇率对冲' : ''}</small></h3>
                      <table className="scanner-table">
                        {groupedTableHead}
                        <tbody>{g.rows.map((row) => rowEv.get(`${row.exchange}:${row.code}`)).filter(Boolean).map((f) => renderRow({ ...f!, showProductAttributes: true }))}</tbody>
                      </table>
                    </section>
                  ))}
                  {groupedView.unresolved.length > 0 && (
                    <section className="scanner-group scanner-group-unresolved">
                      <h3>指数信息待核实 <small>缺失 / 冲突 / 待核验</small></h3>
                      <table className="scanner-table">
                        {groupedTableHead}
                        <tbody>{groupedView.unresolved.map((row) => rowEv.get(`${row.exchange}:${row.code}`)).filter(Boolean).map((f) => renderRow({ ...f!, showProductAttributes: true }))}</tbody>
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
