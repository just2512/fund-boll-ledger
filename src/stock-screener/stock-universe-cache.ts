/**
 * 官方股票池同一交易日内存快照缓存（Batch42）。
 *
 * 只做三件事：
 * - 同一上海日历日（Asia/Shanghai）内复用已通过完整性校验的官方 A 股快照；
 * - 并发加载共享同一次在途官方请求（最后一个等待方取消时才中止底层请求）；
 * - 显式 refresh 绕过缓存与在途复用，强制重新请求官方数据。
 *
 * 不持久化、不新建数据库：进程重启或下一个上海日期即失效。
 * 失败、取消或不完整的快照一律不写入缓存；复用返回原始快照对象，
 * 不改写 fetchedAt / snapshotDate / 来源字段，不把旧数据标记为最新数据。
 * 快照行顺序与筛选语义保持原样（缓存不做任何重排或过滤）。
 */

import {
  StockUniverseError,
  type OfficialStockSourceSnapshot,
  type OfficialStockUniverseSnapshot,
} from './official-stock-universe';
import { fetchOfficialStockUniverse } from './official-stock-universe-fetch';

export interface OfficialStockUniverseLoadOptions {
  /** 显式刷新：绕过同一交易日缓存与在途复用，重新请求官方数据。 */
  refresh?: boolean;
}

export type OfficialStockUniverseLoader = (
  signal: AbortSignal,
  options?: OfficialStockUniverseLoadOptions,
) => Promise<OfficialStockUniverseSnapshot>;

export type OfficialStockUniverseFetcher = (
  signal: AbortSignal,
) => Promise<OfficialStockUniverseSnapshot>;

export interface StockUniverseCacheDependencies {
  fetchSnapshot?: OfficialStockUniverseFetcher;
  now?: () => Date;
}

export interface StockUniverseSnapshotCache {
  load: OfficialStockUniverseLoader;
  /** 清空缓存与在途状态（测试/显式重置用），不中止已发出的请求。 */
  clear(): void;
}

const SHANGHAI_DATE_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** 上海日历日键 YYYY-MM-DD；用于同一交易日判定与跨日失效。 */
export function shanghaiCalendarDateKey(date: Date): string {
  if (!Number.isFinite(date.getTime())) {
    throw new StockUniverseError('INVALID_DATE', '无法读取上海交易日日期');
  }
  const parts = SHANGHAI_DATE_FORMAT.formatToParts(date);
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;
  if (!year || !month || !day) {
    throw new StockUniverseError('INVALID_DATE', '无法读取上海交易日日期');
  }
  return `${year}-${month}-${day}`;
}

function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export interface OfficialStockUniverseSnapshotDateSource {
  szse: Pick<OfficialStockSourceSnapshot, 'snapshotDate'>;
}

/**
 * 官方数据快照日期（深交所官方 SZSE snapshotDate）。
 * 缺失或非法返回 null，由界面明确显示“未知”，不猜测，也不用 fetchedAt 冒充。
 */
export function officialStockUniverseSnapshotDate(
  snapshot: OfficialStockUniverseSnapshotDateSource,
): string | null {
  const value = snapshot?.szse?.snapshotDate;
  return isValidIsoDate(value) ? value : null;
}

/**
 * 只缓存完整的官方快照：来源/快照日期/fetchedAt 可核验，
 * 两所分页计数与规范化行数一致，合并行数与两所行数之和一致且非空。
 * 部分失败或不完整快照（包括缺少有效官方快照日期）一律不缓存。
 */
export function isCompleteOfficialStockUniverseSnapshot(
  snapshot: OfficialStockUniverseSnapshot,
): boolean {
  if (!snapshot || typeof snapshot !== 'object') return false;
  if (snapshot.schemaVersion !== 1) return false;
  if (typeof snapshot.fetchedAt !== 'string' || snapshot.fetchedAt.trim() === '') return false;
  const { sse, szse, rows } = snapshot;
  if (!sse || !szse || !Array.isArray(rows)) return false;
  if (!Array.isArray(sse.rows) || !Array.isArray(szse.rows)) return false;
  if (typeof sse.endpoint !== 'string' || sse.endpoint === '') return false;
  if (typeof szse.endpoint !== 'string' || szse.endpoint === '') return false;
  if (!isValidIsoDate(szse.snapshotDate)) return false;
  if (sse.snapshotDate != null && !isValidIsoDate(sse.snapshotDate)) return false;
  if (!Number.isInteger(sse.total) || !Number.isInteger(sse.fetchedRowCount)) return false;
  if (!Number.isInteger(szse.total) || !Number.isInteger(szse.fetchedRowCount)) return false;
  if (!Number.isInteger(sse.excludedNonAShareRowCount) || sse.excludedNonAShareRowCount < 0) return false;
  if (sse.total <= 0 || szse.total <= 0) return false;
  if (sse.total !== sse.fetchedRowCount) return false;
  if (sse.fetchedRowCount !== sse.rows.length + sse.excludedNonAShareRowCount) return false;
  if (szse.total !== szse.fetchedRowCount) return false;
  if (szse.fetchedRowCount !== szse.rows.length) return false;
  if (rows.length !== sse.rows.length + szse.rows.length) return false;
  return rows.length > 0;
}

