import {
  validateHistoryCacheRecord,
  type HistoryCacheIdentity,
  type HistoryCacheRecord,
  type HistoryCacheValidation,
} from './history';

const DATABASE_NAME = 'fund-boll-ledger-etf-history';
const DATABASE_VERSION = 1;
const STORE_NAME = 'history-records';

export interface HistoryCacheEntry {
  key: string;
  value: unknown;
}

export interface HistoryCacheDriver {
  get(key: string): Promise<unknown>;
  put(key: string, value: HistoryCacheRecord): Promise<void>;
  getAll?(): Promise<readonly HistoryCacheEntry[]>;
}

export interface HistoryCacheRepository {
  load(identity: HistoryCacheIdentity): Promise<HistoryCacheValidation>;
  save(record: HistoryCacheRecord): Promise<void>;
  /** One read transaction for the whole warm-cache scan; undefined when the driver cannot batch. */
  loadAll?(): Promise<ReadonlyMap<string, HistoryCacheValidation> | undefined>;
}

export function historyCacheIdentityKey(identity: HistoryCacheIdentity): string {
  return [
    identity.assetType, identity.code, identity.exchange, identity.provider,
    identity.adjustment, identity.timeframe, identity.schemaVersion, identity.parserVersion,
  ].join('|');
}

/** Durable scanner-only IndexedDB driver. It never opens or changes the ledger database. */
export function createIndexedDbHistoryCacheDriver(
  factory: IDBFactory = globalThis.indexedDB,
): HistoryCacheDriver {
  if (!factory) throw new Error('当前运行环境不支持 IndexedDB 历史缓存');

  // Keep one connection for this scanner-only database. Reopening IndexedDB
  // for every symbol/provider cache read adds thousands of avoidable open/close
  // cycles during a full-pool scan. The connection is released on versionchange.
  let connection: IDBDatabase | undefined;
  let opening: Promise<IDBDatabase> | undefined;

  const open = (): Promise<IDBDatabase> => {
    if (connection) return Promise.resolve(connection);
    if (opening) return opening;

    const pending = new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) {
          request.result.createObjectStore(STORE_NAME);
        }
      };

      let settled = false;
      const rejectOnce = (error: unknown) => {
        if (settled) return;
        settled = true;
        if (opening === pending) opening = undefined;
        reject(error);
      };

      request.onsuccess = () => {
        const db = request.result;
        // A blocked open may later succeed after the caller has already received
        // a rejection. Close that late connection so it cannot block future upgrades.
        if (settled || opening !== pending) {
          db.close();
          return;
        }
        settled = true;
        connection = db;
        opening = undefined;
        db.onversionchange = () => {
          db.close();
          if (connection === db) connection = undefined;
        };
        resolve(db);
      };
      request.onerror = () => rejectOnce(request.error ?? new Error('打开扫描历史缓存失败'));
      request.onblocked = () => rejectOnce(new Error('扫描历史缓存升级被其他窗口阻塞'));
    });

    opening = pending;
    return pending;
  };

  return {
    async get(key) {
      const db = await open();
      return new Promise<unknown>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const request = tx.objectStore(STORE_NAME).get(key);
        let value: unknown;
        request.onsuccess = () => { value = request.result; };
        request.onerror = () => reject(request.error ?? new Error('读取扫描历史缓存失败'));
        tx.oncomplete = () => resolve(value);
        tx.onerror = () => reject(tx.error ?? new Error('读取扫描历史缓存事务失败'));
        tx.onabort = () => reject(tx.error ?? new Error('读取扫描历史缓存事务已中断'));
      });
    },
    async put(key, value) {
      const db = await open();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('写入扫描历史缓存失败'));
        tx.onabort = () => reject(tx.error ?? new Error('扫描历史缓存写入事务已中断'));
      });
    },
    async getAll() {
      const db = await open();
      return new Promise<readonly HistoryCacheEntry[]>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const keysRequest = store.getAllKeys();
        const valuesRequest = store.getAll();
        let keys: IDBValidKey[] = [];
        let values: unknown[] = [];
        keysRequest.onsuccess = () => { keys = keysRequest.result; };
        valuesRequest.onsuccess = () => { values = valuesRequest.result; };
        tx.oncomplete = () => resolve(keys.map((key, index) => ({ key: String(key), value: values[index] })));
        tx.onerror = () => reject(tx.error ?? new Error('批量读取扫描历史缓存事务失败'));
        tx.onabort = () => reject(tx.error ?? new Error('批量读取扫描历史缓存事务已中断'));
      });
    },
  };
}

const DIGEST_OFFSET_BASIS = 2166136261;
const DIGEST_PRIME = 16777619;
const DIGEST_MISSING_FIELD = 0x9e3779b9;
const digestNumber = new Float64Array(1);
const digestWords = new Uint32Array(digestNumber.buffer);

function mixDigestNumber(hash: number, value: unknown): number {
  if (value === undefined) return Math.imul(hash ^ DIGEST_MISSING_FIELD, DIGEST_PRIME);
  if (typeof value !== 'number') return Number.NaN;
  digestNumber[0] = value;
  return Math.imul(Math.imul(hash ^ digestWords[0], DIGEST_PRIME) ^ digestWords[1], DIGEST_PRIME);
}

