import {
  makeHistoryCacheKey,
  validateHistoryCacheRecord,
  type HistoryCacheIdentity,
  type HistoryCacheRecord,
  type HistoryCacheValidation,
} from './history';
import { isIsoDate } from '../iso-date';

const DATABASE_NAME = 'fund-boll-ledger-etf-history';
// Version 2 adds the scanner-only header manifest store; version 1 databases are
// upgraded in place and their existing full records are kept untouched.
const DATABASE_VERSION = 2;
const STORE_NAME = 'history-records';
const MANIFEST_STORE_NAME = 'history-manifest';
// Identity keys always contain '|', so this reserved key cannot collide with one.
// Its presence marks that the header store was backfilled from every record.
const MANIFEST_MIGRATION_KEY = '__manifest-migration__';
const MANIFEST_MIGRATION_VERSION = 1;

/** Header-only cache metadata kept in the whole-market scan manifest; bars are never retained. */
export interface HistoryCacheManifestEntry {
  historyComplete: boolean;
}
export type HistoryCacheManifest = ReadonlyMap<string, HistoryCacheManifestEntry>;

export interface HistoryCacheDriver {
  get(key: string): Promise<unknown>;
  put(key: string, value: HistoryCacheRecord): Promise<void>;
  /** Stream every stored record one at a time so a pool-wide manifest never retains all bars. */
  scan?(onEntry: (key: string, value: unknown) => void): Promise<void>;
  /** Read several records in one readonly transaction (one ETF's provider caches). */
  getMany?(keys: readonly string[]): Promise<ReadonlyMap<string, unknown>>;
  /**
   * Read the persisted header-only manifest. A driver that keeps no header store
   * omits this method so callers fall back to the streaming scan.
   */
  loadManifest?(): Promise<HistoryCacheManifest | undefined>;
}

export interface HistoryCacheRepository {
  load(identity: HistoryCacheIdentity): Promise<HistoryCacheValidation>;
  save(record: HistoryCacheRecord): Promise<void>;
  /** Header-only scan-plan metadata; undefined when the driver cannot stream records. */
  loadManifest?(): Promise<HistoryCacheManifest | undefined>;
  /** Batch-load one ETF's provider caches in a single transaction; undefined when unsupported. */
  loadMany?(identities: readonly HistoryCacheIdentity[]): Promise<ReadonlyMap<string, HistoryCacheValidation> | undefined>;
}

export function historyCacheIdentityKey(identity: HistoryCacheIdentity): string {
  return [
    identity.assetType, identity.code, identity.exchange, identity.provider,
    identity.adjustment, identity.timeframe, identity.schemaVersion, identity.parserVersion,
  ].join('|');
}

function isPersistedManifestEntry(value: unknown): value is HistoryCacheManifestEntry {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && typeof (value as { historyComplete?: unknown }).historyComplete === 'boolean';
}

/** Read the header store in one readonly transaction; undefined until the one-time backfill ran. */
function readPersistedManifest(db: IDBDatabase): Promise<HistoryCacheManifest | undefined> {
  return new Promise<HistoryCacheManifest | undefined>((resolve, reject) => {
    const tx = db.transaction(MANIFEST_STORE_NAME, 'readonly');
    const store = tx.objectStore(MANIFEST_STORE_NAME);
    const markerRequest = store.get(MANIFEST_MIGRATION_KEY);
    const keysRequest = store.getAllKeys();
    const valuesRequest = store.getAll();
    let marker: unknown;
    let keys: unknown[] = [];
    let values: unknown[] = [];
    markerRequest.onsuccess = () => { marker = markerRequest.result; };
    keysRequest.onsuccess = () => { keys = keysRequest.result; };
    valuesRequest.onsuccess = () => { values = valuesRequest.result; };
    tx.oncomplete = () => {
      if (marker !== MANIFEST_MIGRATION_VERSION) {
        resolve(undefined);
        return;
      }
      const manifest = new Map<string, HistoryCacheManifestEntry>();
      for (let index = 0; index < keys.length; index += 1) {
        const key = keys[index];
        if (key === MANIFEST_MIGRATION_KEY) continue;
        const value = values[index];
        if (isPersistedManifestEntry(value)) manifest.set(String(key), { historyComplete: value.historyComplete });
      }
      resolve(manifest);
    };
    tx.onerror = () => reject(tx.error ?? new Error('读取扫描历史缓存头清单事务失败'));
    tx.onabort = () => reject(tx.error ?? new Error('读取扫描历史缓存头清单事务已中断'));
  });
}

/**
 * One-time backfill from the full records. It validates each record header with the
 * same cacheManifestEntryOf rules as the streaming manifest, atomically replaces the
 * header store, and only then writes the migration marker, so an interrupted backfill
 * is retried on the next loadManifest instead of leaving a partial manifest.
 */
