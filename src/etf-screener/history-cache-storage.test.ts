import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createHistoryCacheRecord,
  validateHistoryCacheRecord,
  type HistoryCacheIdentity,
  type HistoryCacheRecord,
} from './history';
import { createHistoryCacheRepository, createIndexedDbHistoryCacheDriver, type HistoryCacheDriver } from './history-cache-storage';

vi.mock('./history', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./history')>();
  return { ...actual, validateHistoryCacheRecord: vi.fn(actual.validateHistoryCacheRecord) };
});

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
    getAll: vi.fn(async () => [...values.entries()].map(([key, value]) => ({ key, value }))),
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

  it('returns equivalent validation through load and loadAll', async () => {
    const driver = memoryDriver();
    const repository = createHistoryCacheRepository(driver);
    await repository.save(record());
    const key = [...driver.values.keys()][0];
    const single = await repository.load(identity);
    const batch = await repository.loadAll!();
    expect(single).toMatchObject({ valid: true });
    expect(batch!.get(key)).toEqual(single);

    const corrupted = structuredClone(driver.values.get(key)) as HistoryCacheRecord;
    corrupted.bars[0].close = 0;
    driver.values.set(key, corrupted);
    const invalidSingle = await repository.load(identity);
    const invalidBatch = await repository.loadAll!();
    expect(invalidSingle).toEqual({ valid: false, reason: 'bar_invalid:0' });
    expect(invalidBatch!.get(key)).toEqual(invalidSingle);
  });


  it('reuses one open connection across cache reads and writes', async () => {
    const values = new Map<string, unknown>();
    const db = {
      objectStoreNames: { contains: () => true },
      close: vi.fn(),
      onversionchange: null as ((event: IDBVersionChangeEvent) => void) | null,
      transaction: vi.fn((_store: string, mode: IDBTransactionMode) => {
        const tx: {
          oncomplete: (() => void) | null;
          onerror: (() => void) | null;
          onabort: (() => void) | null;
          objectStore: () => {
            get: (key: string) => IDBRequest<unknown>;
            put: (value: unknown, key: string) => void;
          };
        } = {
          oncomplete: null,
          onerror: null,
          onabort: null,
          objectStore: () => ({
            get: (key) => {
              const request = { result: values.get(key), onsuccess: null as (() => void) | null, onerror: null };
              queueMicrotask(() => {
                request.onsuccess?.();
                tx.oncomplete?.();
              });
              return request as unknown as IDBRequest<unknown>;
            },
            put: (value, key) => {
              expect(mode).toBe('readwrite');
              values.set(key, value);
              queueMicrotask(() => tx.oncomplete?.());
            },
          }),
        };
        return tx as unknown as IDBTransaction;
      }),
    } as unknown as IDBDatabase;
    const openRequest = {
      result: db,
      onupgradeneeded: null,
      onsuccess: null as ((event: Event) => void) | null,
      onerror: null,
      onblocked: null,
    } as unknown as IDBOpenDBRequest;
    const factory = { open: vi.fn(() => openRequest) } as unknown as IDBFactory;
    const driver = createIndexedDbHistoryCacheDriver(factory);

    const firstRead = driver.get('first');
    openRequest.onsuccess?.(new Event('success'));
    await expect(firstRead).resolves.toBeUndefined();
    await driver.put('second', record());
    await expect(driver.get('second')).resolves.toEqual(record());

    expect(factory.open).toHaveBeenCalledTimes(1);
    expect(db.transaction).toHaveBeenCalledTimes(3);
    expect(db.close).not.toHaveBeenCalled();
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

describe('validation lifecycle without cross-read memo', () => {
  const validate = vi.mocked(validateHistoryCacheRecord);
  beforeEach(() => validate.mockClear());

  it('revalidates every loadAll without retaining earlier bars or manifests', async () => {
    const driver = memoryDriver();
    const repository = createHistoryCacheRepository(driver);
    await repository.save(record());
    const key = [...driver.values.keys()][0];
    validate.mockClear();

    const first = await repository.loadAll!();
    const firstValidation = first!.get(key);
    expect(firstValidation).toMatchObject({ valid: true });
    expect(validate).toHaveBeenCalledTimes(1);

    // Simulate IndexedDB returning fresh structured clones on the next read.
    const fresh = structuredClone(driver.values.get(key)) as HistoryCacheRecord;
    driver.values.set(key, fresh);
    const second = await repository.loadAll!();
    const secondValidation = second!.get(key);
    expect(secondValidation).toEqual(firstValidation);
    expect(secondValidation).not.toBe(firstValidation);
    expect(validate).toHaveBeenCalledTimes(2);
    expect((secondValidation as { valid: true; record: HistoryCacheRecord }).record.bars).toBe(fresh.bars);

    driver.values.set(key, {
      ...(driver.values.get(key) as HistoryCacheRecord),
      fetchedAt: '2026-12-08T00:00:00.000Z',
      barCount: 99,
    });
    const third = await repository.loadAll!();
    expect(third!.get(key)).toMatchObject({ valid: false, reason: 'bar_count_mismatch' });
    expect(validate).toHaveBeenCalledTimes(3);
  });

  it('rejects bar corruption even when the manifest fingerprint is unchanged', async () => {
    const driver = memoryDriver();
    const repository = createHistoryCacheRepository(driver);
    await repository.save(record());
    const key = [...driver.values.keys()][0];
    validate.mockClear();

    const warm = await repository.loadAll!();
    expect(warm!.get(key)).toMatchObject({ valid: true });
    expect(validate).toHaveBeenCalledTimes(1);

    // Same fetchedAt/barCount/date bounds/cacheKey, but one bar is corrupted.
    const corrupted = structuredClone(driver.values.get(key)) as HistoryCacheRecord;
    corrupted.bars[0].close = 0;
    driver.values.set(key, corrupted);
    const rejected = await repository.loadAll!();
    expect(rejected!.get(key)).toEqual({ valid: false, reason: 'bar_invalid:0' });
    expect(validate).toHaveBeenCalledTimes(2);

    // Restoring the valid bars revalidates instead of reusing the failure.
    driver.values.set(key, structuredClone(record()));
    const recovered = await repository.loadAll!();
    expect(recovered!.get(key)).toMatchObject({ valid: true });
    expect(validate).toHaveBeenCalledTimes(3);
  });

  it('does not retain invalid records across repeated load calls', async () => {
    const driver = memoryDriver();
    const repository = createHistoryCacheRepository(driver);
    await repository.save(record());
    const key = [...driver.values.keys()][0];
    validate.mockClear();

    driver.values.set(key, { ...record(), barCount: 99 });
    await expect(repository.load(identity)).resolves.toEqual({
      valid: false, reason: 'bar_count_mismatch',
    });
    await expect(repository.load(identity)).resolves.toEqual({
      valid: false, reason: 'bar_count_mismatch',
    });
    expect(validate).toHaveBeenCalledTimes(2);

    driver.values.set(key, record());
    await expect(repository.load(identity)).resolves.toMatchObject({ valid: true });
    expect(validate).toHaveBeenCalledTimes(3);
  });
});


describe('OHLCV cache storage roundtrip', () => {
  it('preserves OHLCV fields through driver serialization and repository validation', async () => {
    const stored = new Map<string, string>();
    const driver: HistoryCacheDriver = {
      get: vi.fn(async (key: string) => {
        const raw = stored.get(key);
        return raw === undefined ? undefined : JSON.parse(raw);
      }),
      put: vi.fn(async (key: string, value: HistoryCacheRecord) => {
        stored.set(key, JSON.stringify(value));
      }),
    };
    const repository = createHistoryCacheRepository(driver);
    const value = createHistoryCacheRecord({
      identity: { ...identity, parserVersion: 'eastmoney-kline-v2' },
      fetchedAt: '2026-12-07T00:00:00.000Z',
      bars: [
        { date: '2026-12-04', close: 4.2, open: 4.1, high: 4.25, low: 4.05, volume: 1000, amount: 4_200_000 },
        { date: '2026-12-07', close: 4.3, open: 4.2, high: 4.35, low: 4.15, volume: 1200, amount: 5_160_000 },
      ],
    });
    await repository.save(value);
    const loaded = await repository.load({ ...identity, parserVersion: 'eastmoney-kline-v2' });
    expect(loaded).toEqual({ valid: true, record: value });
  });
});
