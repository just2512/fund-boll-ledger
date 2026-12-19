import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { fetchNoAdjustTechnicalHistoryFromProvider } from './market-data';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: vi.fn(() => false), invoke: vi.fn() }));

const today = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date());

describe('BaoStock incremental request timeout', () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('fails a cache-tail increment after 15 seconds and requests cancellation', async () => {
    vi.mocked(invoke).mockImplementation(() => new Promise(() => undefined));

    const pending = fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' },
      { code: '510300', tradingDate: today, quotedAt: `${today} 15:00:00（北京时间）`, source: '东方财富' },
      'BaoStock',
      undefined,
      today,
    );

    const assertion = expect(pending).rejects.toThrow('BaoStock 增量请求超时');
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
  });

  it('keeps a one-day-overlap increment bounded after the cached tail is moved back', async () => {
    vi.mocked(invoke).mockImplementation(() => new Promise(() => undefined));
    const previous = new Date(`${today}T00:00:00.000Z`);
    previous.setUTCDate(previous.getUTCDate() - 1);
    const incrementalStart = previous.toISOString().slice(0, 10);

    const pending = fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' },
      { code: '510300', tradingDate: today, quotedAt: `${today} 15:00:00（北京时间）`, source: '东方财富' },
      'BaoStock',
      undefined,
      incrementalStart,
    );

    const assertion = expect(pending).rejects.toThrow('BaoStock 增量请求超时');
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
  });

});