function backfillPersistedManifest(db: IDBDatabase): Promise<HistoryCacheManifest> {
  return new Promise<HistoryCacheManifest>((resolve, reject) => {
    const manifest = new Map<string, HistoryCacheManifestEntry>();
    const tx = db.transaction([STORE_NAME, MANIFEST_STORE_NAME], 'readwrite');
    const headers = tx.objectStore(MANIFEST_STORE_NAME);
    headers.clear();
    const request = tx.objectStore(STORE_NAME).openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        headers.put(MANIFEST_MIGRATION_VERSION, MANIFEST_MIGRATION_KEY);
        return;
      }
      const key = String(cursor.key);
      const entry = cacheManifestEntryOf(key, cursor.value);
      if (entry) {
        headers.put(entry, key);
        manifest.set(key, entry);
      }
      cursor.continue();
    };
    request.onerror = () => reject(request.error ?? new Error('迁移扫描历史缓存头清单失败'));
    tx.oncomplete = () => resolve(manifest);
    tx.onerror = () => reject(tx.error ?? new Error('迁移扫描历史缓存头清单事务失败'));
    tx.onabort = () => reject(tx.error ?? new Error('迁移扫描历史缓存头清单事务已中断'));
  });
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
  let manifestBackfill: Promise<HistoryCacheManifest> | undefined;

  const open = (): Promise<IDBDatabase> => {
    if (connection) return Promise.resolve(connection);
    if (opening) return opening;

    const pending = new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) {
          request.result.createObjectStore(STORE_NAME);
        }
        if (!request.result.objectStoreNames.contains(MANIFEST_STORE_NAME)) {
          request.result.createObjectStore(MANIFEST_STORE_NAME);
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
      // The full record and its header entry commit in one transaction, so a
      // failed write leaves neither a new record nor a dirty header behind.
      const entry = cacheManifestEntryOf(key, value);
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([STORE_NAME, MANIFEST_STORE_NAME], 'readwrite');
        tx.objectStore(STORE_NAME).put(value, key);
        const headers = tx.objectStore(MANIFEST_STORE_NAME);
        if (entry) headers.put(entry, key);
        else headers.delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('写入扫描历史缓存失败'));
        tx.onabort = () => reject(tx.error ?? new Error('扫描历史缓存写入事务已中断'));
      });
    },
    async loadManifest() {
      const db = await open();
      const persisted = await readPersistedManifest(db);
      if (persisted) return persisted;
      manifestBackfill ??= backfillPersistedManifest(db).finally(() => { manifestBackfill = undefined; });
      return manifestBackfill;
    },
    async scan(onEntry) {
      const db = await open();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const request = tx.objectStore(STORE_NAME).openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          onEntry(String(cursor.key), cursor.value);
          cursor.continue();
        };
        request.onerror = () => reject(request.error ?? new Error('流式读取扫描历史缓存失败'));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('流式读取扫描历史缓存事务失败'));
        tx.onabort = () => reject(tx.error ?? new Error('流式读取扫描历史缓存事务已中断'));
      });
    },
    async getMany(keys) {
      const db = await open();
      return new Promise<ReadonlyMap<string, unknown>>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const values = new Map<string, unknown>();
        for (const key of keys) {
          const request = store.get(key);
          request.onsuccess = () => {
            if (request.result !== undefined) values.set(key, request.result);
          };
        }
        tx.oncomplete = () => resolve(values);
        tx.onerror = () => reject(tx.error ?? new Error('批量读取扫描历史缓存事务失败'));
        tx.onabort = () => reject(tx.error ?? new Error('批量读取扫描历史缓存事务已中断'));
      });
    },
  };
}

function isManifestIdentityValid(record: Partial<HistoryCacheRecord>): boolean {
  if (record.assetType !== 'stock' && record.assetType !== 'etf' && record.assetType !== 'index') return false;
  if (typeof record.code !== 'string' || !/^\d{6}$/.test(record.code)) return false;
  if (record.exchange !== 'SH' && record.exchange !== 'SZ') return false;
  if (typeof record.provider !== 'string' || !record.provider.trim() || record.provider.includes('|')) return false;
  if (record.adjustment !== 'none' && record.adjustment !== 'qfq' && record.adjustment !== 'hfq') return false;
  if (record.timeframe !== '1d' && record.timeframe !== '1w' && record.timeframe !== '1mo') return false;
  if (typeof record.schemaVersion !== 'number' || !Number.isSafeInteger(record.schemaVersion) || record.schemaVersion <= 0) return false;
  if (typeof record.parserVersion !== 'string' || !record.parserVersion.trim() || record.parserVersion.includes('|')) return false;
  return true;
}

function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

function isPageCursor(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{8}$/.test(value)) return false;
  return isIsoDate(`${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`);
}

