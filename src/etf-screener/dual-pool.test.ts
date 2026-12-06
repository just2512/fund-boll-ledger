import { describe, expect, it, vi } from 'vitest';
import { runAssetPools } from './dual-pool';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('P2 dual asset pools share one bounded queue and isolate progress', () => {
  it('does not load an unselected pool', async () => {
    const loadStock = vi.fn(async () => [1]);
    const loadEtf = vi.fn(async () => ['510300']);
    const result = await runAssetPools({
      selectedAssets: ['etf'],
      loadStock,
      loadEtf,
      concurrency: 2,
      worker: async (_asset, item) => item,
    });

    expect(loadStock).not.toHaveBeenCalled();
    expect(loadEtf).toHaveBeenCalledTimes(1);
    expect(result.stock.progress.status).toBe('not_selected');
    expect(result.stock.items).toEqual([]);
    expect(result.etf.results).toEqual([{ ok: true, value: '510300' }]);
  });

  it('shares the concurrency ceiling across both pools while tracking each pool separately', async () => {
    let active = 0;
    let peak = 0;
    const snapshots: Array<{ stock: number; etf: number }> = [];
    const result = await runAssetPools({
      selectedAssets: ['stock', 'etf'],
      loadStock: async () => ['600000', '000001'],
      loadEtf: async () => ['510300', '159915'],
      concurrency: 2,
      worker: async (assetType, item) => {
        active += 1;
        peak = Math.max(peak, active);
        await sleep(assetType === 'stock' ? 20 : 5);
        active -= 1;
        return item;
      },
      onProgress: (progress) => snapshots.push({
        stock: progress.stock.completed,
        etf: progress.etf.completed,
      }),
    });

    expect(peak).toBe(2);
    expect(result.stock.progress).toMatchObject({ total: 2, completed: 2, succeeded: 2, failed: 0 });
    expect(result.etf.progress).toMatchObject({ total: 2, completed: 2, succeeded: 2, failed: 0 });
    expect(snapshots.some((x) => x.stock > 0)).toBe(true);
    expect(snapshots.some((x) => x.etf > 0)).toBe(true);
    expect(snapshots.every((x) => x.stock <= 2 && x.etf <= 2)).toBe(true);
  });

  it('isolates a failed item to its own pool and preserves ordered results', async () => {
    const result = await runAssetPools({
      selectedAssets: ['stock', 'etf'],
      loadStock: async () => ['bad', 'good'],
      loadEtf: async () => ['510300'],
      concurrency: 2,
      worker: async (_asset, item) => {
        if (item === 'bad') throw new Error('source failed');
        return item;
      },
    });

    expect(result.stock.progress).toMatchObject({ completed: 2, succeeded: 1, failed: 1 });
    expect(result.stock.results[0]).toMatchObject({ ok: false });
    expect(result.stock.results[1]).toEqual({ ok: true, value: 'good' });
    expect(result.etf.progress).toMatchObject({ completed: 1, succeeded: 1, failed: 0 });
  });

  it('marks in-flight and queued work cancelled without starting queued workers', async () => {
    const controller = new AbortController();
    let started = 0;
    let startedResolve!: () => void;
    const startedOnce = new Promise<void>((resolve) => { startedResolve = resolve; });
    const pending = runAssetPools({
      selectedAssets: ['stock', 'etf'],
      loadStock: async () => [1, 2],
      loadEtf: async () => ['510300'],
      concurrency: 1,
      signal: controller.signal,
      worker: async () => {
        started += 1;
        startedResolve();
        return new Promise<number>((_resolve, reject) => {
          controller.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      },
    });

    await startedOnce;
    controller.abort();
    const result = await pending;
    expect(started).toBe(1);
    expect(result.stock.progress.cancelled + result.etf.progress.cancelled).toBe(3);
    expect(result.stock.progress.status === 'cancelled' || result.etf.progress.status === 'cancelled').toBe(true);
  });

  it('rejects an empty selection before loading either pool', async () => {
    const loadStock = vi.fn(async () => [1]);
    const loadEtf = vi.fn(async () => ['510300']);
    await expect(runAssetPools({
      selectedAssets: [], loadStock, loadEtf, concurrency: 2,
      worker: async (_asset, item) => item,
    })).rejects.toThrow('至少选择一个资产池');
    expect(loadStock).not.toHaveBeenCalled();
    expect(loadEtf).not.toHaveBeenCalled();
  });

  it('isolates a pool loading failure from the other selected pool', async () => {
    const result = await runAssetPools({
      selectedAssets: ['stock', 'etf'],
      loadStock: async () => { throw new Error('stock universe unavailable'); },
      loadEtf: async () => ['510300'],
      concurrency: 1,
      worker: async (_asset, item) => item,
    });

    expect(result.stock.progress.status).toBe('failed');
    expect(result.stock.loadError).toBeInstanceOf(Error);
    expect(result.etf.progress).toMatchObject({ status: 'completed', succeeded: 1 });
  });
});
