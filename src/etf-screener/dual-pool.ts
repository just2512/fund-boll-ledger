import type { AssetType } from './types';
import { mapLimit, type BatchResult } from './batch';

export type AssetPoolStatus = 'not_selected' | 'loading' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface AssetPoolProgress {
  status: AssetPoolStatus;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  cancelled: number;
}

export interface AssetPoolOutcome<T, R> {
  selected: boolean;
  items: readonly T[];
  results: readonly BatchResult<R>[];
  progress: AssetPoolProgress;
  loadError?: unknown;
}

export interface RunAssetPoolsOptions<TStock, TEtf, R> {
  selectedAssets: readonly AssetType[];
  /** Lazy loaders ensure an unselected pool is neither loaded nor requested. */
  loadStock?: () => Promise<readonly TStock[]>;
  loadEtf?: () => Promise<readonly TEtf[]>;
  /** One shared limit is applied across both selected pools. */
  concurrency: number;
  worker: (
    assetType: AssetType,
    item: TStock | TEtf,
    index: number,
    signal?: AbortSignal,
  ) => Promise<R>;
  signal?: AbortSignal;
  onProgress?: (progress: Readonly<Record<AssetType, AssetPoolProgress>>) => void;
}

interface Task<TStock, TEtf> {
  assetType: AssetType;
  item: TStock | TEtf;
  poolIndex: number;
}

const emptyProgress = (status: AssetPoolStatus): AssetPoolProgress => ({
  status, total: 0, completed: 0, succeeded: 0, failed: 0, cancelled: 0,
});

/**
 * Run the selected stock/ETF pools through one global bounded queue.
 * Pool results and progress remain isolated; only concurrency is shared.
 */
export async function runAssetPools<TStock, TEtf, R>(
  options: RunAssetPoolsOptions<TStock, TEtf, R>,
): Promise<{
  stock: AssetPoolOutcome<TStock, R>;
  etf: AssetPoolOutcome<TEtf, R>;
}> {
  const selected = new Set(options.selectedAssets);
  if (selected.size === 0) throw new Error('至少选择一个资产池');
  if (selected.size !== options.selectedAssets.length) throw new Error('资产池选择不能重复');
  if ([...selected].some((asset) => asset !== 'stock' && asset !== 'etf')) {
    throw new Error('资产池类型无效');
  }
  if (!Number.isInteger(options.concurrency) || options.concurrency <= 0) {
    throw new Error('concurrency 必须为正整数');
  }
  if (selected.has('stock') && !options.loadStock) throw new Error('已选择股票池但未提供 loadStock');
  if (selected.has('etf') && !options.loadEtf) throw new Error('已选择 ETF 池但未提供 loadEtf');

  const stock: AssetPoolOutcome<TStock, R> = {
    selected: selected.has('stock'), items: [], results: [],
    progress: emptyProgress(selected.has('stock') ? 'loading' : 'not_selected'),
  };
  const etf: AssetPoolOutcome<TEtf, R> = {
    selected: selected.has('etf'), items: [], results: [],
    progress: emptyProgress(selected.has('etf') ? 'loading' : 'not_selected'),
  };

  const publish = () => options.onProgress?.({
    stock: { ...stock.progress },
    etf: { ...etf.progress },
  });
  publish();

  const [stockLoad, etfLoad] = await Promise.all([
    stock.selected
      ? options.loadStock!().then((items) => ({ items })).catch((error: unknown) => ({ error }))
      : Promise.resolve({ items: [] as readonly TStock[] }),
    etf.selected
      ? options.loadEtf!().then((items) => ({ items })).catch((error: unknown) => ({ error }))
      : Promise.resolve({ items: [] as readonly TEtf[] }),
  ]);

  if (stock.selected) {
    if ('error' in stockLoad) {
      stock.loadError = stockLoad.error;
      stock.progress.status = 'failed';
    } else {
      stock.items = stockLoad.items;
      stock.progress.total = stock.items.length;
      stock.progress.status = stock.items.length ? 'running' : 'completed';
    }
  }
  if (etf.selected) {
    if ('error' in etfLoad) {
      etf.loadError = etfLoad.error;
      etf.progress.status = 'failed';
    } else {
      etf.items = etfLoad.items;
      etf.progress.total = etf.items.length;
      etf.progress.status = etf.items.length ? 'running' : 'completed';
    }
  }
  publish();

  const tasks: Array<Task<TStock, TEtf>> = [];
  const poolLength = Math.max(stock.items.length, etf.items.length);
  for (let index = 0; index < poolLength; index += 1) {
    if (index < stock.items.length) {
      tasks.push({ assetType: 'stock', item: stock.items[index], poolIndex: index });
    }
    if (index < etf.items.length) {
      tasks.push({ assetType: 'etf', item: etf.items[index], poolIndex: index });
    }
  }
  const stockResults = new Array<BatchResult<R>>(stock.items.length);
  const etfResults = new Array<BatchResult<R>>(etf.items.length);
  const counted = new Set<number>();

  const markCompleted = (taskIndex: number, assetType: AssetType, kind: 'succeeded' | 'failed' | 'cancelled') => {
    if (counted.has(taskIndex)) return;
    counted.add(taskIndex);
    const progress = assetType === 'stock' ? stock.progress : etf.progress;
    progress.completed += 1;
    progress[kind] += 1;
    publish();
  };

  const batchResults = await mapLimit(tasks, options.concurrency, async (task, taskIndex, signal) => {
    try {
      const value = await options.worker(task.assetType, task.item, task.poolIndex, signal);
      markCompleted(taskIndex, task.assetType, signal?.aborted ? 'cancelled' : 'succeeded');
      return value;
    } catch (error) {
      markCompleted(taskIndex, task.assetType, signal?.aborted ? 'cancelled' : 'failed');
      throw error;
    }
  }, options.signal);

  batchResults.forEach((result, taskIndex) => {
    const task = tasks[taskIndex];
    markCompleted(taskIndex, task.assetType, !result.ok && result.cancelled === true ? 'cancelled' : result.ok ? 'succeeded' : 'failed');
    if (task.assetType === 'stock') stockResults[task.poolIndex] = result;
    else etfResults[task.poolIndex] = result;
  });

  for (const pool of [stock, etf]) {
    if (!pool.selected || pool.progress.status === 'failed') continue;
    pool.progress.status = pool.progress.cancelled > 0 ? 'cancelled' : 'completed';
  }
  stock.results = stockResults;
  etf.results = etfResults;
  publish();

  return { stock, etf };
}
