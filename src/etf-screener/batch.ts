/** ETF 扫描器 —— P2 有界并发 / 逐只失败隔离 / 断点续跑（§5.5）。
 *
 * 纯函数 / 异步编排，不请求网络、不写文件。fetch 适配器、退避策略由调用方注入；
 * 这里只负责「最多 N 个并发」「单只失败不炸全批」「已缓存键跳过续跑」。
 */

export type BatchResult<T> = { ok: true; value: T } | { ok: false; error: unknown };

/**
 * 有界并发 map：最多同时 `limit` 个 worker，逐只隔离错误（返回 ok:false 而非 throw 整个批）。
 * 结果顺序与 items 顺序一致。
 */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<Array<BatchResult<R>>> {
  if (limit <= 0) throw new Error('limit 必须为正整数');
  const results = new Array<BatchResult<R>>(items.length);
  let next = 0;

  async function run(): Promise<void> {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= items.length) return;
      try {
        results[i] = { ok: true, value: await worker(items[i], i) };
      } catch (error) {
        results[i] = { ok: false, error };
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