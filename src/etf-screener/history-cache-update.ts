import {
  createHistoryCacheRecord,
  detectOverlapChanges,
  mergeKlinePages,
  validateHistoryCacheRecord,
  type CachedDailyBar,
  type HistoryCacheIdentity,
  type HistoryCacheRecord,
} from './history';

export type HistoryCacheUpdateResult =
  | { status: 'updated'; record: HistoryCacheRecord; overlapCount: number }
  | { status: 'full_refresh_required'; reason: string };

/**
 * Apply a same-provider incremental page only when its overlap proves continuity.
 * A changed overlap is never silently overwritten or spliced into the old series.
 */
export function updateHistoryCacheRecord(input: {
  existing: unknown;
  identity: HistoryCacheIdentity;
  fetchedAt: string;
  incoming: readonly CachedDailyBar[];
}): HistoryCacheUpdateResult {
  const current = validateHistoryCacheRecord(input.existing, input.identity);
  if (!current.valid) {
    return { status: 'full_refresh_required', reason: `existing_cache_invalid:${current.reason}` };
  }
  if (!input.incoming.length) {
    return { status: 'full_refresh_required', reason: 'incoming_history_empty' };
  }

  let incomingRecord: HistoryCacheRecord;
  try {
    incomingRecord = createHistoryCacheRecord({
      identity: input.identity,
      fetchedAt: input.fetchedAt,
      bars: input.incoming,
    });
  } catch (error) {
    return {
      status: 'full_refresh_required',
      reason: `incoming_history_invalid:${error instanceof Error ? error.message : 'unknown'}`,
    };
  }

  // A slower, older refresh must not replace a cache record written by a newer refresh.
  // Both timestamps are canonical ISO strings because record creation/validation enforces that contract.
  if (Date.parse(incomingRecord.fetchedAt) < Date.parse(current.record.fetchedAt)) {
    return { status: 'full_refresh_required', reason: 'incoming_fetch_is_stale' };
  }

  const changes = detectOverlapChanges(current.record.bars, incomingRecord.bars);
  if (changes.length) {
    return { status: 'full_refresh_required', reason: `overlap_changed:${changes.map((item) => item.date).join(',')}` };
  }
  const incomingDates = new Set(incomingRecord.bars.map((bar) => bar.date));
  const overlapCount = current.record.bars.filter((bar) => incomingDates.has(bar.date)).length;
  if (overlapCount === 0) {
    return { status: 'full_refresh_required', reason: 'overlap_missing' };
  }
  if (!incomingDates.has(current.record.lastBarDate)) {
    return { status: 'full_refresh_required', reason: 'tail_overlap_missing' };
  }

  try {
    const bars = mergeKlinePages([current.record.bars, incomingRecord.bars]);
    return {
      status: 'updated',
      record: createHistoryCacheRecord({ identity: input.identity, fetchedAt: input.fetchedAt, bars }),
      overlapCount,
    };
  } catch (error) {
    return {
      status: 'full_refresh_required',
      reason: `merge_rejected:${error instanceof Error ? error.message : 'unknown'}`,
    };
  }
}
