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

interface FakeIndexedDbOptions {
  failPut?: (storeName: string, key: string, value: unknown) => boolean;
}

type FakeRequest = {
  result: unknown;
  error: unknown;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
};

interface FakeDatabaseState {
  version: number;
  stores: Map<string, Map<string, unknown>>;
}

class FakeTransaction {
  oncomplete: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  error: unknown = null;
  private readonly queue: Array<() => void> = [];
  private scheduled = false;
  private aborted = false;
  private readonly snapshots: Map<string, Map<string, unknown>>;

  constructor(
    private readonly state: FakeDatabaseState,
    readonly names: string[],
    readonly mode: IDBTransactionMode,
    private readonly options: FakeIndexedDbOptions,
    readonly logOps: string[],
  ) {
    this.snapshots = new Map(names.map((name) => [name, new Map(state.stores.get(name)!)]));
  }

  enqueue(op: () => void): void {
    this.queue.push(op);
    if (!this.scheduled) {
      this.scheduled = true;
      queueMicrotask(() => this.drain());
    }
  }

  private drain(): void {
    this.scheduled = false;
    const op = this.queue.shift();
    if (!op) {
      if (!this.aborted) this.oncomplete?.();
      return;
    }
    if (this.aborted) return;
    try {
      op();
    } catch (error) {
      this.fail(error);
      return;
    }
    if (this.aborted) return;
    if (this.queue.length > 0) {
      this.scheduled = true;
      queueMicrotask(() => this.drain());
      return;
    }
    this.oncomplete?.();
  }

  fail(error: unknown): void {
    if (this.aborted) return;
    this.aborted = true;
    this.error = error;
    this.queue.length = 0;
    for (const [name, snapshot] of this.snapshots) {
      const live = this.state.stores.get(name)!;
      live.clear();
      for (const [key, value] of snapshot) live.set(key, value);
    }
    this.onabort?.();
  }

  objectStore(name: string) {
    if (!this.names.includes(name)) throw new Error(`NotFoundError: ${name}`);
    const store = this.state.stores.get(name)!;
    const makeRequest = (op: () => unknown): FakeRequest => {
      const request: FakeRequest = { result: undefined, error: null, onsuccess: null, onerror: null };
      this.enqueue(() => {
        if (this.aborted) return;
        const result = op();
        request.result = result;
        request.onsuccess?.();
      });
      return request;
    };
    const writable = () => {
      if (this.mode !== 'readwrite') throw new Error('ReadOnlyError');
    };
    return {
      get: (key: string) => {
        this.logOps.push(`get:${name}`);
        return makeRequest(() => {
          const value = store.get(String(key));
          return value === undefined ? undefined : structuredClone(value);
        });
      },
      put: (value: unknown, key: string) => {
        this.logOps.push(`put:${name}`);
        return makeRequest(() => {
          writable();
          if (this.options.failPut?.(name, String(key), value)) throw new Error('fake put failure');
          store.set(String(key), structuredClone(value));
          return key;
        });
      },
      delete: (key: string) => {
        this.logOps.push(`delete:${name}`);
        return makeRequest(() => {
          writable();
          store.delete(String(key));
        });
      },
      clear: () => {
        this.logOps.push(`clear:${name}`);
        return makeRequest(() => {
          writable();
          store.clear();
        });
      },
      getAll: () => {
        this.logOps.push(`getAll:${name}`);
        return makeRequest(() => [...store.values()].map((value) => structuredClone(value)));
      },
      getAllKeys: () => {
        this.logOps.push(`getAllKeys:${name}`);
        return makeRequest(() => [...store.keys()]);
      },
      openCursor: () => {
        this.logOps.push(`openCursor:${name}`);
        const entries = [...store.entries()];
        let index = -1;
        const request: FakeRequest = { result: undefined, error: null, onsuccess: null, onerror: null };
        const advance = () => {
          this.enqueue(() => {
            index += 1;
            if (index >= entries.length) {
              request.result = null;
              request.onsuccess?.();
              return;
            }
            const [key, value] = entries[index]!;
            request.result = {
              key,
              value: structuredClone(value),
              continue: () => advance(),
            };
            request.onsuccess?.();
          });
        };
        advance();
        return request;
      },
    };
  }
}

