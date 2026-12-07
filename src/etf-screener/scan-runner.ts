import { buildEtfScanSnapshot, type ScanInputRow } from './scan-engine';
import { fetchEastmoneyEtfScanInput } from './eastmoney-scan-source';
import { fetchEastmoneyEtfUniverse } from './eastmoney-universe';
import type { EtfScanRow, PeriodKey, PeriodMetricSnapshot } from './types';

export interface EtfScanProgress {
  completed: number;
  total: number;
  failed: number;
}

function unavailablePeriod(period: PeriodKey, reason: string): PeriodMetricSnapshot {
  return { period, status: 'unavailable', barCount: 0, provisional: false, historyTail: [], reason };
}

function failedRow(item: {
  code: string;
  name: string;
  exchange: 'SH' | 'SZ';
}, reason: string): EtfScanRow {
  return {
    code: item.code,
    name: item.name,
    exchange: item.exchange,
    assetClass: 'unknown',
    marketScope: 'unknown',
    instrumentStatus: 'unknown',
    periods: {
      monthly: unavailablePeriod('monthly', reason),
      weekly: unavailablePeriod('weekly', reason),
      daily: unavailablePeriod('daily', reason),
    },
    fetchedAt: new Date().toISOString(),
    issues: [reason],
  };
}

/** Manual ETF refresh: fetch the current universe and isolate per-security failures. */
export async function runEastmoneyEtfScan(
  signal: AbortSignal,
  onProgress: (progress: EtfScanProgress) => void,
) {
  const universe = await fetchEastmoneyEtfUniverse(signal);
  const inputs: ScanInputRow[] = [];
  const failures: EtfScanRow[] = [];
  let completed = 0;
  let failed = 0;
  onProgress({ completed, total: universe.count, failed });

  for (const item of universe.rows) {
    if (signal.aborted) throw new Error('ETF 扫描已取消');
    try {
      inputs.push(await fetchEastmoneyEtfScanInput(item.code, item.exchange, item.name, signal));
    } catch (error) {
      if (signal.aborted) throw new Error('ETF 扫描已取消');
      failed += 1;
      failures.push(failedRow(item, error instanceof Error ? error.message : String(error)));
    }
    completed += 1;
    onProgress({ completed, total: universe.count, failed });
  }

  const asOf = inputs[0]?.tradingDate ?? new Date().toISOString().slice(0, 10);
  const snapshot = buildEtfScanSnapshot({ mode: 'confirmed', asOf, adjustment: 'none', rows: inputs });
  const rows = snapshot.rows.map((row) => {
    if (row.tradingDate && row.tradingDate !== asOf) {
      const reason = `报价交易日期与本次扫描日期不一致：${row.tradingDate} / ${asOf}`;
      return { ...row, issues: [...row.issues, reason] };
    }
    return row;
  });
  return { ...snapshot, rows: [...rows, ...failures] };
}
