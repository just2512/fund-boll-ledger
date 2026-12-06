import { describe, it, expect } from 'vitest';
import { mapLimit, planResume } from './batch';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('P2 有界并发 / 逐只隔离 / 断点续跑（§5.5）', () => {
  it('mapLimit：并发不超过 limit，结果顺序与输入一致', async () => {
    let active = 0;
    let peak = 0;
    const worker = async (n: number) => {
      active += 1;
      peak = Math.max(peak, active);
      await sleep(15);
      active -= 1;
      return n * 10;
    };
    const results = await mapLimit([1, 2, 3, 4, 5], 2, worker);
    expect(peak).toBeLessThanOrEqual(2);
    expect(results.map((r) => (r.ok ? r.value : -1))).toEqual([10, 20, 30, 40, 50]);
  });

  it('mapLimit：单只失败不炸全批，其余照常返回', async () => {
    const results = await mapLimit([1, 2, 3], 3, async (n) => {
      if (n === 2) throw new Error('boom');
      return n;
    });
    expect(results[0]).toEqual({ ok: true, value: 1 });
    expect(results[1].ok).toBe(false);
    expect(results[2]).toEqual({ ok: true, value: 3 });
  });

  it('mapLimit：空输入返回空数组', async () => {
    expect(await mapLimit([], 3, async (n) => n)).toEqual([]);
  });

  it('mapLimit：limit <= 0 抛错', async () => {
    await expect(mapLimit([1], 0, async (n) => n)).rejects.toThrow(/正整数/);
  });

  it('planResume：跳过已缓存键，返回仍待抓的键', () => {
    const doneSet = new Set(['510300|SH|done', '159915|SZ|done']);
    const universe = ['510300|SH|done', '159915|SZ|done', '512880|SH|todo', '588000|SH|todo'];
    expect(planResume({ universeKeys: universe, isDone: (k) => doneSet.has(k) })).toEqual({
      remaining: ['512880|SH|todo', '588000|SH|todo'],
      doneCount: 2,
    });
  });
});