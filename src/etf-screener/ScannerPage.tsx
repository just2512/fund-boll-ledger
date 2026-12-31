import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { Fund } from '../types';
import type { ApprovedStrategyId, EtfScanSnapshot, FilterConfig, Operand, PeriodKey, Rule } from './types';
import { APPROVED_STRATEGY_IDS } from './types';
import { validateFilterConfig, type OverallVerdict, type PeriodVerdict } from './filter';
import { APPROVED_ETF_STRATEGY_DEFINITIONS } from './etf-production-strategies';
import { ScanResultDetails } from './ScanResultDetails';
import { evaluateEtfRowWithStrategyPipeline } from './etf-strategy-adapter';
import { migrateFilterConfig } from './migration';
import { groupByIndex } from './group-by-index';
import { DEFAULT_MIN_BARS, emptyFilterConfig } from './presets';
import { MIN_MACD_BARS } from '../macd';
import { loadScannerFilterConfig, saveScannerFilterConfig } from '../storage';
import { knownMarketFundKeys, dedupKey } from './import-plan';
import { compileHistogramChange, identifyHistogramChange, type HistogramChangeKind } from './histogram-change';
import type { OfficialUniverseReconciliation } from './official-universe-reconciliation';
import {
  canStartConfirmedRefresh,
  canStartManualPreview,
  previewWriteBlocked,
  resolvePreviewDisplaySnapshot,
  runManualIntradayPreview,
} from './preview-runtime';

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

type ConfigLoadStatus = 'loading' | 'ready' | 'or-pending' | 'migration-failed' | 'corrupted' | 'read-failed';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateStoredOperandShape(value: unknown): string | undefined {
  if (!isPlainRecord(value)) return '操作数必须为对象';
  if (value.kind === 'constant') {
    if (typeof value.value !== 'number' || !Number.isFinite(value.value)) return '常量必须为有限数';
    if (value.unit !== 'canonical-price-difference') return '常量单位无效';
    return undefined;
  }
  if (value.kind === 'metric') {
    if (!['dif', 'dea', 'histogram'].includes(String(value.metric))) return '指标无效';
    if (typeof value.lagBars !== 'number' || !Number.isInteger(value.lagBars) || value.lagBars < 0 || value.lagBars > 5) {
      return 'lagBars 必须为 0 到 5 的整数';
    }
    if (value.transform !== undefined && value.transform !== 'identity' && value.transform !== 'abs') {
      return 'transform 必须为 identity 或 abs';
    }
    return undefined;
  }
  return 'kind 必须为 metric 或 constant';
}

function validateStoredRuleShape(value: unknown): string | undefined {
  if (!isPlainRecord(value)) return '规则必须为对象';
  if (value.kind === 'compare') {
    if (!['gt', 'gte', 'eq', 'lte', 'lt'].includes(String(value.op))) return '比较符无效';
    const leftError = validateStoredOperandShape(value.left);
    if (leftError) return `左操作数：${leftError}`;
    const rightError = validateStoredOperandShape(value.right);
    if (rightError) return `右操作数：${rightError}`;
    return undefined;
  }
  if (value.kind === 'cross') {
    if (value.metric !== 'dif' && value.metric !== 'histogram') return 'cross 指标必须为 dif 或 histogram';
    if (value.direction !== 'up' && value.direction !== 'down') return 'cross direction 必须为 up 或 down';
    if (typeof value.withinBars !== 'number' || !Number.isInteger(value.withinBars) || value.withinBars < 1 || value.withinBars > 5) {
      return 'cross withinBars 必须为 1 到 5 的整数';
    }
    return undefined;
  }
  return 'kind 必须为 compare 或 cross';
}

