import { afterEach, describe, expect, it, vi } from 'vitest';
import { runWithEastmoneyRequestLimit } from './eastmoney-request-limit';

afterEach(() => {
  vi.useRealTimers();
});

describe('Eastmoney shared request limit', () => {
  it('shares a four-request concurrency cap and 150 ms start interval', async () => {
    vi.useFakeTimers();
    const starts: number[] = [];
    let active = 0;
    let peak = 0;

    const requests = Array.from({ length: 8 }, () => runWithEastmoneyRequestLimit(undefined, async () => {
      starts.push(Date.now());
      active += 1;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => setTimeout(resolve, 600));
      active -= 1;
    }));
    const completed = Promise.all(requests);
    await vi.advanceTimersByTimeAsync(2_000);
    await completed;

    expect(starts).toHaveLength(8);
    expect(peak).toBe(4);
    for (let index = 1; index < starts.length; index += 1) {
      expect(starts[index] - starts[index - 1]).toBeGreaterThanOrEqual(150);
    }
  });

  it('removes a cancelled queued request without occupying a permit', async () => {
    vi.useFakeTimers();
    const releases: Array<() => void> = [];
    let started = 0;
    const active = Array.from({ length: 4 }, () => runWithEastmoneyRequestLimit(undefined, async () => {
      started += 1;
      await new Promise<void>((resolve) => releases.push(resolve));
    }));

    await vi.advanceTimersByTimeAsync(450);
    expect(started).toBe(4);

    const controller = new AbortController();
    const queued = runWithEastmoneyRequestLimit(controller.signal, async () => {
      started += 1;
    });
    controller.abort();
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' });

    releases.forEach((release) => release());
    await Promise.all(active);
    expect(started).toBe(4);
  });
});
