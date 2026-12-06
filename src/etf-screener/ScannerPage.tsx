import { useEffect, useMemo, useRef, useState } from 'react';
import type { Fund } from '../types';
import type {
  CompareOp,
  CompareRule,
  EtfScanRow,
  EtfScanSnapshot,
  FilterConfig,
  MacdMetric,
  PeriodKey,
} from './types';
import {
  evaluateRow,
  formatRule,
  summarizeRows,
  validateFilterConfig,
  type OverallVerdict,
  type PeriodVerdict,
} from './filter';
import { emptyFilterConfig, DEFAULT_MIN_BARS, LOOSE_MONTHLY_MIN_BARS } from './presets';
import { loadScannerFilterConfig, saveScannerFilterConfig } from '../storage';
import { planFundImports, dedupKey } from './import-plan';

const PERIOD_LABEL: Record<PeriodKey, string> = { monthly: '月线', weekly: '周线', daily: '日线' };
const METRICS: MacdMetric[] = ['dif', 'dea', 'histogram'];
const OPS: CompareOp[] = ['gt', 'gte', 'eq', 'lte', 'lt'];
const METRIC_NAME: Record<MacdMetric, string> = { dif: 'DIF', dea: 'DEA', histogram: '柱体' };
const OP_NAME: Record<CompareOp, string> = { gt: '大于', gte: '大于等于', eq: '等于', lte: '小于等于', lt: '小于' };

function emptyRule(): CompareRule {
  return { left: 'dif', op: 'gt', right: { kind: 'zero' } };
}

function parseSnapshot(text: string): EtfScanSnapshot {
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || !Array.isArray(value.rows)) {
    throw new Error('文件不是有效的扫描快照（缺少 rows 数组）');
  }
  return value as EtfScanSnapshot;
}