/** 存储配置的严格结构校验：字段类型、枚举、规则形状。语义不完整（如未启用周期）留给正常编辑流程处理。 */
function validateStoredV2Config(value: Record<string, unknown>): string[] {
  const errors: string[] = [];
  if (value.schemaVersion !== 2) errors.push('schemaVersion 必须为 2');
  if (value.periodCombine !== 'and' && value.periodCombine !== 'or') errors.push('periodCombine 必须为 and 或 or');

  const tolerance = isPlainRecord(value.tolerance) ? value.tolerance : undefined;
  if (!tolerance) {
    errors.push('tolerance 必须为对象');
  } else {
    if (tolerance.mode !== 'relative-to-close') errors.push('容差模式必须为 relative-to-close');
    if (typeof tolerance.version !== 'string' || tolerance.version.trim().length === 0) errors.push('容差版本必须为非空字符串');
    if (typeof tolerance.value !== 'number' || !Number.isFinite(tolerance.value) || tolerance.value < 0) {
      errors.push('容差值必须为非负的有限数');
    }
  }

  if (value.strategies !== undefined) {
    if (!Array.isArray(value.strategies)) {
      errors.push('strategies 必须为数组');
    } else {
      const seen = new Set<string>();
      for (const strategy of value.strategies) {
        if (typeof strategy !== 'string' || !(APPROVED_STRATEGY_IDS as readonly string[]).includes(strategy)) {
          errors.push('策略无效');
          continue;
        }
        if (seen.has(strategy)) errors.push('策略不得重复');
        seen.add(strategy);
      }
    }
  }

  for (const key of ['monthly', 'weekly', 'daily'] as const) {
    const condition = isPlainRecord(value[key]) ? value[key] : undefined;
    if (!condition) {
      errors.push(`${key} 必须为对象`);
      continue;
    }
    if (typeof condition.enabled !== 'boolean') errors.push(`${key}.enabled 必须为布尔值`);
    if (condition.combine !== 'and' && condition.combine !== 'or') errors.push(`${key}.combine 必须为 and 或 or`);
    if (typeof condition.minBars !== 'number' || !Number.isInteger(condition.minBars) || condition.minBars < 0) {
      errors.push(`${key}.minBars 必须为非负整数`);
    } else if (condition.enabled === true && condition.minBars < MIN_MACD_BARS) {
      errors.push(`${key}.minBars 不得低于公式最低 ${MIN_MACD_BARS} 根`);
    }
    if (!Array.isArray(condition.rules)) {
      errors.push(`${key}.rules 必须为数组`);
      continue;
    }
    condition.rules.forEach((rule, index) => {
      const reason = validateStoredRuleShape(rule);
      if (reason) errors.push(`${key} 第 ${index + 1} 条规则无效：${reason}`);
    });
  }
  return errors;
}

function hasLegacyOrCombine(config: FilterConfig): boolean {
  return config.periodCombine !== 'and' || config.monthly.combine !== 'and' || config.weekly.combine !== 'and' || config.daily.combine !== 'and';
}

function normalizeConfigToAnd(config: FilterConfig): FilterConfig {
  return {
    ...config,
    periodCombine: 'and',
    monthly: { ...config.monthly, combine: 'and' },
    weekly: { ...config.weekly, combine: 'and' },
    daily: { ...config.daily, combine: 'and' },
  };
}

type StoredConfigResolution =
  | { status: 'ready'; config: FilterConfig }
  | { status: 'or-pending'; config: FilterConfig }
  | { status: 'migration-failed'; error: string }
  | { status: 'corrupted'; error: string };