interface CacheEntry {
  readonly dateKey: string;
  readonly snapshot: OfficialStockUniverseSnapshot;
}

interface InFlightLoad {
  readonly dateKey: string;
  readonly controller: AbortController;
  readonly promise: Promise<OfficialStockUniverseSnapshot>;
  waiters: number;
}

export function createStockUniverseSnapshotCache(
  dependencies: StockUniverseCacheDependencies = {},
): StockUniverseSnapshotCache {
  const fetchSnapshot = dependencies.fetchSnapshot
    ?? ((signal: AbortSignal) => fetchOfficialStockUniverse(signal));
  const now = dependencies.now ?? (() => new Date());

  let cached: CacheEntry | null = null;
  let inFlight: InFlightLoad | null = null;
  let generation = 0;
  let appliedToken = 0;
  let nextToken = 0;

  const startFetch = (dateKey: string): InFlightLoad => {
    const controller = new AbortController();
    const startGeneration = generation;
    const token = ++nextToken;
    const promise = fetchSnapshot(controller.signal).then((snapshot) => {
      // 仅当来源完整且没有被更晚发起的请求或 clear() 覆盖时才写入缓存。
      if (startGeneration === generation
        && token > appliedToken
        && isCompleteOfficialStockUniverseSnapshot(snapshot)) {
        appliedToken = token;
        cached = { dateKey, snapshot };
      }
      return snapshot;
    });
    const entry: InFlightLoad = { dateKey, controller, promise, waiters: 0 };
    void promise.then(
      () => { if (inFlight === entry) inFlight = null; },
      () => { if (inFlight === entry) inFlight = null; },
    );
    return entry;
  };

  const awaitEntry = (
    entry: InFlightLoad,
    signal: AbortSignal,
  ): Promise<OfficialStockUniverseSnapshot> => {
    entry.waiters += 1;
    return new Promise<OfficialStockUniverseSnapshot>((resolve, reject) => {
      let settled = false;
      function release(): void {
        signal.removeEventListener('abort', onAbort);
        entry.waiters -= 1;
      }
      function onAbort(): void {
        if (settled) return;
        settled = true;
        release();
        // 只有所有共享该请求的等待方都取消时才中止底层官方请求。
        if (entry.waiters <= 0) entry.controller.abort();
        reject(new StockUniverseError('ABORTED', '官方股票列表获取已取消'));
      }
      signal.addEventListener('abort', onAbort, { once: true });
      entry.promise.then(
        (snapshot) => {
          if (settled) return;
          settled = true;
          release();
          resolve(snapshot);
        },
        (error: unknown) => {
          if (settled) return;
          settled = true;
          release();
          reject(error);
        },
      );
    });
  };

  const load: OfficialStockUniverseLoader = (signal, options = {}) => {
    if (signal.aborted) {
      return Promise.reject(new StockUniverseError('ABORTED', '官方股票列表获取已取消'));
    }
    let dateKey: string;
    try {
      dateKey = shanghaiCalendarDateKey(now());
    } catch (error) {
      return Promise.reject(error);
    }
    const refresh = options.refresh === true;
    if (!refresh && cached && cached.dateKey === dateKey) {
      return Promise.resolve(cached.snapshot);
    }
    let entry: InFlightLoad;
    if (!refresh && inFlight && inFlight.dateKey === dateKey) {
      entry = inFlight;
    } else {
      entry = startFetch(dateKey);
      inFlight = entry;
    }
    return awaitEntry(entry, signal);
  };

  const clear = (): void => {
    generation += 1;
    appliedToken = 0;
    cached = null;
    inFlight = null;
  };

  return { load, clear };
}

const defaultStockUniverseCache = createStockUniverseSnapshotCache();

/** 默认官方股票池加载入口：同一上海交易日复用完整快照，refresh=true 强制刷新。 */
export const loadOfficialStockUniverse: OfficialStockUniverseLoader = (signal, options) =>
  defaultStockUniverseCache.load(signal, options);

/** 清空默认进程内缓存（测试/显式重置用）。 */
export function clearOfficialStockUniverseCache(): void {
  defaultStockUniverseCache.clear();
}
