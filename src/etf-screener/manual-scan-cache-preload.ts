/**
 * Bounded-memory preload support for manual ETF scans.
 *
 * The repository preload used to validate every cached provider record up
 * front. This helper reads the raw records once, derives a header-only scan
 * manifest for cold-cohort planning, and validates a full record only when the
 * scan actually uses that provider's series. Raw records are released as their
 * ETF finishes, so a whole-pool warm scan never needs a pool-wide validation
 * map or a second copy of every bar.
 */
import {
  historyCacheIdentityFromRecord,
  validateHistoryCacheHeader,
  validateHistoryCacheRecord,
  type HistoryCacheIdentity,
  type HistoryCacheValidation,
} from './history';
import {
  createHistoryCacheRepository,
  historyCacheIdentityKey,
  type HistoryCacheDriver,
  type HistoryCacheRepository,
} from './history-cache-storage';

export interface HistoryCacheManifestEntry {
  readonly historyComplete: boolean;
}

export type HistoryCacheManifest = ReadonlyMap<string, HistoryCacheManifestEntry>;

export interface HistoryCachePreload {
  /** Header-only entries for cold-cohort planning; bars are never walked here. */
  readonly manifest: HistoryCacheManifest;
  /** Full manifest/fingerprint/cache-key/bar validation on demand. */
  validate(identity: HistoryCacheIdentity): HistoryCacheValidation;
  /** Drop raw references after the scan has finished using these identities. */
  releaseKeys(keys: Iterable<string>): void;
  releaseAll(): void;
}

export interface PreloadableHistoryCacheRepository extends HistoryCacheRepository {
  openHistoryCachePreload?(): Promise<HistoryCachePreload | undefined>;
}

/**
 * Read raw cache records once for a scan. `undefined` means the driver cannot
 * batch-read; callers keep the existing repository.loadAll / cold-race path.
 */
export async function createHistoryCachePreload(
  driver: HistoryCacheDriver,
): Promise<HistoryCachePreload | undefined> {
  if (!driver.getAll) return undefined;
  const entries = await driver.getAll();
  const rawByKey = new Map<string, unknown>();
  const manifest = new Map<string, HistoryCacheManifestEntry>();
  for (const entry of entries) {
    rawByKey.set(entry.key, entry.value);
    // One shared header validation implementation (history.ts) owns the
    // identity/timestamp/pagination/probe/cache-key rules; the stored key must
    // still match the identity key so a misfiled record never plans completion.
    const identity = historyCacheIdentityFromRecord(entry.value);
    if (!identity) continue;
    const header = validateHistoryCacheHeader(entry.value, identity);
    if (!header.valid) continue;
    if (entry.key !== historyCacheIdentityKey(identity)) continue;
    manifest.set(entry.key, { historyComplete: header.header.historyComplete });
  }
  return {
    manifest,
    validate(identity) {
      const key = historyCacheIdentityKey(identity);
      if (!rawByKey.has(key)) return { valid: false, reason: 'cache_missing' };
      return validateHistoryCacheRecord(rawByKey.get(key), identity);
    },
    releaseKeys(keys) {
      for (const key of keys) rawByKey.delete(key);
    },
    releaseAll() {
      rawByKey.clear();
    },
  };
}

/** Repository used by the production IndexedDB default; load/save keep the shared implementation. */
export function createPreloadableHistoryCacheRepository(
  driver: HistoryCacheDriver,
): PreloadableHistoryCacheRepository {
  const repository = createHistoryCacheRepository(driver);
  const preloadable: PreloadableHistoryCacheRepository = {
    load: (identity) => repository.load(identity),
    save: (record) => repository.save(record),
    openHistoryCachePreload: () => createHistoryCachePreload(driver),
  };
  if (repository.loadAll) preloadable.loadAll = () => repository.loadAll!();
  return preloadable;
}
