import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createHistoryCacheRecord,
  validateHistoryCacheRecord,
  type HistoryCacheIdentity,
  type HistoryCacheRecord,
} from './history';
import {
  createHistoryCacheRepository,
  createIndexedDbHistoryCacheDriver,
  historyCacheIdentityKey,
  type HistoryCacheDriver,
} from './history-cache-storage';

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
    scan: vi.fn(async (onEntry: (key: string, value: unknown) => void) => {
      for (const [key, value] of values.entries()) onEntry(key, value);
    }),
    getMany: vi.fn(async (keys: readonly string[]) => {
      const found = new Map<string, unknown>();
      for (const key of keys) if (values.has(key)) found.set(key, values.get(key));
      return found;
    }),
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

describe('bounded manifest and per-ETF cache reads', () => {
  it('exposes header-only manifest metadata without retaining bars', async () => {
    const driver = memoryDriver();
    const repository = createHistoryCacheRepository(driver);
    await repository.save(record());
    const key = [...driver.values.keys()][0];

    const manifest = await repository.loadManifest!();
    expect(manifest?.get(key)).toEqual({ historyComplete: true });
    expect(Object.keys(manifest?.get(key) ?? {})).toEqual(['historyComplete']);
    expect(driver.scan).toHaveBeenCalledTimes(1);
    expect(driver.getMany).not.toHaveBeenCalled();

    // Legacy records without the flag are treated as completed, as validateHistoryCacheRecord does.
    const legacy = { ...(driver.values.get(key) as Record<string, unknown>) };
    delete legacy.historyComplete;
    driver.values.set(key, legacy);
    expect((await repository.loadManifest!())?.get(key)).toEqual({ historyComplete: true });
  });

  it('rejects a corrupted bar body on every read even when the header manifest is unchanged', async () => {
    const driver = memoryDriver();
    const repository = createHistoryCacheRepository(driver);
    await repository.save(record());
    const key = [...driver.values.keys()][0];

    const first = await repository.loadMany!([identity]);
    expect(first?.get(key)).toMatchObject({ valid: true });

    // Header fields stay identical, so a long-lived validation memo keyed by
    // header metadata would return the stale valid result. The second read must
    // fully re-validate and reject the corrupted bar body.
    const stored = driver.values.get(key) as HistoryCacheRecord;
    driver.values.set(key, {
      ...stored,
      bars: stored.bars.map((bar, index) => (index === 0 ? { ...bar, close: 0 } : bar)),
    });
    expect((await repository.loadManifest!())?.get(key)).toEqual({ historyComplete: true });
    const second = await repository.loadMany!([identity]);
    expect(second?.get(key)).toMatchObject({ valid: false, reason: 'bar_invalid:0' });
    expect(second?.get(key)).not.toBe(first?.get(key));

    driver.values.set(key, { ...stored, fetchedAt: '2026-12-08T00:00:00.000Z', barCount: 99 });
    const third = await repository.loadMany!([identity]);
    expect(third?.get(key)).toMatchObject({ valid: false, reason: 'bar_count_mismatch' });
  });

  it('keeps invalid header records out of the manifest', async () => {
    const driver = memoryDriver();
    const repository = createHistoryCacheRepository(driver);
    await repository.save(record());
    const key = [...driver.values.keys()][0];
    const stored = driver.values.get(key) as HistoryCacheRecord;

    driver.values.set(key, { ...stored, cacheKey: stored.cacheKey + 'x' });
    expect((await repository.loadManifest!())?.has(key)).toBe(false);

    driver.values.set(key, { ...stored, historyComplete: 'true' as unknown as boolean });
    expect((await repository.loadManifest!())?.has(key)).toBe(false);

    // Incomplete without a valid page cursor is invalid, not a resumable checkpoint.
    driver.values.set(key, { ...stored, historyComplete: false });
    expect((await repository.loadManifest!())?.has(key)).toBe(false);

    driver.values.set(key, { ...stored, historyComplete: false, nextPageEnd: '20200101' });
    expect((await repository.loadManifest!())?.get(key)).toEqual({ historyComplete: false });
  });

  it('excludes manifest entries whose stored key does not match the record identity', async () => {
    const driver = memoryDriver();
    const repository = createHistoryCacheRepository(driver);
    const eastmoneyKey = historyCacheIdentityKey(identity);
    const baoStockIdentity: HistoryCacheIdentity = { ...identity, provider: 'BaoStock', parserVersion: 'baostock-rust-v2' };
    const baoStockKey = historyCacheIdentityKey(baoStockIdentity);

    // A well-formed eastmoney record filed under the BaoStock storage key must not
    // make BaoStock look like a completed cache during cold-cohort planning.
    driver.values.set(baoStockKey, record());
    const misplaced = await repository.loadManifest!();
    expect(misplaced?.has(baoStockKey)).toBe(false);
    expect(misplaced?.has(eastmoneyKey)).toBe(false);

    // The same record under its own identity key is accepted; the misplaced entry stays out.
    driver.values.set(eastmoneyKey, record());
    const matched = await repository.loadManifest!();
    expect(matched?.get(eastmoneyKey)).toEqual({ historyComplete: true });
    expect(matched?.has(baoStockKey)).toBe(false);
  });

  it('validates each batch-loaded record against its own expected identity and omits missing keys', async () => {
    const driver = memoryDriver();
    const repository = createHistoryCacheRepository(driver);
    await repository.save(record());
    const baoStockIdentity: HistoryCacheIdentity = { ...identity, provider: 'BaoStock', parserVersion: 'baostock-rust-v2' };
    await repository.save(createHistoryCacheRecord({
      identity: baoStockIdentity,
      fetchedAt: '2026-12-07T00:00:00.000Z',
      bars: [{ date: '2026-12-04', close: 4.2, open: 4.1, high: 4.3, low: 4.0, volume: 10, amount: 1000 }],
    }));
    const tencentIdentity: HistoryCacheIdentity = { ...identity, provider: '腾讯行情', parserVersion: 'tencent-kline-v1' };

    const loaded = await repository.loadMany!([identity, baoStockIdentity, tencentIdentity]);
    expect(driver.getMany).toHaveBeenCalledTimes(1);
    expect(driver.getMany).toHaveBeenCalledWith([
      'etf|510300|SH|eastmoney|none|1d|1|kline-v1',
      'etf|510300|SH|BaoStock|none|1d|1|baostock-rust-v2',
      'etf|510300|SH|腾讯行情|none|1d|1|tencent-kline-v1',
    ]);
    expect(loaded?.get(historyCacheIdentityKey(identity))).toMatchObject({ valid: true });
    // BaoStock keeps its native OHLCV fields in the validated copy; no cross-source mixing.
    const baoValidation = loaded?.get(historyCacheIdentityKey(baoStockIdentity));
    expect(baoValidation).toMatchObject({ valid: true });
    if (baoValidation?.valid) {
      expect(Object.keys(baoValidation.record.bars[0]!).sort())
        .toEqual(['amount', 'close', 'date', 'high', 'low', 'open', 'volume']);
    }
    // A missing key is absent from the batch result; callers map that to cache_missing.
    expect(loaded?.has(historyCacheIdentityKey(tencentIdentity))).toBe(false);
    expect(driver.get).not.toHaveBeenCalled();
  });

  it('rejects a record stored under another provider key during batch validation', async () => {
    const driver = memoryDriver();
    const repository = createHistoryCacheRepository(driver);
    const baoStockIdentity: HistoryCacheIdentity = { ...identity, provider: 'BaoStock', parserVersion: 'baostock-rust-v2' };
    driver.values.set(historyCacheIdentityKey(baoStockIdentity), record());

    const loaded = await repository.loadMany!([baoStockIdentity]);
    expect(loaded?.get(historyCacheIdentityKey(baoStockIdentity)))
      .toMatchObject({ valid: false, reason: 'identity_mismatch:provider' });
  });

  it('degrades to undefined manifest and batch reads when the driver has no cursor or batch support', async () => {
    const values = new Map<string, unknown>();
    const driver: HistoryCacheDriver = {
      get: vi.fn(async (key: string) => values.get(key)),
      put: vi.fn(async (key: string, value: HistoryCacheRecord) => { values.set(key, value); }),
    };
    const repository = createHistoryCacheRepository(driver);
    await expect(repository.loadManifest!()).resolves.toBeUndefined();
    await expect(repository.loadMany!([identity])).resolves.toBeUndefined();
  });
});