/**
 * Header-only metadata for the whole-market scan plan. It mirrors the header checks
 * of validateHistoryCacheRecord (identity, timestamps, bar bounds, page cursor, probe
 * pair, cache key) without walking every bar: bar-level validation still happens in
 * load/loadMany before any series reaches strategies, so a bar-corrupted record that
 * claims completion here is still rejected when it is read. The stored key must also
 * equal the identity key derived from the record, so a record filed under another
 * provider's key never plans that provider as a completed cache.
 */
function cacheManifestEntryOf(storedKey: string, raw: unknown): HistoryCacheManifestEntry | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const record = raw as Partial<HistoryCacheRecord>;
  if (!isManifestIdentityValid(record)) return undefined;
  const recordKey = historyCacheIdentityKey({
    assetType: record.assetType!,
    code: record.code!,
    exchange: record.exchange!,
    provider: record.provider!,
    adjustment: record.adjustment!,
    timeframe: record.timeframe!,
    schemaVersion: record.schemaVersion!,
    parserVersion: record.parserVersion!,
  });
  if (storedKey !== recordKey) return undefined;
  if (!isIsoTimestamp(record.fetchedAt)) return undefined;
  if (!Array.isArray(record.bars) || typeof record.barCount !== 'number'
    || !Number.isSafeInteger(record.barCount) || record.barCount <= 0
    || record.barCount !== record.bars.length) return undefined;
  const first = record.bars[0] as { date?: unknown } | undefined;
  const last = record.bars[record.bars.length - 1] as { date?: unknown } | undefined;
  if (!first || !last || typeof first.date !== 'string' || typeof last.date !== 'string') return undefined;
  if (record.firstBarDate !== first.date || record.lastBarDate !== last.date || !isIsoDate(last.date)) return undefined;
  // Older cache records predate historyComplete; validateHistoryCacheRecord treats them as completed.
  const historyComplete = record.historyComplete === undefined ? true : record.historyComplete;
  if (typeof historyComplete !== 'boolean') return undefined;
  if (!historyComplete) {
    if (!isPageCursor(record.nextPageEnd) || record.nextPageEnd >= first.date.replace(/-/g, '')) return undefined;
  } else if (record.nextPageEnd !== undefined) {
    return undefined;
  }
  const probeAt = record.lastSuccessfulProbeAt;
  const probeDate = record.lastSuccessfulProbeTradingDate;
  if ((probeAt === undefined) !== (probeDate === undefined)) return undefined;
  if (probeAt !== undefined) {
    if (!isIsoTimestamp(probeAt) || typeof probeDate !== 'string'
      || !isIsoDate(probeDate) || probeDate < record.lastBarDate!) return undefined;
  }
  let expectedCacheKey: string;
  try {
    expectedCacheKey = makeHistoryCacheKey({
      assetType: record.assetType!, code: record.code!, exchange: record.exchange!,
      historySource: record.provider!, adjustment: record.adjustment!, timeframe: record.timeframe!,
      schemaVersion: record.schemaVersion!, parserVersion: record.parserVersion!,
      lastBarDate: record.lastBarDate!,
    });
  } catch {
    return undefined;
  }
  if (record.cacheKey !== expectedCacheKey) return undefined;
  return { historyComplete };
}

/** Manifest validation is mandatory on both reads and writes; invalid legacy data is never reused. */
export function createHistoryCacheRepository(driver: HistoryCacheDriver): HistoryCacheRepository {
  return {
    async load(identity) {
      const key = historyCacheIdentityKey(identity);
      const raw = await driver.get(key);
      if (raw === undefined) return { valid: false, reason: 'cache_missing' };
      return validateHistoryCacheRecord(raw, identity);
    },
    async save(record) {
      const validation = validateHistoryCacheRecord(record, record);
      if (!validation.valid) throw new Error(`拒绝写入无效扫描历史缓存：${validation.reason}`);
      await driver.put(historyCacheIdentityKey(record), validation.record);
    },
    async loadManifest() {
      if (driver.loadManifest) return driver.loadManifest();
      if (!driver.scan) return undefined;
      const manifest = new Map<string, HistoryCacheManifestEntry>();
      await driver.scan((key, raw) => {
        const entry = cacheManifestEntryOf(key, raw);
        if (entry) manifest.set(key, entry);
      });
      return manifest;
    },
    async loadMany(identities) {
      if (!driver.getMany) return undefined;
      const keys = identities.map((identity) => historyCacheIdentityKey(identity));
      const rawByKey = await driver.getMany(keys);
      const loaded = new Map<string, HistoryCacheValidation>();
      for (const [index, identity] of identities.entries()) {
        const key = keys[index];
        if (key === undefined) continue;
        const raw = rawByKey.get(key);
        if (raw === undefined && !rawByKey.has(key)) continue;
        loaded.set(key, validateHistoryCacheRecord(raw, identity));
      }
      return loaded;
    },
  };
}
