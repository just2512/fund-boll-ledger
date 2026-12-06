import { describe, expect, it, vi } from 'vitest';
import { runDualAssetPools, NoAssetsSelectedError } from './pool-orchestrator';

describe('dual asset pool orchestration', () => {
  it('rejects an empty selection without loading either pool', async () => {
    const loadPool = vi.fn(async () => [1]);
    await expect(runDualAssetPools({
      selectedAssets: [],
      maxConcurrent: 2,
      loadPool,
      scanOne: async (_asset, item) => item,
    })).rejects.toBeInstanceOf(NoAssetsSelectedError);
    expect(loadPool).not.toHaveBeenCalled();
  });

  it('loads only selected pools and isolates their results and progress', async () => {
    const loadPool = vi.fn(async (assetType: 'stock' | 'etf') => assetType === 'stock' ? [1, 2] : [3, 4]);
    const progress = vi.fn();
    const result = await runDualAssetPools({
      selectedAssets: ['etf'],
      maxConcurrent: 2,
      loadPool,
      scanOne: async (_asset, item) => item * 10,
      onProgress: progress,
    });

    expect(loadPool).toHaveBeenCalledTimes(1);
    expect(loadPool).toHaveBeenCalledWith('etf', undefined);
    expect(result.stock).toBeUndefined();
    expect(result.etf?.results).toEqual([{ ok: true, value: 30 }, { ok: true, value: 40 }]);
    expect(result.etf).toMatchObject({ status: 'completed', total: 2, completed: 2, succeeded: 2, failed: 0, cancelled: 0 });
    expect(progress).toHaveBeenCalled();
  });

  it('enforces one global concurrency ceiling across pool loading and scans', async () => {
    let active = 0;
    let peak = 0;
    const hold = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
    };
    const result = await runDualAssetPools({
      selectedAssets: ['stock', 'etf'],
      maxConcurrent: 2,
      loadPool: async (assetType) => {
        await hold();
        return assetType === 'stock' ? [1, 2, 3, 4] : [5, 6, 7, 8];
      },
      scanOne: async (_asset, item) => {
        await hold();
        return item;
      },
    });

    expect(peak).toBeLessThanOrEqual(2);
    expect(result.stock?.succeeded).toBe(4);
    expect(result.etf?.succeeded).toBe(4);
  });

  it('keeps one pool failure isolated from the other pool', async () => {
    const result = await runDualAssetPools({
      selectedAssets: ['stock', 'etf'],
      maxConcurrent: 1,
      loadPool: async (assetType) => assetType === 'stock' ? [1, 2] : [3],
      scanOne: async (assetType, item) => {
        if (assetType === 'stock' && item === 1) throw new Error('stock item failed');
        return item;
      },
    });

    expect(result.stock?.failed).toBe(1);
    expect(result.stock?.succeeded).toBe(1);
    expect(result.etf?.succeeded).toBe(1);
  });

  it('keeps a pool loader failure isolated from the other pool', async () => {
    const result = await runDualAssetPools({
      selectedAssets: ['stock', 'etf'],
      maxConcurrent: 1,
      loadPool: async (assetType) => {
        if (assetType === 'stock') throw new Error('stock universe unavailable');
        return [3];
      },
      scanOne: async (_asset, item) => item,
    });

    expect(result.stock).toMatchObject({ status: 'load_failed', total: 0, completed: 0, failed: 0 });
    expect(result.stock?.loadError).toContain('stock universe unavailable');
    expect(result.etf?.status).toBe('completed');
    expect(result.etf?.succeeded).toBe(1);
  });

  it('passes one AbortSignal to in-flight workers and cancels queued tasks', async () => {
    const controller = new AbortController();
    let started = 0;
    let resolveStarted!: () => void;
    const startedPromise = new Promise<void>((resolve) => { resolveStarted = resolve; });

    const pending = runDualAssetPools({
      selectedAssets: ['stock', 'etf'],
      maxConcurrent: 1,
      signal: controller.signal,
      loadPool: async (assetType) => assetType === 'stock' ? [1, 2] : [3, 4],
      scanOne: async (_asset, _item, _index, signal) => {
        started += 1;
        expect(signal).toBe(controller.signal);
        resolveStarted();
        return new Promise<number>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('fetch aborted')), { once: true });
        });
      },
    });

    await startedPromise;
    controller.abort();
    const result = await pending;
    expect(started).toBe(1);
    expect(result.stock?.status === 'cancelled' || result.etf?.status === 'cancelled').toBe(true);
    expect((result.stock?.cancelled ?? 0) + (result.etf?.cancelled ?? 0)).toBe(4);
  });
});
