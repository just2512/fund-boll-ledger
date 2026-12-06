/** ETF 扫描器 —— P2 有界并发 / 逐只失败隔离 / 断点续跑（§5.5）。 */

export type BatchResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: unknown; cancelled?: boolean };

/** 队列中尚未启动的任务在取消后以独立 cancelled 状态返回。 */
export class BatchAbortedError extends Error {
  constructor() {
    super('批量任务已取消');
    this.name = 'AbortError';
  }
}

/**
 * 有界并发 map：最多同时 `limit` 个 worker，逐只隔离错误（返回 ok:false 而非 throw 整个批）。
 * 结果顺序与 items 顺序一致。signal 取消后不再启动新任务；运行中的 worker 收到同一 signal，
 * 应将其传给 fetch 等可取消操作。函数等待运行中的 worker 退出，再返回逐项结果。
 */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number, signal?: AbortSignal) => Promise<R>,
  signal?: AbortSignal,
): Promise<Array<BatchResult<R>>> {
  if (!Number.isInteger(limit) || limit <= 0) throw new Error('limit 必须为正整数');
  const results = new Array<BatchResult<R>>(items.length);
  let next = 0;

  function markRemainingCancelled(): void {
    while (next < items.length) {
      results[next] = { ok: false, error: new BatchAbortedError(), cancelled: true };
      next += 1;
    }
  }

  async function run(): Promise<void> {
    for (;;) {
      if (signal?.aborted) {
        markRemainingCancelled();
        return;
      }
      const i = next;
      next += 1;
      if (i >= items.length) return;
      try {
        const value = await worker(items[i], i, signal);
        results[i] = signal?.aborted
          ? { ok: false, error: new BatchAbortedError(), cancelled: true }
          : { ok: true, value };
      } catch (error) {
        results[i] = signal?.aborted
          ? { ok: false, error: new BatchAbortedError(), cancelled: true }
          : { ok: false, error };
      }
    }
  }

  const pool = Array.from({ length: Math.min(limit, items.length) }, () => run());
  await Promise.all(pool);
  return results;
}

/** 断点续跑规划：给定全市场缓存键与「已缓存」判定，返回仍需抓取的键。 */
export function planResume(args: { universeKeys: readonly string[]; isDone: (key: string) => boolean }): {
  remaining: string[];
  doneCount: number;
} {
  const remaining: string[] = [];
  let doneCount = 0;
  for (const key of args.universeKeys) {
    if (args.isDone(key)) doneCount += 1;
    else remaining.push(key);
  }
  return { remaining, doneCount };
}