describe('validation lifecycle without cross-read memo', () => {
  const validate = vi.mocked(validateHistoryCacheRecord);
  beforeEach(() => validate.mockClear());

  it('revalidates every batch load without retaining earlier bars or manifests', async () => {
    const driver = memoryDriver();
    const repository = createHistoryCacheRepository(driver);
    await repository.save(record());
    const key = [...driver.values.keys()][0];
    validate.mockClear();

    const first = await repository.loadMany!([identity]);
    const firstValidation = first!.get(key);
    expect(firstValidation).toMatchObject({ valid: true });
    expect(validate).toHaveBeenCalledTimes(1);

    // Simulate IndexedDB returning fresh structured clones on the next read.
    const fresh = structuredClone(driver.values.get(key)) as HistoryCacheRecord;
    driver.values.set(key, fresh);
    const second = await repository.loadMany!([identity]);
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
    const third = await repository.loadMany!([identity]);
    expect(third!.get(key)).toMatchObject({ valid: false, reason: 'bar_count_mismatch' });
    expect(validate).toHaveBeenCalledTimes(3);
  });

  it('revalidates recovered bars instead of reusing an earlier failure', async () => {
    const driver = memoryDriver();
    const repository = createHistoryCacheRepository(driver);
    await repository.save(record());
    const key = [...driver.values.keys()][0];
    validate.mockClear();

    const warm = await repository.loadMany!([identity]);
    expect(warm!.get(key)).toMatchObject({ valid: true });
    expect(validate).toHaveBeenCalledTimes(1);

    // Same fetchedAt/barCount/date bounds/cacheKey, but one bar is corrupted.
    const corrupted = structuredClone(driver.values.get(key)) as HistoryCacheRecord;
    corrupted.bars[0].close = 0;
    driver.values.set(key, corrupted);
    const rejected = await repository.loadMany!([identity]);
    expect(rejected!.get(key)).toEqual({ valid: false, reason: 'bar_invalid:0' });
    expect(validate).toHaveBeenCalledTimes(2);

    // Restoring the valid bars revalidates instead of reusing the failure.
    driver.values.set(key, structuredClone(record()));
    const recovered = await repository.loadMany!([identity]);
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

describe('IndexedDB driver cursor and batch transactions', () => {
  it('streams stored records through a cursor and batch-reads keys in one transaction', async () => {
    const values = new Map<string, unknown>([
      ['etf|510300|SH|eastmoney|none|1d|1|kline-v1', { historyComplete: true }],
      ['etf|510300|SH|BaoStock|none|1d|1|kline-v1', { historyComplete: false }],
    ]);
    const modes: IDBTransactionMode[] = [];
    const db = {
      objectStoreNames: { contains: () => true },
      close: vi.fn(),
      onversionchange: null as ((event: IDBVersionChangeEvent) => void) | null,
      transaction: vi.fn((_store: string, mode: IDBTransactionMode) => {
        modes.push(mode);
        const tx: {
          oncomplete: (() => void) | null;
          onerror: (() => void) | null;
          onabort: (() => void) | null;
          objectStore: () => {
            openCursor: () => IDBRequest<IDBCursorWithValue | null>;
            get: (key: string) => IDBRequest<unknown>;
          };
        } = {
          oncomplete: null,
          onerror: null,
          onabort: null,
          objectStore: () => {
            const entries = [...values.entries()];
            let cursorIndex = -1;
            let pendingGets = 0;
            return {
              openCursor: () => {
                const request = { result: null as unknown, onsuccess: null as (() => void) | null, onerror: null };
                const advance = () => {
                  cursorIndex += 1;
                  if (cursorIndex < entries.length) {
                    const [key, value] = entries[cursorIndex]!;
                    request.result = { key, value, continue: () => queueMicrotask(advance) };
                    request.onsuccess?.();
                  } else {
                    request.result = null;
                    request.onsuccess?.();
                    tx.oncomplete?.();
                  }
                };
                queueMicrotask(advance);
                return request as unknown as IDBRequest<IDBCursorWithValue | null>;
              },
              get: (key: string) => {
                pendingGets += 1;
                const request = { result: values.get(key), onsuccess: null as (() => void) | null, onerror: null };
                queueMicrotask(() => {
                  request.onsuccess?.();
                  pendingGets -= 1;
                  if (pendingGets === 0) tx.oncomplete?.();
                });
                return request as unknown as IDBRequest<unknown>;
              },
            };
          },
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

    const seen: Array<[string, unknown]> = [];
    const scanning = driver.scan!((key, value) => { seen.push([key, value]); });
    openRequest.onsuccess?.(new Event('success'));
    await scanning;
    expect(seen).toEqual([...values.entries()]);

    const batch = await driver.getMany!([...values.keys(), 'etf|510300|SH|腾讯行情|none|1d|1|kline-v1']);
    expect([...batch.entries()]).toEqual([...values.entries()]);
    expect(batch.has('etf|510300|SH|腾讯行情|none|1d|1|kline-v1')).toBe(false);
    expect(modes).toEqual(['readonly', 'readonly']);
    expect(db.transaction).toHaveBeenCalledTimes(2);
    expect(factory.open).toHaveBeenCalledTimes(1);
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
