/** ETF 扫描器 —— 单行周期详情（P4）。
 *
 * 只读展示 EtfScanRow / PeriodMetricSnapshot 已有字段：
 * 不重算 MACD、不补零、不推断缺失字段或来源。
 * 周期级 H/2 取现有 difMinusDea 字段；historyTail 快照点未单独存 difMinusDea，
 * H/2 按既有定义（原始 histogram ÷ 2）展示，并在表头注明。
 */
import { ETF_SELECTABLE_STRATEGY_DEFINITIONS } from './etf-production-strategies';
import type {
  EtfScanRow,
  MacdHistorySnapshotPoint,
  PeriodDataStatus,
  PeriodKey,
  PeriodMetricSnapshot,
  ScanMode,
  StrategyResult,
} from './types';

export interface ScanResultDetailsProps {
  row: EtfScanRow;
  requiredBars: Record<PeriodKey, number>;
  mode: ScanMode;
  asOf: string;
}

const PERIODS: readonly PeriodKey[] = ['monthly', 'weekly', 'daily'];

const PERIOD_LABEL: Record<PeriodKey, string> = {
  monthly: '月线',
  weekly: '周线',
  daily: '日线',
};

const STATUS_LABEL: Record<PeriodDataStatus, string> = {
  ready: '就绪',
  insufficient_history: '历史不足',
  data_error: '数据错误',
  unavailable: '不可用',
};

const MODE_LABEL: Record<ScanMode, string> = {
  confirmed: '确认快照',
  preview: '盘中预览（临时数据）',
};

function formatNumber(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(4) : '—';
}

function formatText(value: string | undefined): string {
  return typeof value === 'string' && value.trim() !== '' ? value : '—';
}

function formatBarRequirement(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '—';
}

function formatRpsPercentile(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) : '—';
}

