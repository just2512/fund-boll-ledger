import { BatchAbortedError, mapLimit, type BatchResult } from './batch';
import type { AssetType } from './types';

export interface PoolProgress {
  assetType: AssetType;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  cancelled: number;
}

export interface AssetPoolResult<R> extends PoolProgress {
  status: 'completed' | 'cancelled' | 'load_failed';
  results: Array<BatchResult<R>>;
  loadError?: string;
}

export class NoAssetsSelectedError extends Error {
  constructor() {
    super('至少选择一个资产池后才能刷新扫描');
    this.name = 'NoAssetsSelectedError';
  }
}

interface Waiter {
  signal?: AbortSignal;
  resolve: (release: () => void) => void;
  reject: (error: unknown) => void;
  onAbort?: () => void;
}

/** FIFO semaphore shared by all selected asset pools in one refresh operation. */
function createGlobalLimiter(limit: number) {
  if (!Number.isInteger(limit) || limit < 1) throw new Error('maxConcurrent 必须为正整数');
  let active = 0;
  const queue: Waiter[] = [];

  const makeRelease = () => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      while (queue.length > 0) {
        const next = queue.shift()!;
        if (next.signal?.aborted) {
          if (next.onAbort) next.signal.removeEventListener('abort', next.onAbort);
          next.reject(new BatchAbortedError());
          continue;
        }
        if (next.onAbort) next.signal?.removeEventListener('abort', next.onAbort);
        next.resolve(makeRelease());
        return;
      }
      active -= 1;
    };
  };

  function acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(new BatchAbortedError());
    if (active < limit) {
      active += 1;
      return Promise.resolve(makeRelease());
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = { signal, resolve, reject };
      if (signal) {
        waiter.onAbort = () => {
          const index = queue.indexOf(waiter);
          if (index >= 0) queue.splice(index, 1);
          reject(new BatchAbortedError());
        };
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
      queue.push(waiter);
    });
  }

  return async function run<T>(task: (signal?: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await acquire(signal);
    try {
      if (signal?.aborted) throw new BatchAbortedError();
      return await task(signal);
    } finally {
      release();
    }
  };
}

export interface DualPoolScanOptions<T, R> {
  selectedAssets: readonly AssetType[];
  maxConcurrent: number;
  signal?: AbortSignal;
  loadPool: (assetType: AssetType, signal?: AbortSignal) => Promise<readonly T[]>;
  scanOne: (assetType: AssetType, item: T, index: number, signal?: AbortSignal) => Promise<R>;
  onProgress?: (progress: PoolProgress) => void;
}

/**
 * Runs only selected pools concurrently. Pool loading and item scans both share
 * one FIFO global limiter; each pool reports independent progress and failures.
 */
export async function runDualAssetPools<T, R>(
  options: DualPoolScanOptions<T, R>,
): Promise<Partial<Record<AssetType, AssetPoolResult<R>>>> {
  const selected = [...new Set(options.selectedAssets)];
  if (selected.length === 0) throw new NoAssetsSelectedError();
  const runLimited = createGlobalLimiter(options.maxConcurrent);

  const runPool = async (assetType: AssetType): Promise<AssetPoolResult<R>> => {
    let items: readonly T[];
    try {
      items = await runLimited((signal) => options.loadPool(assetType, signal), options.signal);
    } catch (error) {
      const cancelled = options.signal?.aborted === true || error instanceof BatchAbortedError;
      const result: AssetPoolResult<R> = {
        assetType, status: cancelled ? 'cancelled' : 'load_failed',
        total: 0, completed: 0, succeeded: 0, failed: 0, cancelled: 0,
        results: [], ...(cancelled ? {} : { loadError: String(error) }),
      };
      options.onProgress?.(result);
      return result;
    }

    let completed = 0;
    let succeeded = 0;
    let failed = 0;
    let cancelled = 0;
    const results = await mapLimit(items, options.maxConcurrent, async (item, index, signal) => {
      let ok = false;
      let wasCancelled = false;
      try {
        const value = await runLimited((sharedSignal) => options.scanOne(assetType, item, index, sharedSignal), signal);
        ok = true;
        return value;
      } catch (error) {
        wasCancelled = signal?.aborted === true || error instanceof BatchAbortedError;
        throw error;
      } finally {
        completed += 1;
        if (ok) succeeded += 1;
        else if (wasCancelled) cancelled += 1;
        else failed += 1;
        options.onProgress?.({ assetType, total: items.length, completed, succeeded, failed, cancelled });
      }
    }, options.signal);

    // mapLimit marks tasks that never started after cancellation. Include them in final progress.
    const counted = succeeded + failed + cancelled;
    if (counted < results.length) {
      cancelled += results.length - counted;
      completed += results.length - counted;
      options.onProgress?.({ assetType, total: items.length, completed, succeeded, failed, cancelled });
    }

    return {
      assetType,
      status: cancelled > 0 ? 'cancelled' : 'completed',
      total: items.length, completed, succeeded, failed, cancelled, results,
    };
  };

  const entries = await Promise.all(selected.map(async (assetType) => [assetType, await runPool(assetType)] as const));
  return Object.fromEntries(entries) as Partial<Record<AssetType, AssetPoolResult<R>>>;
}