function createFakeIndexedDb(options: FakeIndexedDbOptions = {}) {
  const databases = new Map<string, FakeDatabaseState>();
  const log = {
    transactions: [] as Array<{ stores: string[]; mode: IDBTransactionMode; ops: string[] }>,
    openCalls: 0,
  };
  const openedDatabases: Array<{ onversionchange: ((event: IDBVersionChangeEvent) => void) | null }> = [];

  const makeDb = (name: string, state: FakeDatabaseState) => {
    const db = {
      name,
      get version() { return state.version; },
      objectStoreNames: { contains: (storeName: string) => state.stores.has(storeName) },
      createObjectStore: (storeName: string) => {
        state.stores.set(storeName, new Map());
        return {};
      },
      transaction: (stores: string | string[], mode: IDBTransactionMode = 'readonly') => {
        const names = Array.isArray(stores) ? [...stores] : [stores];
        for (const storeName of names) {
          if (!state.stores.has(storeName)) throw new Error(`NotFoundError: ${storeName}`);
        }
        const logEntry = { stores: names, mode, ops: [] as string[] };
        log.transactions.push(logEntry);
        return new FakeTransaction(state, names, mode, options, logEntry.ops);
      },
      close: () => undefined,
      onversionchange: null as ((event: IDBVersionChangeEvent) => void) | null,
    };
    openedDatabases.push(db);
    return db;
  };

  const factory = {
    open: (name: string, version = 1) => {
      log.openCalls += 1;
      const request = {
        result: undefined as unknown,
        onupgradeneeded: null as ((event: unknown) => void) | null,
        onsuccess: null as ((event: unknown) => void) | null,
        onerror: null as ((event: unknown) => void) | null,
        onblocked: null as ((event: unknown) => void) | null,
      };
      queueMicrotask(() => {
        let state = databases.get(name);
        if (!state) {
          state = { version: 0, stores: new Map() };
          databases.set(name, state);
        }
        const oldVersion = state.version;
        if (version > oldVersion) {
          state.version = version;
          request.result = makeDb(name, state);
          request.onupgradeneeded?.({ oldVersion, newVersion: version, target: request });
        } else {
          request.result = makeDb(name, state);
        }
        request.onsuccess?.({ target: request });
      });
      return request;
    },
    deleteDatabase: () => { throw new Error('fake deleteDatabase is not implemented'); },
  };

  return { factory: factory as unknown as IDBFactory, databases, log, openedDatabases };
}

async function seedLegacyHistory(
  factory: IDBFactory,
  entries: ReadonlyArray<readonly [string, unknown]>,
): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open('fund-boll-ledger-etf-history', 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('history-records')) {
        request.result.createObjectStore('history-records');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('history-records', 'readwrite');
    const store = tx.objectStore('history-records');
    for (const [key, value] of entries) store.put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  db.close();
}

function identityFor(code: string, overrides: Partial<HistoryCacheIdentity> = {}): HistoryCacheIdentity {
  return { ...identity, code, ...overrides };
}