/** Compact bar-content digest: lets the memo reject changed bars without retaining them. */
function barsDigest(raw: unknown): string | undefined {
  if (raw === null || typeof raw !== 'object') return undefined;
  const bars = (raw as { bars?: unknown }).bars;
  if (!Array.isArray(bars) || bars.length === 0) return undefined;
  let hash = DIGEST_OFFSET_BASIS;
  for (const value of bars) {
    if (value === null || typeof value !== 'object') return undefined;
    const bar = value as Record<string, unknown>;
    const date = bar.date;
    if (typeof date !== 'string' || date.length !== 10) return undefined;
    for (let index = 0; index < date.length; index += 1) {
      hash = Math.imul(hash ^ date.charCodeAt(index), DIGEST_PRIME);
    }
    hash = mixDigestNumber(hash, bar.close);
    hash = mixDigestNumber(hash, bar.open);
    hash = mixDigestNumber(hash, bar.high);
    hash = mixDigestNumber(hash, bar.low);
    hash = mixDigestNumber(hash, bar.volume);
    hash = mixDigestNumber(hash, bar.amount);
    if (Number.isNaN(hash)) return undefined;
  }
  return `${hash >>> 0}:${bars.length}`;
}

type ValidationMemoEntry =
  | { fingerprint: string; digest: string; valid: true; record: Omit<HistoryCacheRecord, 'bars'> }
  | { fingerprint: string; digest: string; valid: false; reason: string };

/** Manifest validation is mandatory on both reads and writes; invalid legacy data is never reused. */
export function createHistoryCacheRepository(driver: HistoryCacheDriver): HistoryCacheRepository {
  // Cache records are immutable once written: every update gets a new fetchedAt
  // (or a new barCount/date/probe manifest). Reuse a completed validation across
  // loadAll calls only while that manifest fingerprint and bar digest are
  // unchanged, so repeat scans do not re-validate millions of already-checked
  // bars on the main thread. Only the scalar record shell is memoized: keeping
  // the preloaded bars here retained the whole warm cache between scans.
  const validationMemo = new Map<string, ValidationMemoEntry>();
  const fingerprintOf = (raw: unknown): string => {
    const record = raw !== null && typeof raw === 'object'
      ? raw as Partial<HistoryCacheRecord>
      : undefined;
    return JSON.stringify([
      record?.fetchedAt, record?.barCount, record?.firstBarDate, record?.lastBarDate,
      record?.historyComplete, record?.nextPageEnd, record?.lastSuccessfulProbeAt,
      record?.lastSuccessfulProbeTradingDate, record?.cacheKey,
    ]);
  };
  const validateWithMemo = (
    key: string,
    raw: unknown,
    expected: HistoryCacheIdentity,
  ): HistoryCacheValidation => {
    const fingerprint = fingerprintOf(raw);
    const digest = barsDigest(raw);
    const memoized = digest === undefined ? undefined : validationMemo.get(key);
    if (memoized && memoized.fingerprint === fingerprint && memoized.digest === digest) {
      if (!memoized.valid) return { valid: false, reason: memoized.reason };
      const record = raw as HistoryCacheRecord;
      return { valid: true, record: { ...memoized.record, bars: record.bars } };
    }
    const validation = validateHistoryCacheRecord(raw, expected);
    if (digest === undefined) {
      validationMemo.delete(key);
    } else if (validation.valid) {
      const { bars: _bars, ...record } = validation.record;
      validationMemo.set(key, { fingerprint, digest, valid: true, record });
    } else {
      validationMemo.set(key, { fingerprint, digest, valid: false, reason: validation.reason });
    }
    return validation;
  };

  return {
    async load(identity) {
      const key = historyCacheIdentityKey(identity);
      const raw = await driver.get(key);
      if (raw === undefined) return { valid: false, reason: 'cache_missing' };
      return validateWithMemo(key, raw, identity);
    },
    async save(record) {
      const validation = validateHistoryCacheRecord(record, record);
      if (!validation.valid) throw new Error(`拒绝写入无效扫描历史缓存：${validation.reason}`);
      await driver.put(historyCacheIdentityKey(record), validation.record);
    },
    async loadAll() {
      if (!driver.getAll) return undefined;
      const entries = await driver.getAll();
      const loaded = new Map<string, HistoryCacheValidation>();
      for (const entry of entries) {
        const record = entry.value as Partial<HistoryCacheRecord> | null;
        if (!record || typeof record !== 'object') {
          loaded.set(entry.key, { valid: false, reason: 'record_not_object' });
          continue;
        }
        const identity: HistoryCacheIdentity = {
          assetType: record.assetType as HistoryCacheIdentity['assetType'],
          code: String(record.code ?? ''),
          exchange: record.exchange as HistoryCacheIdentity['exchange'],
          provider: String(record.provider ?? ''),
          adjustment: record.adjustment as HistoryCacheIdentity['adjustment'],
          timeframe: record.timeframe as HistoryCacheIdentity['timeframe'],
          schemaVersion: Number(record.schemaVersion),
          parserVersion: String(record.parserVersion ?? ''),
        };
        loaded.set(entry.key, validateWithMemo(entry.key, entry.value, identity));
      }
      return loaded;
    },
  };
}
