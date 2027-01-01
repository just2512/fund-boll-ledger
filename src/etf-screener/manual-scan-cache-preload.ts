/**
 * Bounded-memory preload support for manual ETF scans.
 *
 * The preload reads raw cached records once through the driver's cursor,
 * derives a header-only scan manifest for cold-cohort planning, and validates
 * a full record only when the scan actually uses that provider's series. Raw
 * records are released as their ETF finishes, so a whole-pool warm scan never
 * needs a pool-wide validation map or a second copy of every bar.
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
  type HistoryCacheManifest,
  type HistoryCacheManifestEntry,
  type HistoryCacheRepository,
} from './history-cache-storage';

export type { HistoryCacheManifest, HistoryCacheManifestEntry };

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
 * stream records; callers keep the existing repository.loadManifest /
 * loadMany / cold-race path.
 */
export async function createHistoryCachePreload(
  driver: HistoryCacheDriver,
): Promise<HistoryCachePreload | undefined> {
  if (!driver.scan) return undefined;
  const rawByKey = new Map<string, unknown>();
  const manifest = new Map<string, HistoryCacheManifestEntry>();
  await driver.scan((key, value) => {
    rawByKey.set(key, value);
    // One shared header validation implementation (history.ts) owns the
    // identity/timestamp/pagination/probe/cache-key rules; the stored key must
    // still match the identity key so a misfiled record never plans completion.
    const identity = historyCacheIdentityFromRecord(value);
    if (!identity) return;
    const header = validateHistoryCacheHeader(value, identity);
    if (!header.valid) return;
    if (key !== historyCacheIdentityKey(identity)) return;
    manifest.set(key, { historyComplete: header.header.historyComplete });
  });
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
  if (repository.loadManifest) preloadable.loadManifest = () => repository.loadManifest!();
  if (repository.loadMany) preloadable.loadMany = (identities) => repository.loadMany!(identities);
  return preloadable;
}