function recordFor(
  target: HistoryCacheIdentity,
  options: { historyComplete?: boolean; nextPageEnd?: string } = {},
): HistoryCacheRecord {
  return createHistoryCacheRecord({
    identity: target,
    fetchedAt: '2026-12-07T00:00:00.000Z',
    bars: [{ date: '2026-12-04', close: 4.2 }, { date: '2026-12-07', close: 4.3 }],
    ...options,
  });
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
    const records = new Map<string, unknown>();
    const headers = new Map<string, unknown>();
    const db = {
      objectStoreNames: { contains: () => true },
      close: vi.fn(),
      onversionchange: null as ((event: IDBVersionChangeEvent) => void) | null,
      transaction: vi.fn((stores: string | string[], mode: IDBTransactionMode) => {
        const names = Array.isArray(stores) ? stores : [stores];
        const tx: {
          oncomplete: (() => void) | null;
          onerror: (() => void) | null;
          onabort: (() => void) | null;
          objectStore: (name: string) => {
            get: (key: string) => IDBRequest<unknown>;
            put: (value: unknown, key: string) => void;
            delete: (key: string) => void;
          };
        } = {
          oncomplete: null,
          onerror: null,
          onabort: null,
          objectStore: (name: string) => {
            const store = name === 'history-manifest' ? headers : records;
            return {
              get: (key) => {
                const request = { result: store.get(key), onsuccess: null as (() => void) | null, onerror: null };
                queueMicrotask(() => {
                  request.onsuccess?.();
                  tx.oncomplete?.();
                });
                return request as unknown as IDBRequest<unknown>;
              },
              put: (value, key) => {
                expect(mode).toBe('readwrite');
                expect(names).toEqual(['history-records', 'history-manifest']);
                store.set(key, value);
                queueMicrotask(() => tx.oncomplete?.());
              },
              delete: (key) => {
                store.delete(key);
                queueMicrotask(() => tx.oncomplete?.());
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

    const firstRead = driver.get('first');
    openRequest.onsuccess?.(new Event('success'));
    await expect(firstRead).resolves.toBeUndefined();
    await driver.put('second', record());
    await expect(driver.get('second')).resolves.toEqual(record());
    // The record is filed under a key that does not match its identity, so no
    // completed header entry is recorded for it.
    expect(headers.has('second')).toBe(false);

    expect(factory.open).toHaveBeenCalledTimes(1);
    expect(factory.open).toHaveBeenCalledWith('fund-boll-ledger-etf-history', 2);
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

  it('reports exact bar indices and missing entries independently within one batch', async () => {
    const driver = memoryDriver();
    const repository = createHistoryCacheRepository(driver);
    const corruptId = identityFor('510500');
    const missingId = identityFor('510600');
    await repository.save(record());
    const corrupt = recordFor(corruptId);
    driver.values.set(historyCacheIdentityKey(corruptId), {
      ...corrupt,
      bars: [corrupt.bars[0], { ...corrupt.bars[1]!, close: 0 }],
    });

    const loaded = await repository.loadMany!([identity, corruptId, missingId]);
    expect(loaded?.get(historyCacheIdentityKey(identity))).toMatchObject({ valid: true });
    expect(loaded?.get(historyCacheIdentityKey(corruptId)))
      .toEqual({ valid: false, reason: 'bar_invalid:1' });
    expect(loaded?.has(historyCacheIdentityKey(missingId))).toBe(false);
    expect(driver.getMany).toHaveBeenCalledTimes(1);
  });

  it('validates a batch entry that is present with value undefined instead of dropping it', async () => {
    const key = historyCacheIdentityKey(identity);
    const driver: HistoryCacheDriver = {
      get: vi.fn(async () => undefined),
      put: vi.fn(async () => undefined),
      getMany: vi.fn(async () => new Map<string, unknown>([[key, undefined]])),
    };
    const repository = createHistoryCacheRepository(driver);
    const loaded = await repository.loadMany!([identity]);
    expect(loaded?.has(key)).toBe(true);
    expect(loaded?.get(key)).toEqual({ valid: false, reason: 'record_not_object' });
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

describe('persisted header manifest and legacy backfill', () => {
  const HISTORY_DB = 'fund-boll-ledger-etf-history';

  function legacyFixture() {
    const validId = identityFor('510300');
    const legacyId = identityFor('510500');
    const incompleteId = identityFor('510700');
    const barCorruptId = identityFor('510800');
    const corruptKeyId = identityFor('510810');
    const invalidFlagId = identityFor('510820');
    const misplacedId = identityFor('510600');

    const valid = recordFor(validId);
    const legacyRecord = recordFor(legacyId);
    delete (legacyRecord as unknown as Record<string, unknown>).historyComplete;
    const incomplete = recordFor(incompleteId, { historyComplete: false, nextPageEnd: '20200101' });
    const barCorrupt = recordFor(barCorruptId);
    barCorrupt.bars[0] = { ...barCorrupt.bars[0]!, close: 0 };
    const corruptKey = { ...recordFor(corruptKeyId), cacheKey: `${recordFor(corruptKeyId).cacheKey}x` };
    const invalidFlag = { ...recordFor(invalidFlagId), historyComplete: 'true' as unknown as boolean };
    const misplaced = recordFor(misplacedId);
    const misplacedKey = historyCacheIdentityKey({
      ...misplacedId,
      provider: 'BaoStock',
      parserVersion: 'baostock-rust-v2',
    });

    const entries: Array<[string, unknown]> = [
      [historyCacheIdentityKey(validId), valid],
      [historyCacheIdentityKey(legacyId), legacyRecord],
      [historyCacheIdentityKey(incompleteId), incomplete],
      [historyCacheIdentityKey(barCorruptId), barCorrupt],
      [historyCacheIdentityKey(corruptKeyId), corruptKey],
      [historyCacheIdentityKey(invalidFlagId), invalidFlag],
      [misplacedKey, misplaced],
    ];
    const expected = [
      [historyCacheIdentityKey(validId), { historyComplete: true }],
      [historyCacheIdentityKey(legacyId), { historyComplete: true }],
      [historyCacheIdentityKey(incompleteId), { historyComplete: false }],
      [historyCacheIdentityKey(barCorruptId), { historyComplete: true }],
    ].sort(([a], [b]) => String(a).localeCompare(String(b))) as Array<[string, { historyComplete: boolean }]>;
    return { validId, legacyId, incompleteId, barCorruptId, corruptKeyId, invalidFlagId, misplacedKey, entries, expected, barCorrupt };
  }

  it('backfills a legacy v1 database once, filters invalid headers, and later manifests never scan full records', async () => {
    const fixture = legacyFixture();
    const fake = createFakeIndexedDb();
    await seedLegacyHistory(fake.factory, fixture.entries);
    const driver = createIndexedDbHistoryCacheDriver(fake.factory);
    const repository = createHistoryCacheRepository(driver);

    const first = await repository.loadManifest!();
    expect([...(first?.entries() ?? [])].sort(([a], [b]) => String(a).localeCompare(String(b))))
      .toEqual(fixture.expected);
    expect(first?.has(fixture.misplacedKey)).toBe(false);
    expect(first?.has(historyCacheIdentityKey(fixture.corruptKeyId))).toBe(false);
    expect(first?.has(historyCacheIdentityKey(fixture.invalidFlagId))).toBe(false);
    // Loaded through the exact same header validation as the streaming manifest.
    expect(first?.get(historyCacheIdentityKey(fixture.incompleteId)))
      .toEqual({ historyComplete: false });

    // The v1 database was upgraded in place; every full record is still stored untouched.
    const state = fake.databases.get(HISTORY_DB)!;
    expect(state.version).toBe(2);
    expect([...state.stores.keys()].sort()).toEqual(['history-manifest', 'history-records']);
    expect(state.stores.get('history-records')!.size).toBe(fixture.entries.length);
    expect(state.stores.get('history-records')!.get(historyCacheIdentityKey(fixture.validId)))
      .toEqual(recordFor(fixture.validId));
    expect(state.stores.get('history-manifest')!.size).toBe(fixture.expected.length + 1);
    const migrationTx = fake.log.transactions.find((tx) => tx.ops.includes('openCursor:history-records'));
    expect(migrationTx).toBeDefined();
    expect(migrationTx?.mode).toBe('readwrite');
    expect(migrationTx?.stores).toEqual(['history-records', 'history-manifest']);

    // Second call reads only the header store: no cursor scan, no connection reopen.
    fake.log.transactions.length = 0;
    const opensBefore = fake.log.openCalls;
    const second = await repository.loadManifest!();
    expect([...(second?.entries() ?? [])].sort(([a], [b]) => String(a).localeCompare(String(b))))
      .toEqual(fixture.expected);
    expect(fake.log.openCalls).toBe(opensBefore);
    expect(fake.log.transactions.length).toBeGreaterThan(0);
    expect(fake.log.transactions.every((tx) => !tx.stores.includes('history-records'))).toBe(true);
    expect(fake.log.transactions.flatMap((tx) => tx.ops).some((op) => op.startsWith('openCursor'))).toBe(false);
    expect(state.stores.get('history-records')!.size).toBe(fixture.entries.length);

    // A header-valid record with corrupt bars still fails full validation on read:
    // the manifest is plan metadata only and never bypasses load/loadMany validation.
    expect(second?.get(historyCacheIdentityKey(fixture.barCorruptId)))
      .toEqual({ historyComplete: true });
    const loaded = await repository.loadMany!([fixture.barCorruptId]);
    expect(loaded?.get(historyCacheIdentityKey(fixture.barCorruptId)))
      .toMatchObject({ valid: false, reason: 'bar_invalid:0' });
    await expect(repository.load(fixture.barCorruptId))
      .resolves.toMatchObject({ valid: false, reason: 'bar_invalid:0' });
    await expect(repository.load(fixture.validId))
      .resolves.toMatchObject({ valid: true });
  });

  it('keeps the persisted manifest consistent with save, overwrite, and invalid direct puts', async () => {
    const fake = createFakeIndexedDb();
    const driver = createIndexedDbHistoryCacheDriver(fake.factory);
    const repository = createHistoryCacheRepository(driver);

    // First load on an empty v2 database writes the backfill marker; later manifests are header-only.
    expect([...(await repository.loadManifest!())?.entries() ?? []]).toEqual([]);
    fake.log.transactions.length = 0;

    const completeId = identityFor('510300');
    const completeKey = historyCacheIdentityKey(completeId);
    await repository.save(recordFor(completeId));
    expect((await repository.loadManifest!())?.get(completeKey)).toEqual({ historyComplete: true });
    expect(fake.log.transactions.some((tx) =>
      tx.mode === 'readwrite'
      && tx.stores.includes('history-records')
      && tx.stores.includes('history-manifest'))).toBe(true);
    expect(fake.log.transactions.flatMap((tx) => tx.ops).some((op) => op.startsWith('openCursor'))).toBe(false);

    const partialId = identityFor('510500');
    const partialKey = historyCacheIdentityKey(partialId);
    await repository.save(recordFor(partialId, { historyComplete: false, nextPageEnd: '20200101' }));
    expect((await repository.loadManifest!())?.get(partialKey)).toEqual({ historyComplete: false });

    // Overwriting the same identity replaces its header in the same transaction.
    await repository.save(recordFor(partialId));
    expect((await repository.loadManifest!())?.get(partialKey)).toEqual({ historyComplete: true });
    await repository.save(recordFor(partialId, { historyComplete: false, nextPageEnd: '20200101' }));
    expect((await repository.loadManifest!())?.get(partialKey)).toEqual({ historyComplete: false });

    // A record stored without going through repository.save (invalid header) must
    // not leave a completed header behind.
    const rawId = identityFor('510600');
    const rawKey = historyCacheIdentityKey(rawId);
    const rawRecord = recordFor(rawId);
    await driver.put(rawKey, { ...rawRecord, cacheKey: `${rawRecord.cacheKey}x` });
    expect((await repository.loadManifest!())?.has(rawKey)).toBe(false);
    await expect(repository.load(rawId)).resolves.toMatchObject({ valid: false, reason: 'cache_key_mismatch' });
    await driver.put(rawKey, rawRecord);
    expect((await repository.loadManifest!())?.get(rawKey)).toEqual({ historyComplete: true });
  });

  it('does not leave a dirty header when either store write fails', async () => {
    let failPut: FakeIndexedDbOptions['failPut'] | undefined;
    const fake = createFakeIndexedDb({
      failPut: (storeName, key, value) => failPut?.(storeName, key, value) ?? false,
    });
    const driver = createIndexedDbHistoryCacheDriver(fake.factory);
    const repository = createHistoryCacheRepository(driver);
    await repository.loadManifest!();

    const id = identityFor('510300');
    const key = historyCacheIdentityKey(id);
    const original = recordFor(id);
    await repository.save(original);
    expect((await repository.loadManifest!())?.get(key)).toEqual({ historyComplete: true });

    // Header store write fails: the full record write rolls back with it.
    const replacement = createHistoryCacheRecord({
      identity: id,
      fetchedAt: '2026-12-08T00:00:00.000Z',
      bars: [{ date: '2026-12-04', close: 4.2 }, { date: '2026-12-07', close: 4.3 }],
    });
    failPut = (storeName) => storeName === 'history-manifest';
    await expect(repository.save(replacement)).rejects.toThrow();
    failPut = undefined;
    await expect(repository.load(id)).resolves.toEqual({ valid: true, record: original });
    expect((await repository.loadManifest!())?.get(key)).toEqual({ historyComplete: true });

    // Records store write fails: no header for the new identity is committed either.
    const newId = identityFor('510500');
    const newKey = historyCacheIdentityKey(newId);
    failPut = (storeName) => storeName === 'history-records';
    await expect(repository.save(recordFor(newId))).rejects.toThrow();
    failPut = undefined;
    expect((await repository.loadManifest!())?.has(newKey)).toBe(false);
    const records = fake.databases.get(HISTORY_DB)!.stores.get('history-records')!;
    expect(records.has(newKey)).toBe(false);
    expect(records.get(key)).toEqual(original);
  });

  it('retries an interrupted backfill on the next loadManifest instead of exposing a partial manifest', async () => {
    const fixture = legacyFixture();
    const validKey = historyCacheIdentityKey(fixture.validId);
    let failHeaderPut = true;
    const fake = createFakeIndexedDb({
      failPut: (storeName, key, value) =>
        failHeaderPut && storeName === 'history-manifest' && key === validKey && typeof value === 'object' && value !== null,
    });
    await seedLegacyHistory(fake.factory, [[validKey, recordFor(fixture.validId)]]);
    const driver = createIndexedDbHistoryCacheDriver(fake.factory);
    const repository = createHistoryCacheRepository(driver);

    await expect(repository.loadManifest!()).rejects.toThrow();
    const state = fake.databases.get(HISTORY_DB)!;
    expect(state.version).toBe(2);
    expect(state.stores.get('history-manifest')!.size).toBe(0);
    expect(state.stores.get('history-records')!.size).toBe(1);

    failHeaderPut = false;
    const manifest = await repository.loadManifest!();
    expect(manifest?.get(validKey)).toEqual({ historyComplete: true });
    expect(state.stores.get('history-manifest')!.get('__manifest-migration__')).toBe(1);
    expect(state.stores.get('history-records')!.size).toBe(1);
  });

  it('reopens the scanner-only database after a versionchange closes the connection', async () => {
    const fake = createFakeIndexedDb();
    const driver = createIndexedDbHistoryCacheDriver(fake.factory);
    await driver.get('missing');
    expect(fake.log.openCalls).toBe(1);
    fake.openedDatabases[0]!.onversionchange?.({} as IDBVersionChangeEvent);
    await driver.get('missing');
    expect(fake.log.openCalls).toBe(2);
  });

  async function seedManifest(
    factory: IDBFactory,
    entries: ReadonlyArray<readonly [string, unknown]>,
  ): Promise<void> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(HISTORY_DB, 2);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('history-records')) {
          request.result.createObjectStore('history-records');
        }
        if (!request.result.objectStoreNames.contains('history-manifest')) {
          request.result.createObjectStore('history-manifest');
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('history-manifest', 'readwrite');
      const store = tx.objectStore('history-manifest');
      for (const [key, value] of entries) store.put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  }

  it('reads only marker-verified header entries and skips corrupt persisted values', async () => {
    const fake = createFakeIndexedDb();
    const validKey = historyCacheIdentityKey(identityFor('510300'));
    const partialKey = historyCacheIdentityKey(identityFor('510500'));
    await seedManifest(fake.factory, [
      ['__manifest-migration__', 1],
      [validKey, { historyComplete: true }],
      [partialKey, { historyComplete: false }],
      ['corrupt-null', null],
      ['corrupt-array', []],
      ['corrupt-string-flag', { historyComplete: 'true' }],
      ['corrupt-number-flag', { historyComplete: 1 }],
      ['corrupt-missing-flag', {}],
    ]);
    fake.log.transactions.length = 0;
    const driver = createIndexedDbHistoryCacheDriver(fake.factory);
    const manifest = await driver.loadManifest!();
    expect([...(manifest?.entries() ?? [])].sort(([a], [b]) => String(a).localeCompare(String(b))))
      .toEqual([
        [partialKey, { historyComplete: false }],
        [validKey, { historyComplete: true }],
      ].sort(([a], [b]) => String(a).localeCompare(String(b))));
    expect(manifest?.has('__manifest-migration__')).toBe(false);
    expect(fake.log.transactions.every((tx) => tx.mode === 'readonly')).toBe(true);
  });

  it('treats a marker-only v2 header store as an empty manifest without backfill', async () => {
    const fake = createFakeIndexedDb();
    await seedManifest(fake.factory, [['__manifest-migration__', 1]]);
    fake.log.transactions.length = 0;
    const driver = createIndexedDbHistoryCacheDriver(fake.factory);
    const manifest = await driver.loadManifest!();
    expect(manifest?.size).toBe(0);
    expect(fake.log.transactions.every((tx) => tx.mode === 'readonly')).toBe(true);
    expect(fake.log.transactions.flatMap((tx) => tx.ops).some((op) => op.startsWith('openCursor'))).toBe(false);
  });

  it('falls back to a full backfill when the persisted marker is missing or invalid', async () => {
    for (const markerEntries of [
      [] as Array<readonly [string, unknown]>,
      [['__manifest-migration__', 0] as const],
      [['__manifest-migration__', '1'] as const],
    ]) {
      const fake = createFakeIndexedDb();
      const staleKey = historyCacheIdentityKey(identityFor('510300'));
      await seedManifest(fake.factory, [...markerEntries, [staleKey, { historyComplete: true }]]);
      const driver = createIndexedDbHistoryCacheDriver(fake.factory);
      const manifest = await driver.loadManifest!();
      // Stale headers are replaced by the record-derived backfill (empty records store).
      expect(manifest?.size).toBe(0);
      const headers = fake.databases.get(HISTORY_DB)!.stores.get('history-manifest')!;
      expect(headers.get('__manifest-migration__')).toBe(1);
      expect(headers.has(staleKey)).toBe(false);
      expect(headers.size).toBe(1);
    }
  });
});