function resolveStoredConfig(stored: unknown): StoredConfigResolution {
  if (stored === undefined) return { status: 'ready', config: emptyFilterConfig() };
  if (!isPlainRecord(stored)) return { status: 'corrupted', error: '配置不是对象' };
  if (stored.schemaVersion === 1) {
    const migrated = migrateFilterConfig(stored);
    if (!migrated.ok) return { status: 'migration-failed', error: migrated.error };
    const shapeErrors = validateStoredV2Config(migrated.config as unknown as Record<string, unknown>);
    if (shapeErrors.length > 0) return { status: 'migration-failed', error: `迁移结果结构无效：${shapeErrors.join('；')}` };
    return hasLegacyOrCombine(migrated.config) ? { status: 'or-pending', config: migrated.config } : { status: 'ready', config: migrated.config };
  }
  if (stored.schemaVersion === 2) {
    const shapeErrors = validateStoredV2Config(stored);
    if (shapeErrors.length > 0) return { status: 'corrupted', error: shapeErrors.join('；') };
    const config = stored as unknown as FilterConfig;
    return hasLegacyOrCombine(config) ? { status: 'or-pending', config } : { status: 'ready', config };
  }
  return { status: 'corrupted', error: `未知或不支持的 schemaVersion：${String(stored.schemaVersion)}` };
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

function RuleEditor({ rules, onChange, onRemove, disabled = false }: { rules: Rule[]; onChange: (rules: Rule[]) => void; onRemove: () => void; disabled?: boolean }) {
  const histogramGroup = identifyHistogramChange(rules, 0);
  const selected = histogramGroup ? CONDITION_BY_HISTOGRAM_KIND[histogramGroup.kind] : simpleConditionFor(rules[0]);
  const count = histogramGroup?.count ?? 1;
  const histogramKind = HISTOGRAM_KIND_BY_CONDITION[selected];
  return (
    <div className="scanner-rule">
      <select aria-label="MACD 筛选条件" value={selected} disabled={disabled} onChange={(e) => onChange(rulesForSimpleCondition(e.target.value as SimpleCondition, count))}>
        {(Object.keys(SIMPLE_LABEL) as SimpleCondition[]).map((key) => <option key={key} value={key} disabled={key === 'legacy' && selected !== 'legacy'}>{SIMPLE_LABEL[key]}</option>)}
      </select>
      {selected === 'legacy' && <span className="scanner-rule-summary">旧条件仍按原规则执行；选择新条件后才会替换。</span>}
      {histogramKind && (
        <label className="scanner-rule-count">
          连续变化次数
          <select aria-label="连续变化次数" value={String(count)} disabled={disabled} onChange={(e) => onChange(compileHistogramChange(histogramKind, Number(e.target.value)))}>
            {[1, 2, 3, 4, 5].map((value) => <option key={value} value={value}>{value} 次</option>)}
          </select>
        </label>
      )}
      <button type="button" className="text-button" disabled={disabled} onClick={onRemove}>删除</button>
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
  const [loadStatus, setLoadStatus] = useState<ConfigLoadStatus>('loading');
  const [loadError, setLoadError] = useState('');
  const [configSaveError, setConfigSaveError] = useState('');
  const [configSaving, setConfigSaving] = useState(false);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const lastPersistedConfigRef = useRef<FilterConfig>(emptyFilterConfig());
  const saveSeqRef = useRef(0);
  const [snapshot, setSnapshot] = useState<EtfScanSnapshot | null>(null);
  const [snapshotStale, setSnapshotStale] = useState(false);
  const [previewSnapshot, setPreviewSnapshot] = useState<EtfScanSnapshot | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const previewControllerRef = useRef<AbortController | null>(null);
  const [search, setSearch] = useState('');
  const [overallFilter, setOverallFilter] = useState<'all' | OverallVerdict>('all');
  const [viewMode, setViewMode] = useState<'flat' | 'grouped'>('flat');
  const [notice, setNotice] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);
  const scanControllerRef = useRef<AbortController | null>(null);
  const officialControllerRef = useRef<AbortController | null>(null);
  const [officialChecking, setOfficialChecking] = useState(false);
  const [officialStatus, setOfficialStatus] = useState('');
  const [officialResult, setOfficialResult] = useState<OfficialUniverseReconciliation | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<ScannerProgress | null>(null);
  const [expandedRowKeys, setExpandedRowKeys] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    let cancelled = false;
    loadScannerFilterConfig()
      .then((stored: unknown) => {
        if (cancelled) return;
        const resolved = resolveStoredConfig(stored);
        if (resolved.status === 'ready' || resolved.status === 'or-pending') {
          setConfig(resolved.config);
          lastPersistedConfigRef.current = resolved.config;
        } else {
          setConfig(emptyFilterConfig());
        }
        setLoadError(resolved.status === 'migration-failed' || resolved.status === 'corrupted' ? resolved.error : '');
        setLoadStatus(resolved.status);
        setConfigSaveError('');
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setConfig(emptyFilterConfig());
        setLoadError(errorMessage(error));
        setLoadStatus('read-failed');
        setConfigSaveError('');
      });
    return () => { cancelled = true; };
  }, []);

  const enqueuePersist = (next: FilterConfig): Promise<void> => {
    const task = saveQueueRef.current.then(() => undefined, () => undefined).then(() => saveScannerFilterConfig(next));
    saveQueueRef.current = task.then(() => undefined, () => undefined);
    return task;
  };

  const updateConfig = (next: FilterConfig) => {
    if (loadStatus !== 'ready' || configSaving || hasLegacyOrCombine(next)) return;
    setConfig(next);
    setConfigSaveError('');
    setNotice('');
    const seq = ++saveSeqRef.current;
    void enqueuePersist(next).then(() => {
      lastPersistedConfigRef.current = next;
      if (seq === saveSeqRef.current) setConfigSaveError('');
    }).catch((error: unknown) => {
      if (seq === saveSeqRef.current) {
        setConfig(lastPersistedConfigRef.current);
        setConfigSaveError(`保存配置失败：${errorMessage(error)}；当前修改未写入本地，已恢复上次保存的配置。`);
      }
    });
  };

  const handleConfirmAnd = async () => {
    if (loadStatus !== 'or-pending' || configSaving) return;
    const fixed = normalizeConfigToAnd(config);
    setConfigSaving(true);
    setConfigSaveError('');
    setNotice('');
    const seq = ++saveSeqRef.current;
    try {
      await enqueuePersist(fixed);
      lastPersistedConfigRef.current = fixed;
      if (seq === saveSeqRef.current) {
        setConfig(fixed);
        setLoadError('');
        setLoadStatus('ready');
        setNotice('旧配置已统一为 AND 并保存。');
      }
    } catch (error) {
      if (seq === saveSeqRef.current) {
        setConfig(lastPersistedConfigRef.current);
        setConfigSaveError(`保存配置失败：${errorMessage(error)}；旧 OR 配置仍保留，未转换为 AND。`);
      }
    } finally {
      setConfigSaving(false);
    }
  };

  const handleClearConfig = async () => {
    if (loadStatus === 'loading' || configSaving) return;
    const empty = emptyFilterConfig();
    setConfigSaving(true);
    setConfigSaveError('');
    setNotice('');
    const seq = ++saveSeqRef.current;
    try {
      await enqueuePersist(empty);
      lastPersistedConfigRef.current = empty;
      if (seq === saveSeqRef.current) {
        setConfig(empty);
        setLoadError('');
        setLoadStatus('ready');
        setNotice('配置已清空。');
      }
    } catch (error) {
      if (seq === saveSeqRef.current) {
        setConfig(lastPersistedConfigRef.current);
        setConfigSaveError(`清空配置失败：${errorMessage(error)}；原始配置未被替换。`);
      }
    } finally {
      setConfigSaving(false);
    }
  };

  const configErrors = useMemo(() => {
    if (loadStatus === 'loading') return ['配置仍在读取中，尚未可编辑或扫描'];
    if (loadStatus === 'or-pending') return ['旧配置的 OR 组合尚未确认转换为 AND'];
    if (loadStatus === 'migration-failed') return [`旧配置迁移失败：${loadError}`];
    if (loadStatus === 'corrupted') return [`配置损坏：${loadError}`];
    if (loadStatus === 'read-failed') return [`读取筛选配置失败：${loadError}`];
    return validateFilterConfig(config);
  }, [loadStatus, loadError, config]);
  const isConfigValid = loadStatus === 'ready' && configErrors.length === 0;
  const configEditingDisabled = loadStatus !== 'ready' || configSaving;
  const requiredBars = useMemo<Record<PeriodKey, number>>(() => ({
    monthly: config.monthly.minBars,
    weekly: config.weekly.minBars,
    daily: config.daily.minBars,
  }), [config]);
  const toggleRowDetails = (key: string) => {
    setExpandedRowKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const displaySnapshot = resolvePreviewDisplaySnapshot(snapshot, previewSnapshot);
  const isPreviewMode = previewSnapshot !== null;
  const rows = displaySnapshot?.rows ?? [];

  const evaluated = useMemo(() => rows.map((row) => ({
    row,
    ev: isConfigValid
      ? evaluateEtfRowWithStrategyPipeline(row, config, displaySnapshot?.adjustment ?? 'none')
      : { overall: 'invalid_config' as OverallVerdict, periods: { monthly: 'disabled', weekly: 'disabled', daily: 'disabled' } as Record<PeriodKey, PeriodVerdict> },
  })), [rows, config, isConfigValid, displaySnapshot?.adjustment]);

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
    const addDisabled = already || previewWriteBlocked(isPreviewMode, snapshotStale);
    const rowKey = `${row.exchange}:${row.code}`;
    const detailsExpanded = expandedRowKeys.has(rowKey);
    const issueReasons = [
      ...(row.instrumentStatus === 'unknown' ? ['证券状态尚未核验'] : []),
      ...row.issues,
      ...(['monthly', 'weekly', 'daily'] as PeriodKey[])
        .flatMap((period) => row.periods[period].reason ? [`${PERIOD_LABEL[period]}：${row.periods[period].reason}`] : []),
    ];
    const issueText = [...new Set(issueReasons)].join('；');
    return (
      <Fragment key={rowKey}>
        <tr>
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
              <button type="button" className="text-button" aria-expanded={detailsExpanded} onClick={() => toggleRowDetails(rowKey)}>{detailsExpanded ? '收起详情' : '查看详情'}</button>
              <button type="button" className="text-button" disabled={addDisabled} onClick={() => {
                if (isPreviewMode) return;
                onAddFunds([row]);
                setNotice(`${row.code} 加入请求已提交；写入时会按最新账本去重，需确认的资料不会自动创建。`);
              }}>{already ? '已加入' : isPreviewMode ? '预览不可加入' : snapshotStale ? '数据过期' : '加入'}</button>
            </div>
          </td>
        </tr>
        {detailsExpanded && (
          <tr>
            <td colSpan={showProductAttributes ? 15 : 13} style={{ whiteSpace: 'normal' }}>
              <ScanResultDetails
                row={row}
                requiredBars={requiredBars}
                mode={displaySnapshot?.mode ?? 'confirmed'}
                asOf={displaySnapshot?.asOf ?? ''}
              />
            </td>
          </tr>
        )}
      </Fragment>
    );
  };

  const tableHead = (
    <thead><tr><th>代码</th><th>名称</th><th>证券状态</th><th>问题原因</th><th>判断</th><th>策略</th><th>月线</th><th>周线</th><th>日线</th><th>DIF/DEA</th><th>barCount</th><th>来源</th><th>操作</th></tr></thead>
  );

  /** 分组视图逐只展示产品属性；平铺列表列结构与行为保持不变。 */
  const groupedTableHead = (
    <thead><tr><th>代码</th><th>名称</th><th>证券状态</th><th>问题原因</th><th>判断</th><th>策略</th><th>月线</th><th>周线</th><th>日线</th><th>DIF/DEA</th><th>barCount</th><th>来源</th><th>策略类型</th><th>复制方式</th><th>操作</th></tr></thead>
  );

  const setPeriod = (period: PeriodKey, patch: Partial<FilterConfig[PeriodKey]>) => updateConfig({ ...config, [period]: { ...config[period], ...patch, ...(patch.enabled === true && config[period].minBars < 35 ? { minBars: DEFAULT_MIN_BARS[period] } : {}) } });
  const toggleStrategy = (strategyId: ApprovedStrategyId, checked: boolean) => {
    const current = config.strategies ?? [];
    const next = checked
      ? [...current.filter((id) => id !== strategyId), strategyId]
      : current.filter((id) => id !== strategyId);
    updateConfig({ ...config, strategies: next });
  };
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
      previewControllerRef.current?.abort();
      setPreviewSnapshot(null);
      setSnapshot(snap);
      setSnapshotStale(false);
      setNotice(`已加载快照：${snap.rows.length} 只 ETF（asOf ${snap.asOf}，${snap.mode === 'confirmed' ? '确认' : '预览'}模式）`);
    } catch (error) { setNotice('快照加载失败：' + (error instanceof Error ? error.message : String(error))); }
  };

  const handleRefreshScan = async () => {
    if (!onRefreshScan || scanning) return;
    if (previewing || previewSnapshot) {
      setNotice('请先退出盘中预览（或等待预览结束）再手动刷新扫描。');
      return;
    }
    if (loadStatus !== 'ready' || !isConfigValid) {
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

  const handlePreview = async () => {
    if (previewControllerRef.current || !canStartManualPreview({ previewing, scanning })) return;
    const controller = new AbortController();
    previewControllerRef.current = controller;
    setPreviewing(true);
    setNotice('正在手动刷新盘中预览（临时数据，不写入缓存或账本）…');
    try {
      const next = await runManualIntradayPreview(controller.signal);
      if (!controller.signal.aborted) {
        setPreviewSnapshot(next);
        setNotice(`盘中预览完成：${next.rows.length} 只 ETF（asOf ${next.asOf}，临时数据，未覆盖确认结果/缓存）`);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        // 预览失败必须回到原 confirmed 快照，且不得把 confirmed 标记为过期或覆盖。
        setPreviewSnapshot(null);
        setNotice(`盘中预览失败：${errorMessage(error)}；已保留原确认结果，未覆盖缓存或账本`);
      }
    } finally {
      if (previewControllerRef.current === controller) previewControllerRef.current = null;
      setPreviewing(false);
    }
  };

  const cancelPreview = () => {
    if (!previewControllerRef.current) return;
    previewControllerRef.current.abort();
    setNotice('盘中预览已取消；已保留原确认结果');
  };

  const exitPreview = () => {
    if (previewing) return;
    setPreviewSnapshot(null);
    setNotice('已退出盘中预览，恢复确认结果。');
  };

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
    previewControllerRef.current?.abort();
    officialControllerRef.current?.abort();
  }, []);

  const addMatched = () => {
    if (isPreviewMode) {
      setNotice('盘中预览为临时数据，不可加入基金；请先退出预览。');
      return;
    }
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
  const strategyName = (strategyId: string) =>
    APPROVED_ETF_STRATEGY_DEFINITIONS.find((definition) => definition.id === strategyId)?.name ?? strategyId;
  const strategyStatusLabel = (status: string) => ({ MATCH: '匹配', NO_MATCH: '不匹配', UNKNOWN: '无法判断', 'N/A': 'N/A' }[status] ?? status);
  const strategyText = (row: import('./types').EtfScanRow) => {
    if (!row.strategyResults || row.strategyResults.length === 0) return '—';
    return row.strategyResults.map((result) => `${strategyName(result.strategyId)} ${strategyStatusLabel(result.status)}`).join('；');
  };
  const strategyTitle = (row: import('./types').EtfScanRow) =>
    (row.strategyResults ?? []).map((result) => `${strategyName(result.strategyId)}: ${result.status}${result.reason ? ` (${result.reason})` : ''}`).join('；');

  return (
    <div className="scanner-page">
      <section className="panel scanner-config">
        <div className="section-title-row"><div><h2>筛选条件</h2><p>月线、周线、日线分别设置；启用的周期和条件均须同时满足。改变条件只重新计算，不重新抓取行情。</p></div>
          </div>
        {loadStatus === 'loading' && <p className="scanner-notice" role="status" data-testid="scanner-config-status">正在读取筛选配置…</p>}
        {loadStatus === 'or-pending' && <p className="scanner-notice" role="alert" data-testid="scanner-config-status">检测到旧配置使用 OR。为遵守固定 AND 规则，请确认转换；确认前不会执行筛选。</p>}
        {loadStatus === 'migration-failed' && <p className="scanner-config-error" role="alert" data-testid="scanner-config-status">旧配置迁移失败：{loadError}；原始配置已保留，不会被自动覆盖。请明确点击“清空配置”后重新设置。</p>}
        {loadStatus === 'corrupted' && <p className="scanner-config-error" role="alert" data-testid="scanner-config-status">配置损坏：{loadError}；原始配置已保留，不会被自动覆盖。请明确点击“清空配置”后重新设置。</p>}
        {loadStatus === 'read-failed' && <p className="scanner-config-error" role="alert" data-testid="scanner-config-status">读取筛选配置失败：{loadError}；原始配置未被修改。如需重置，请明确点击“清空配置”。</p>}
        {loadStatus === 'ready' && configErrors.length > 0 && <p className="scanner-config-error">配置无效：{configErrors.join('；')}</p>}
        {configSaveError && <p className="scanner-config-error" role="alert" data-testid="scanner-config-save-error">{configSaveError}</p>}
        {loadStatus === 'or-pending' && <button type="button" className="button primary" disabled={configSaving} onClick={() => void handleConfirmAnd()}>确认将旧配置统一为 AND</button>}
        <div className="scanner-config-actions">
          <button type="button" className="button ghost" disabled={loadStatus === 'loading' || configSaving} onClick={() => void handleClearConfig()}>清空配置</button>
        </div>
        <div className="scanner-strategies" data-testid="scanner-strategies">
          <div className="scanner-strategy-head"><strong>策略</strong><span className="scanner-minbars-label">所选策略与已启用技术条件同时满足；参数按资产独立</span></div>
          <div className="scanner-strategy-options">
            {APPROVED_ETF_STRATEGY_DEFINITIONS.map((definition) => {
              const strategyId = definition.id as ApprovedStrategyId;
              const checked = (config.strategies ?? []).includes(strategyId);
              return (
                <label key={definition.id} className="scanner-strategy-option">
                  <input
                    type="checkbox"
                    data-testid={`strategy-toggle-${definition.id}`}
                    checked={checked}
                    disabled={configEditingDisabled}
                    onChange={(event) => toggleStrategy(strategyId, event.target.checked)}
                  />
                  <span>{definition.name}</span>
                </label>
              );
            })}
          </div>
          <p className="scanner-minbars-label">RPS 基准池与最低覆盖率尚未冻结，暂不启用。</p>
        </div>
        <div className="scanner-periods">
          {(['monthly', 'weekly', 'daily'] as PeriodKey[]).map((period) => (
            <div className="scanner-period" key={period}>
              <label className="scanner-period-head">
                <input type="checkbox" checked={config[period].enabled} disabled={configEditingDisabled} onChange={(e) => setPeriod(period, { enabled: e.target.checked })} />
                <strong>{PERIOD_LABEL[period]}</strong>
                <span className="scanner-minbars-label">历史数据门槛由系统检查</span>
              </label>
              <div className="scanner-rules" data-testid={`rules-${period}`}>
                {groupRuleRows(config[period].rules).map((group) => (
                  <RuleEditor
                    key={group.startIndex}
                    rules={group.rules}
                    disabled={configEditingDisabled}
                    onChange={(nextRules) => patchRuleGroup(period, group.startIndex, group.ruleCount, nextRules)}
                    onRemove={() => removeRuleGroup(period, group.startIndex, group.ruleCount)}
                  />
                ))}
                <button type="button" className="text-button" onClick={() => addRule(period)} disabled={configEditingDisabled || !config[period].enabled}>＋ 加规则</button>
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
              : <button type="button" className="button primary" onClick={() => void handleRefreshScan()} disabled={!isConfigValid || !canStartConfirmedRefresh({ scanning, previewing, hasPreview: previewSnapshot !== null })}>手动刷新扫描</button>)}
            {onRefreshScan && (previewing
              ? <button type="button" className="button ghost" onClick={cancelPreview}>取消盘中预览</button>
              : <button type="button" className="button ghost" onClick={() => void handlePreview()} disabled={!canStartManualPreview({ previewing, scanning })}>刷新盘中预览</button>)}
            {onRefreshScan && previewSnapshot && !previewing && (
              <button type="button" className="button ghost" onClick={exitPreview}>退出预览</button>
            )}
            {onRefreshOfficialUniverse && (officialChecking
              ? <button type="button" className="button ghost" onClick={() => officialControllerRef.current?.abort()}>取消官方名单核验</button>
              : <button type="button" className="button ghost" onClick={() => void handleOfficialUniverseCheck()}>核验交易所官方名单</button>)}
            <button type="button" className="button ghost" onClick={() => fileRef.current?.click()}>加载快照 JSON</button>
            <button type="button" className="button primary" onClick={addMatched} disabled={!isConfigValid || summary?.match === 0 || previewWriteBlocked(isPreviewMode, snapshotStale)}>加入匹配基金</button>
            <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={(e) => void handleFile(e.target.files?.[0])} />
          </div>
        </div>
        {notice && <p className="scanner-notice">{notice}</p>}
        {isPreviewMode && previewSnapshot && (
          <p className="scanner-notice" role="status" data-testid="preview-banner">
            盘中预览（临时数据，未覆盖确认结果/缓存）：asOf {previewSnapshot.asOf}，共 {previewSnapshot.rows.length} 只；预览模式下不可加入基金，退出预览可恢复之前的确认结果。
          </p>
        )}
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
        {snapshotStale && snapshot && !isPreviewMode && <p className="scanner-notice" role="status" data-testid="scanner-stale">上次成功扫描结果已过期，仅保留查看；请重新刷新后再加入基金。</p>}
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
        {displaySnapshot?.rows.some((row) => row.issues.length > 0) && (
          <section className="scanner-issues" aria-label="扫描失败和数据异常标的">
            <h3>失败 / 数据异常标的</h3>
            <ul>
              {displaySnapshot.rows.filter((row) => row.issues.length > 0).map((row) => (
                <li key={`${row.exchange}:${row.code}`}>
                  <strong>{row.code} · {row.name}</strong>
                  <span>：{row.issues.join('；')}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {!displaySnapshot && <p className="scanner-empty">{onRefreshScan ? '尚未扫描。点击“手动刷新扫描”获取当前 ETF 行情。' : '尚未加载快照。用 scripts/etf-screener 生成 confirmed JSON 后在此加载。'}</p>}
        {displaySnapshot && (<>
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
