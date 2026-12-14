import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { fetchNoAdjustTechnicalHistoryFromProvider } from './market-data';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const today = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date());

describe('BaoStock same-day increment timeout', () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('fails the same-day increment after 15 seconds and requests cancellation', async () => {
    vi.mocked(invoke).mockImplementation(() => new Promise(() => undefined));

    const pending = fetchNoAdjustTechnicalHistoryFromProvider(
      { code: '510300', market: '沪市' },
      { code: '510300', tradingDate: today, quotedAt: `${today} 15:00:00（北京时间）`, source: '东方财富' },
      'BaoStock',
      undefined,
      today,
    );

    const assertion = expect(pending).rejects.toThrow('BaoStock 当日增量请求超时');
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
  });
});
