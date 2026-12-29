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
import { makeHistoryCacheKey, validateHistoryCacheRecord, type HistoryCacheIdentity, type HistoryCacheRecord, type HistoryCacheValidation } from './history';
import {
  createHistoryCacheRepository,
  historyCacheIdentityKey,
  type HistoryCacheDriver,
  type HistoryCacheRepository,
} from './history-cache-storage';
import { isIsoDate } from '../iso-date';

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
 * Header-only metadata mirroring validateHistoryCacheRecord's header checks
 * (identity, timestamps, bar bounds, page cursor, probe pair, cache key) without
 * walking the bar array. Bar-level validation still runs via validate() before
 * any series reaches strategies or filters.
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
  if (record.firstBarDate !== first.date || record.lastBarDate !== last.date
    || !isIsoDate(first.date) || !isIsoDate(last.date)) return undefined;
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
    const manifestEntry = cacheManifestEntryOf(entry.key, entry.value);
    if (manifestEntry) manifest.set(entry.key, manifestEntry);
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
