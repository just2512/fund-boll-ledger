import { describe, expect, it, vi } from 'vitest';
import { createHistoryCacheRecord, type HistoryCacheIdentity, type HistoryCacheRecord } from './history';
import { createHistoryCacheRepository, createIndexedDbHistoryCacheDriver, type HistoryCacheDriver } from './history-cache-storage';

const identity: HistoryCacheIdentity = {
  assetType: 'etf', code: '510300', exchange: 'SH', provider: 'eastmoney',
  adjustment: 'none', timeframe: '1d', schemaVersion: 1, parserVersion: 'kline-v1',
};
const record = (): HistoryCacheRecord => createHistoryCacheRecord({
  identity,
  fetchedAt: '2026-12-07T00:00:00.000Z',
  bars: [{ date: '2026-12-04', close: 4.2 }, { date: '2026-12-07', close: 4.3 }],
});

function memoryDriver(): HistoryCacheDriver & { values: Map<string, unknown> } {
  const values = new Map<string, unknown>();
  return {
    values,
    get: vi.fn(async (key: string) => values.get(key)),
    put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
  };
}

describe('scanner history cache repository', () => {
  it('returns missing without manufacturing an empty history', async () => {
    const driver = memoryDriver();
    const repository = createHistoryCacheRepository(driver);
    await expect(repository.load(identity)).resolves.toEqual({ valid: false, reason: 'cache_missing' });
  });

  it('persists and reloads a validated record under its full identity', async () => {
    const driver = memoryDriver();
    const repository = createHistoryCacheRepository(driver);
    const value = record();
    await repository.save(value);
    await expect(repository.load(identity)).resolves.toEqual({ valid: true, record: value });
    expect(driver.put).toHaveBeenCalledTimes(1);
    expect(driver.get).toHaveBeenCalledTimes(1);
  });

  it('rejects a record whose source or adjustment differs from the requested identity', async () => {
    const driver = memoryDriver();
    const repository = createHistoryCacheRepository(driver);
    await repository.save(record());
    await expect(repository.load({ ...identity, provider: 'other-provider' }))
      .resolves.toEqual({ valid: false, reason: 'cache_missing' });
    const corrupted = { ...record(), adjustment: 'qfq' };
    driver.values.set('etf|510300|SH|eastmoney|none|1d|1|kline-v1', corrupted);
    await expect(repository.load(identity)).resolves.toMatchObject({
      valid: false, reason: 'identity_mismatch:adjustment',
    });
  });

  it('refuses to persist an invalid manifest', async () => {
    const driver = memoryDriver();
    const repository = createHistoryCacheRepository(driver);
    await expect(repository.save({ ...record(), barCount: 99 })).rejects.toThrow('拒绝写入无效');
    expect(driver.put).not.toHaveBeenCalled();
  });


  it('closes a database connection if a blocked open later succeeds', async () => {
    const db = { close: vi.fn(), onversionchange: null } as unknown as IDBDatabase;
    const request = {
      result: db,
      onupgradeneeded: null,
      onblocked: null,
      onerror: null,
      onsuccess: null,
    } as unknown as IDBOpenDBRequest;
    const factory = { open: vi.fn(() => request) } as unknown as IDBFactory;
    const driver = createIndexedDbHistoryCacheDriver(factory);

    const read = driver.get('etf|510300|SH|eastmoney|none|1d|1|kline-v1');
    request.onblocked?.(new Event('blocked') as IDBVersionChangeEvent);
    await expect(read).rejects.toThrow('扫描历史缓存升级被其他窗口阻塞');

    // The request can still complete after onblocked; its connection must be closed.
    request.onsuccess?.(new Event('success'));
    expect(db.close).toHaveBeenCalledTimes(1);
  });
});