export default function ScannerPage({ funds, onAddFunds }: { funds: Fund[]; onAddFunds: (rows: EtfScanRow[]) => void }) {
  const [config, setConfig] = useState<FilterConfig>(emptyFilterConfig());
  const [snapshot, setSnapshot] = useState<EtfScanSnapshot | null>(null);
  const [search, setSearch] = useState('');
  const [overallFilter, setOverallFilter] = useState<'all' | OverallVerdict>('match');
  const [notice, setNotice] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    loadScannerFilterConfig()
      .then((stored: unknown) => {
        if (stored && typeof stored === 'object' && (stored as FilterConfig).schemaVersion === 1) {
          setConfig(stored as FilterConfig);
        }
      })
      .catch(() => undefined);
  }, []);

  const updateConfig = (next: FilterConfig) => {
    setConfig(next);
    void saveScannerFilterConfig(next);
    setNotice('');
  };

  const configErrors = useMemo(() => validateFilterConfig(config), [config]);
  const isConfigValid = configErrors.length === 0;

  const rows = snapshot?.rows ?? [];
  const evaluated = useMemo(() => rows.map((row) => {
    const evalx = isConfigValid ? evaluateRow(row, config) : { overall: 'invalid_config' as OverallVerdict, periods: { monthly: 'disabled', weekly: 'disabled', daily: 'disabled' } as Record<PeriodKey, PeriodVerdict> };
    return { row, evalx };
  }), [rows, config, isConfigValid]);

  const summary = useMemo(() => summarizeRows(rows, config), [rows, config]);

  const existingKeys = useMemo(() => new Set(funds.map((f) => dedupKey(f.market === '沪市' ? 'SH' : f.market === '深市' ? 'SZ' : 'SH', f.code))), [funds]);

  const filtered = evaluated.filter(({ row, evalx }) => {
    if (search) {
      const q = search.trim().toLowerCase();
      if (!row.name.toLowerCase().includes(q) && !row.code.includes(q)) return false;
    }
    if (overallFilter !== 'all' && evalx.overall !== overallFilter) return false;
    return true;
  });

  const setPeriod = (period: PeriodKey, patch: Partial<FilterConfig[PeriodKey]>) => {
    updateConfig({ ...config, [period]: { ...config[period], ...patch } });
  };

  const addRule = (period: PeriodKey) => {
    setPeriod(period, { rules: [...config[period].rules, emptyRule()] });
  };

  const removeRule = (period: PeriodKey, index: number) => {
    setPeriod(period, { rules: config[period].rules.filter((_, i) => i !== index) });
  };

  const patchRule = (period: PeriodKey, index: number, patch: Partial<CompareRule>) => {
    const rules = config[period].rules.map((r, i) => (i === index ? { ...r, ...patch } : r));
    setPeriod(period, { rules });
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const snap = parseSnapshot(await file.text());
      setSnapshot(snap);
      setNotice(`已加载快照：${snap.rows.length} 只 ETF（asOf ${snap.asOf}，${snap.mode === 'confirmed' ? '确认' : '预览'}模式）`);
    } catch (error) {
      setNotice('快照加载失败：' + (error instanceof Error ? error.message : String(error)));
    }
  };

  const addMatched = () => {
    const matched = evaluated.filter(({ evalx }) => evalx.overall === 'match').map(({ row }) => row);
    if (matched.length === 0) { setNotice('当前没有 match 行可加入'); return; }
    const plan = planFundImports(matched, funds);
    onAddFunds(matched);
    setNotice(`加入请求已提交：待新增 ${plan.toAddCount} 只、已存在 ${plan.alreadyAddedCount} 只、需确认 ${plan.needConfirmCount} 只`);
  };

  const statusLabel = (overall: OverallVerdict) => ({ match: '匹配', no_match: '不匹配', unjudgeable: '无法判断', invalid_config: '配置无效' }[overall]);

  const number = (v: number | undefined, digits = 4) => (v === undefined ? '—' : v.toFixed(digits));

  return (
    <div className="scanner-page">
      <section className="panel scanner-config">
        <div className="section-title-row"><div><h2>筛选条件</h2><p>改变条件只重新执行前端求值，不重新抓行情。</p></div><span className="tag">容差 {config.tolerance.mode} ×{config.tolerance.value} · {config.tolerance.version}</span></div>
        {!isConfigValid && <p className="scanner-config-error">配置无效：{configErrors.join('；')}</p>}
        <div className="scanner-periods">
          {(['monthly', 'weekly', 'daily'] as PeriodKey[]).map((period) => (
            <div className="scanner-period" key={period}>
              <label className="scanner-period-head">
                <input type="checkbox" checked={config[period].enabled} onChange={(e) => setPeriod(period, { enabled: e.target.checked })} />
                <strong>{PERIOD_LABEL[period]}</strong>
                <label className="scanner-minbars-label">minBars <input type="number" min={35} value={config[period].minBars} onChange={(e) => setPeriod(period, { minBars: Number(e.target.value) })} disabled={!config[period].enabled} /></label>
              </label>
              <div className="scanner-rules" data-testid={`rules-${period}`}>
                {config[period].rules.map((rule, i) => (
                  <div className="scanner-rule" key={i}>
                    <select value={rule.left} onChange={(e) => patchRule(period, i, { left: e.target.value as MacdMetric })} disabled={!config[period].enabled}>
                      {METRICS.map((m) => <option key={m} value={m}>{METRIC_NAME[m]}</option>)}
                    </select>
                    <select value={rule.op} onChange={(e) => patchRule(period, i, { op: e.target.value as CompareOp })} disabled={!config[period].enabled}>
                      {OPS.map((o) => <option key={o} value={o}>{OP_NAME[o]}</option>)}
                    </select>
                    <select value={rule.right.kind} onChange={(e) => patchRule(period, i, { right: e.target.value === 'zero' ? { kind: 'zero' } : { kind: 'metric', metric: 'dea' } })} disabled={!config[period].enabled}>
                      <option value="zero">零轴</option>
                      <option value="metric">另一指标</option>
                    </select>
                    {rule.right.kind === 'metric' && (
                      <select value={rule.right.metric} onChange={(e) => patchRule(period, i, { right: { kind: 'metric', metric: e.target.value as MacdMetric } })} disabled={!config[period].enabled}>
                        {METRICS.map((m) => <option key={m} value={m}>{METRIC_NAME[m]}</option>)}
                      </select>
                    )}
                    <button type="button" className="text-button" onClick={() => removeRule(period, i)} disabled={!config[period].enabled}>删除</button>
                    <span className="scanner-rule-summary">{formatRule(rule)}</span>
                  </div>
                ))}
                <button type="button" className="text-button" onClick={() => addRule(period)} disabled={!config[period].enabled}>＋ 加规则</button>
              </div>
            </div>
          ))}
        </div>
        <div className="scanner-config-actions">
          <button type="button" className="button ghost" onClick={() => updateConfig({ ...emptyFilterConfig(), tolerance: config.tolerance })}>清空配置</button>
          <button type="button" className="button ghost" onClick={() => updateConfig({
            ...config,
            monthly: { enabled: true, minBars: LOOSE_MONTHLY_MIN_BARS, rules: [emptyRule()] },
            weekly: { enabled: true, minBars: DEFAULT_MIN_BARS.weekly, rules: [emptyRule()] },
            daily: { enabled: true, minBars: DEFAULT_MIN_BARS.daily, rules: [emptyRule()] },
          })}>月线宽松 60 预设</button>
        </div>
      </section>

      <section className="panel scanner-results">
        <div className="section-title-row">
          <div><h2>扫描结果</h2><p>加载快照 JSON 后按条件筛选；仅展示公开指标，不含账本数据。</p></div>
          <div className="scanner-actions">
            <button type="button" className="button ghost" onClick={() => fileRef.current?.click()}>加载快照 JSON</button>
            <button type="button" className="button primary" onClick={addMatched} disabled={!isConfigValid || summary?.match === 0}>加入匹配基金</button>
            <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={(e) => void handleFile(e.target.files?.[0])} />
          </div>
        </div>
        {notice && <p className="scanner-notice">{notice}</p>}
        {!snapshot && <p className="scanner-empty">尚未加载快照。用 scripts/etf-screener 生成 confirmed JSON 后在此加载。</p>}
        {snapshot && (
          <>
            <div className="scanner-summary" data-testid="summary">
              <span>总数 <strong>{summary?.total ?? 0}</strong></span>
              <span>匹配 <strong>{summary?.match ?? 0}</strong></span>
              <span>不匹配 <strong>{summary?.no_match ?? 0}</strong></span>
              <span>无法判断 <strong>{summary?.unjudgeable ?? 0}</strong></span>
              {summary?.invalid_config && <span>配置无效</span>}
            </div>
            <div className="scanner-toolbar">
              <input type="search" placeholder="按代码 / 名称过滤" value={search} onChange={(e) => setSearch(e.target.value)} />
              <button type="button" className={overallFilter === 'all' ? 'text-button active' : 'text-button'} onClick={() => setOverallFilter('all')}>全部</button>
              <button type="button" className={overallFilter === 'match' ? 'text-button active' : 'text-button'} onClick={() => setOverallFilter('match')}>匹配</button>
              <button type="button" className={overallFilter === 'no_match' ? 'text-button active' : 'text-button'} onClick={() => setOverallFilter('no_match')}>不匹配</button>
              <button type="button" className={overallFilter === 'unjudgeable' ? 'text-button active' : 'text-button'} onClick={() => setOverallFilter('unjudgeable')}>无法判断</button>
            </div>
            {filtered.length === 0 ? <p className="scanner-empty">无符合当前条件的行。</p> : (
              <div className="table-scroll">
                <table className="scanner-table" data-testid="results">
                  <thead><tr>
                    <th>代码</th><th>名称</th><th>交易所</th><th>判断</th>
                    <th>月线</th><th>周线</th><th>日线</th>
                    <th>DIF/DEA</th><th>barCount</th><th>来源</th><th>状态</th>
                  </tr></thead>
                  <tbody>
                    {filtered.map(({ row, evalx }) => (
                      <tr key={`${row.exchange}:${row.code}`} className={`scanner-row-${evalx.overall}`}>
                        <td><strong>{row.code}</strong></td>
                        <td>{row.name}{existingKeys.has(dedupKey(row.exchange, row.code)) ? '（已加入）' : ''}</td>
                        <td>{row.exchange}</td>
                        <td className={'scanner-verdict scanner-verdict-' + evalx.overall}>{statusLabel(evalx.overall)}</td>
                        {(['monthly', 'weekly', 'daily'] as PeriodKey[]).map((p) => (
                          <td key={p} title={row.periods[p].reason ?? ''}>
                            <span className={'scanner-period-verdict scanner-period-verdict-' + evalx.periods[p]}>{PERIOD_LABEL[p]} {evalx.periods[p]}</span>
                            <small>{row.periods[p].status}</small>
                          </td>
                        ))}
                        <td>{number(row.periods.daily.dif)}/{number(row.periods.daily.dea)}</td>
                        <td>{row.periods.daily.barCount}</td>
                        <td>{row.historySource ?? '—'}</td>
                        <td>{row.instrumentStatus}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}