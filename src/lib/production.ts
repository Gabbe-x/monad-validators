import type { EpochRecord, HistoryFile, HourBucket } from "./history-data";

/** Keep entire UTC buckets and use five-minute observations only at the
 * leading edge. An hour crossing the cutoff must never count in full. */
export function windowBuckets(history: HistoryFile | null, now: number, seconds: number): HourBucket[] {
  if (!history) return [];
  const start = now - seconds;
  const firstHour = Math.ceil(start / 3600) * 3600;
  const edge = (history.recent ?? []).filter((b) => b.t >= start && b.t < firstHour && b.t <= now);
  const hours = history.hours.filter((b) => b.t >= firstHour && b.t <= now);
  return [...edge, ...hours];
}

export function epochWeights(epochs: Pick<EpochRecord, "epoch" | "stake">[]) {
  const weights = new Map<number, Map<number, number>>();
  for (const e of epochs) {
    const stake = Object.entries(e.stake);
    const total = stake.reduce((acc, [, value]) => acc + Number(value), 0);
    if (total > 0) weights.set(e.epoch, new Map(stake.map(([id, value]) => [Number(id), Number(value) / total])));
  }
  return weights;
}

/** Apply the stake distribution in effect when the blocks were produced.
 * Legacy observations without epoch counts fall back to the current share. */
export function proposerTotals(buckets: HourBucket[], weights: ReturnType<typeof epochWeights>) {
  const byId = new Map<number, number>();
  const byEpoch = new Map<number, number>();
  let total = 0;
  for (const h of buckets) {
    total += h.blocks;
    for (const [id, n] of Object.entries(h.p)) byId.set(+id, (byId.get(+id) ?? 0) + n);
    for (const [id, n] of Object.entries(h.epochs ?? {})) byEpoch.set(+id, (byEpoch.get(+id) ?? 0) + n);
  }
  function expected(id: number, currentShare: number) {
    let count = 0;
    let remaining = total;
    for (const [epoch, blocks] of byEpoch) {
      const shares = weights.get(epoch);
      if (!shares) continue;
      count += blocks * (shares.get(id) ?? 0);
      remaining -= blocks;
    }
    return count + Math.max(0, remaining) * currentShare;
  }
  return { byId, total, expected };
}

export function productionSummary(history: HistoryFile | null, now: number, blocks24h: number) {
  const lastObservedAt = history?.scan.lastObservedAt ?? history?.headTimestamp ?? null;
  const buckets = new Map(history?.hours.map((h) => [h.t, h.blocks]));
  const hour = Math.floor(now / 3600) * 3600;
  const hourlyCoverage = Array.from({ length: 24 }, (_, i) => {
    const t = hour - (23 - i) * 3600;
    return { t, blocks: buckets.get(t) ?? 0 };
  });
  return {
    available: blocks24h > 0,
    updatedAt: history?.updatedAt ?? null,
    head: history?.head ?? null,
    lastObservedAt,
    stale: lastObservedAt === null || now - lastObservedAt > 30 * 60,
    coveredHours: hourlyCoverage.filter((h) => h.blocks > 0).length,
    hourlyCoverage,
    blocks24h,
  };
}
