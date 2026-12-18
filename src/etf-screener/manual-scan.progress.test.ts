import { describe, expect, it, vi } from 'vitest';
import { runManualEtfScan, type ManualEtfScanDependencies } from './manual-scan';
import type { EtfUniverseItem } from './eastmoney-universe';
import type { ScanInputRow } from './scan-engine';

describe('manual ETF scan progress accounting', () => {
  it('does not count an aborted request as a failed ETF', async () => {
    const item: EtfUniverseItem = {
      code: '510300',
      name: '沪深300ETF',
      exchange: 'SH',
      assetClass: 'unknown',
      marketScope: 'unknown',
      listingDate: 'unknown',
      instrumentStatus: 'unknown',
      classificationSource: 'eastmoney-clist',
    };
    const controller = new AbortController();
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const dependencies: ManualEtfScanDependencies = {
      loadUniverse: vi.fn(async () => ({ rows: [item] })),
      loadInput: vi.fn(async (_row, signal): Promise<ScanInputRow> => {
        markStarted();
        return new Promise<ScanInputRow>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('request aborted')), { once: true });
        });
      }),
    };
    const onProgress = vi.fn();

    const pending = runManualEtfScan(controller.signal, onProgress, dependencies);
    await started;
    controller.abort();

    await expect(pending).rejects.toThrow('ETF 扫描已取消');
    expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({
      completed: 1,
      total: 1,
      failed: 0,
      cacheHits: 0,
      cacheMisses: 0,
      cacheErrors: 0,
    }));
  });
});
