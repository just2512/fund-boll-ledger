/** Pure cold-cache provider planning: disjoint first-round cohorts and coverage-ranked fallback. */

export const COLD_HISTORY_PROVIDERS = ['东方财富', 'BaoStock', '腾讯行情'] as const;
export type ColdHistoryProvider = typeof COLD_HISTORY_PROVIDERS[number];

export interface ColdHistoryItem {
  key: string;
  exchange: string;
  assetClass: string;
  /** Preserve an Eastmoney checkpoint/resume before any shard decision. */
  preferredProvider?: ColdHistoryProvider;
}

export interface ProviderCoverage {
  provider: ColdHistoryProvider;
  assigned: number;
  valid: number;
  sufficient: number;
}

function groupKey(item: ColdHistoryItem): string {
  return `${item.exchange}|${item.assetClass}`;
}

/**
 * Assign every cold item to exactly one provider. Items are stratified by
 * exchange and asset class, then rotated across providers inside each stratum so
 * no exchange or category is monopolised by one source. Preferred providers
 * (Eastmoney resume) keep their assigned cache identity.
 */
export function assignColdHistoryCohorts(
  items: readonly ColdHistoryItem[],
  providers: readonly ColdHistoryProvider[] = COLD_HISTORY_PROVIDERS,
): ReadonlyMap<string, ColdHistoryProvider> {
  if (providers.length === 0) throw new Error('冷历史分片至少需要一个 Provider');
  const assignment = new Map<string, ColdHistoryProvider>();
  const groups = new Map<string, ColdHistoryItem[]>();
  for (const item of items) {
    if (assignment.has(item.key)) throw new Error(`冷历史分片包含重复键：${item.key}`);
    if (item.preferredProvider) {
      if (!providers.includes(item.preferredProvider)) {
        throw new Error(`冷历史分片不支持首选 Provider：${item.preferredProvider}`);
      }
      assignment.set(item.key, item.preferredProvider);
      continue;
    }
    const key = groupKey(item);
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }

  const orderedGroups = [...groups.entries()].sort(([left], [right]) => left.localeCompare(right));
  let rotation = 0;
  for (const [, group] of orderedGroups) {
    group.sort((left, right) => left.key.localeCompare(right.key));
    for (const item of group) {
      assignment.set(item.key, providers[rotation % providers.length]);
      rotation += 1;
    }
  }
  return assignment;
}

function coverageRate(coverage: ProviderCoverage): number {
  return coverage.assigned === 0 ? 0 : coverage.sufficient / coverage.assigned;
}

function validRate(coverage: ProviderCoverage): number {
  return coverage.assigned === 0 ? 0 : coverage.valid / coverage.assigned;
}

/**
 * Rank providers for a failed or insufficient cold item using measured first-round
 * coverage. Tried providers are excluded; ties keep the declared provider order.
 */
export function rankFallbackProviders(
  coverage: readonly ProviderCoverage[],
  tried: readonly ColdHistoryProvider[],
  providers: readonly ColdHistoryProvider[] = COLD_HISTORY_PROVIDERS,
): ColdHistoryProvider[] {
  const byProvider = new Map(coverage.map((entry) => [entry.provider, entry]));
  const order = new Map(providers.map((provider, index) => [provider, index]));
  return providers
    .filter((provider) => !tried.includes(provider))
    .sort((left, right) => {
      const l = byProvider.get(left) ?? { provider: left, assigned: 0, valid: 0, sufficient: 0 };
      const r = byProvider.get(right) ?? { provider: right, assigned: 0, valid: 0, sufficient: 0 };
      return coverageRate(r) - coverageRate(l)
        || validRate(r) - validRate(l)
        || (order.get(left) ?? 0) - (order.get(right) ?? 0);
    });
}
