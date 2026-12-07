import { fetchEastmoneyEtfUniverse, type EtfUniverseItem } from './eastmoney-universe';
import { fetchEastmoneyEtfScanInput } from './eastmoney-scan-source';
import { mapLimit } from './batch';
import { buildEtfScanSnapshot, type ScanInputRow } from './scan-engine';
import type { EtfScanSnapshot } from './types';

export interface ManualEtfScanProgress {
  completed: number;
  total: number;
  failed: number;
}

export interface ManualEtfScanDependencies {
  loadUniverse: (signal: AbortSignal) => Promise<{ rows: EtfUniverseItem[] }>;
  loadInput: (item: EtfUniverseItem, signal: AbortSignal) => Promise<ScanInputRow>;
}

const DEFAULT_CONCURRENCY = 4;

const defaultDependencies: ManualEtfScanDependencies = {
  loadUniverse: (signal) => fetchEastmoneyEtfUniverse(signal),
  loadInput: (item, signal) => fetchEastmoneyEtfScanInput(item.code, item.exchange, item.name, signal),
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** User-triggered ETF scan. No timer, background polling, or ledger writes. */
export async function runManualEtfScan(
  signal: AbortSignal,
  onProgress: (progress: ManualEtfScanProgress) => void,
  dependencies: ManualEtfScanDependencies = defaultDependencies,
): Promise<EtfScanSnapshot> {
  if (signal.aborted) throw new Error('ETF 扫描已取消');

  const universe = await dependencies.loadUniverse(signal);
  const total = universe.rows.length;
  if (total === 0) throw new Error('东方财富 ETF 池为空，拒绝生成空扫描结果');

  let completed = 0;
  let failed = 0;
  onProgress({ completed, total, failed });

  const results = await mapLimit(
    universe.rows,
    DEFAULT_CONCURRENCY,
    async (item, _index, workerSignal) => {
      try {
        return await dependencies.loadInput(item, workerSignal ?? signal);
      } catch (error) {
        failed += 1;
        throw error;
      } finally {
        completed += 1;
        onProgress({ completed, total, failed });
      }
    },
    signal,
  );

  if (signal.aborted) throw new Error('ETF 扫描已取消');

  const sourceDates = results.flatMap((result) =>
    result.ok && result.value.tradingDate ? [result.value.tradingDate] : [],
  ).sort();
  const asOf = sourceDates.at(-1);
  if (!asOf) {
    const details = results.map((result, index) =>
      `${universe.rows[index].code}: ${result.ok ? '缺少源端交易日期' : errorMessage(result.error)}`,
    ).slice(0, 8);
    throw new Error(`ETF 行情全部不可用：${details.join('；')}`);
  }

  const inputs: ScanInputRow[] = results.map((result, index) => {
    const item = universe.rows[index];
    if (result.ok) {
      return {
        ...result.value,
        assetClass: item.assetClass,
        marketScope: item.marketScope,
        instrumentStatus: item.instrumentStatus,
      };
    }
    return {
      code: item.code,
      name: item.name,
      exchange: item.exchange,
      assetClass: item.assetClass,
      marketScope: item.marketScope,
      instrumentStatus: item.instrumentStatus,
      daily: [],
    };
  });

  const snapshot = buildEtfScanSnapshot({ mode: 'confirmed', asOf, adjustment: 'none', rows: inputs });
  results.forEach((result, index) => {
    if (!result.ok) snapshot.rows[index].issues = [errorMessage(result.error)];
  });
  return snapshot;
}