function formatRatioPercent(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${(value * 100).toFixed(2)}%` : '—';
}

function formatPoolCoverage(result: StrategyResult): string {
  const coverage = formatRatioPercent(result.poolCoverage);
  if (coverage === '—') return '—';
  const counts = typeof result.poolRankable === 'number' && typeof result.poolTotal === 'number'
    ? ` (${result.poolRankable}/${result.poolTotal})`
    : '';
  return `${coverage}${counts}`;
}

function historyTailHalfHistogram(point: MacdHistorySnapshotPoint): string {
  if (typeof point.histogram !== 'number' || !Number.isFinite(point.histogram)) return '—';
  return formatNumber(point.histogram / 2);
}

function PeriodDetailBlock({ period, snapshot, minBars }: {
  period: PeriodKey;
  snapshot: PeriodMetricSnapshot;
  minBars: number | undefined;
}) {
  const tail: MacdHistorySnapshotPoint[] = Array.isArray(snapshot.historyTail) ? snapshot.historyTail : [];
  const statusText = `${snapshot.status}（${STATUS_LABEL[snapshot.status] ?? '未知状态'}）`;
  return (
    <section className="scanner-period" data-testid={`scanner-period-detail-${period}`}>
      <div className="scanner-period-head">
        <strong>{PERIOD_LABEL[period]}详情</strong>
      </div>
      <table className="scanner-table">
        <tbody>
          <tr><th>status</th><td>{statusText}</td></tr>
          <tr><th>reason</th><td>{formatText(snapshot.reason)}</td></tr>
          <tr><th>DIF</th><td>{formatNumber(snapshot.dif)}</td></tr>
          <tr><th>DEA</th><td>{formatNumber(snapshot.dea)}</td></tr>
          <tr><th>原始 histogram</th><td>{formatNumber(snapshot.histogram)}</td></tr>
          <tr>
            <th>DIF−DEA</th>
            <td title="取快照 difMinusDea 字段，不另行计算">{formatNumber(snapshot.difMinusDea)}</td>
          </tr>
          <tr>
            <th>H/2</th>
            <td title="取快照 difMinusDea 字段（按定义 H/2 = DIF−DEA），不另行计算">{formatNumber(snapshot.difMinusDea)}</td>
          </tr>
          <tr><th>barCount</th><td>{formatBarRequirement(snapshot.barCount)}</td></tr>
          <tr><th>当前配置 minBars</th><td>{formatBarRequirement(minBars)}</td></tr>
          <tr><th>lastBarDate</th><td>{formatText(snapshot.lastBarDate)}</td></tr>
          <tr><th>source</th><td>{formatText(snapshot.source)}</td></tr>
        </tbody>
      </table>
      <div data-testid={`scanner-history-tail-${period}`}>
        <h4>historyTail（近 {tail.length} 根）</h4>
        {tail.length === 0 ? (
          <p className="scanner-empty">历史尾部缺失：historyTail 为空</p>
        ) : (
          <div className="table-scroll">
            <table className="scanner-table">
              <thead>
                <tr>
                  <th>日期</th>
                  <th>close</th>
                  <th>DIF</th>
                  <th>DEA</th>
                  <th>原始 histogram</th>
                  <th title="快照 historyTail 只存原始 histogram；H/2 按定义 histogram ÷ 2 展示">H/2</th>
                  <th>provisional</th>
                </tr>
              </thead>
              <tbody>
                {tail.map((point, index) => (
                  <tr key={`${point.date ?? 'missing'}-${index}`}>
                    <td>{formatText(point.date)}</td>
                    <td>{formatNumber(point.close)}</td>
                    <td>{formatNumber(point.dif)}</td>
                    <td>{formatNumber(point.dea)}</td>
                    <td>{formatNumber(point.histogram)}</td>
                    <td>{historyTailHalfHistogram(point)}</td>
                    <td>{typeof point.provisional === 'boolean' ? `${point.provisional ? 'true（临时）' : 'false（确认）'}` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

export function ScanResultDetails({ row, requiredBars, mode, asOf }: ScanResultDetailsProps) {
  const modeLabel = MODE_LABEL[mode] ?? '未知模式';
  return (
    <div className="scanner-issues" data-testid="scanner-result-details">
      <h3>{row.code} · {row.name} 周期详情</h3>
      <p>
        模式：{mode}（{modeLabel}）；asOf：{formatText(asOf)}
      </p>
      <p className="scanner-empty">
        缺失字段一律显示“—”，不填零、不推算、不伪造来源；confirmed / preview 数据各自独立。
      </p>
      <table className="scanner-table">
        <tbody>
          <tr><th>historySource</th><td>{formatText(row.historySource)}</td></tr>
          <tr><th>quoteSource</th><td>{formatText(row.quoteSource)}</td></tr>
          <tr><th>quoteTime</th><td>{formatText(row.quoteTime)}</td></tr>
          <tr><th>tradingDate</th><td>{formatText(row.tradingDate)}</td></tr>
          <tr><th>fetchedAt</th><td>{formatText(row.fetchedAt)}</td></tr>
        </tbody>
      </table>
      {row.strategyResults && row.strategyResults.length > 0 && (
        <section className="scanner-period" data-testid="scanner-strategy-details">
          <div className="scanner-period-head"><strong>策略结果</strong></div>
          <table className="scanner-table">
            <thead>
              <tr>
                <th>策略</th>
                <th>状态</th>
                <th>原因</th>
                <th>RPS 百分位</th>
                <th>120 日收益率</th>
                <th>rollingHigh</th>
                <th>全池覆盖率</th>
              </tr>
            </thead>
            <tbody>
              {row.strategyResults.map((result) => (
                <tr key={result.strategyId}>
                  <td>{ETF_SELECTABLE_STRATEGY_DEFINITIONS.find((definition) => definition.id === result.strategyId)?.name ?? result.strategyId}</td>
                  <td>{result.status}</td>
                  <td>{formatText(result.reason)}</td>
                  <td>{formatRpsPercentile(result.rps)}</td>
                  <td>{formatRatioPercent(result.periodReturn)}</td>
                  <td>{formatNumber(result.rollingHigh)}</td>
                  <td>{formatPoolCoverage(result)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {PERIODS.map((period) => (
        <PeriodDetailBlock
          key={period}
          period={period}
          snapshot={row.periods[period]}
          minBars={requiredBars?.[period]}
        />
      ))}
    </div>
  );
}
