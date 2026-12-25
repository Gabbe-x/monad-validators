import { EPOCH_TABLE_SIZE, type EpochRecord, type HistoryFile, type HourBucket } from "../src/lib/history-data";
import { LOG_BATCH_SIZE, type Reward } from "../src/lib/rewards";

export type Range = [number, number]; // Inclusive
export type StakeSnapshot = Pick<EpochRecord, "stake" | "valset">;
type Previous = Pick<HistoryFile, "head" | "scan">;
const HOURS_KEPT = 7 * 24;

/** A repair can stop once both retained windows have been left behind.
 * Block timestamps determine the time cutoff even if network speed changes. */
export function expired(reward: Reward, tip: { epoch: number; timestamp: number }) {
  const firstHour = Math.floor(tip.timestamp / 3600) - HOURS_KEPT;
  return reward.epoch <= tip.epoch - EPOCH_TABLE_SIZE && reward.timestamp < firstHour * 3600;
}

export function afterHeight(ranges: Range[], height: number): Range[] {
  return ranges.filter(([, end]) => end > height).map(([start, end]) => [Math.max(start, height + 1), end]);
}

function normalize(ranges: Range[]): Range[] {
  const merged: Range[] = [];
  for (const [lo, hi] of ranges.sort(([a], [b]) => a - b)) {
    if (lo > hi) continue;
    const prev = merged.at(-1);
    if (prev && lo <= prev[1] + 1) prev[1] = Math.max(prev[1], hi);
    else merged.push([lo, hi]);
  }
  return merged;
}

/** Never rescan a previously counted height. Give new blocks priority, then fill
 * the most recent gaps using a separate, bounded budget. */
export function planScan(prev: Previous | null, head: number, maxBlocks: number, repairBlocks: number) {
  if (prev && head < prev.head) throw new RangeError("RPC head precedes stored history");
  const next = prev ? prev.head + 1 : Math.max(1, head - maxBlocks + 1);
  const primaryFrom = Math.max(next, head - maxBlocks + 1);
  const missing: Range[] = (prev?.scan.gaps ?? []).map(([lo, hi]) => [Math.max(1, lo), Math.min(hi, next - 1)]);
  missing.push([next, head]);
  const pending = normalize(missing);
  let budget = head - primaryFrom + 1 + repairBlocks;
  const batches: Range[] = [];
  for (let i = pending.length - 1; i >= 0 && budget > 0; i--) {
    const [start, end] = pending[i];
    for (let to = end; to >= start && budget > 0;) {
      const size = Math.min(LOG_BATCH_SIZE, budget, to - start + 1);
      batches.push([to - size + 1, to]);
      budget -= size;
      to -= size;
    }
  }
  return { primaryFrom, head, pending, batches };
}

type Scan = ReturnType<typeof planScan>;

/** Subtract only successfully recorded blocks, including individual holes inside a batch. */
export function remainingGaps(pending: Range[], observed: Map<number, Reward>): Range[] {
  const heights = Array.from(observed.keys()).sort((a, b) => a - b);
  const gaps: Range[] = [];
  let i = 0;
  for (const [lo, hi] of pending) {
    let next = lo;
    while (i < heights.length && heights[i] <= hi) {
      const height = heights[i++];
      if (height < next) throw new Error("Observation outside missing ranges");
      if (height > next) gaps.push([next, height - 1]);
      next = height + 1;
    }
    if (next <= hi) gaps.push([next, hi]);
  }
  if (i !== heights.length) throw new Error("Observation beyond scan head");
  return gaps;
}

function buckets(existing: HourBucket[] | undefined, width: number, since: number) {
  const byTime = new Map<number, HourBucket>();
  const floor = (ts: number) => Math.floor(ts / width) * width;
  const cutoff = floor(since);
  for (const h of existing ?? []) {
    if (h.t >= cutoff) byTime.set(h.t, { ...h, p: { ...h.p }, epochs: { ...h.epochs } });
  }
  return {
    add({ timestamp, epoch, proposer }: Reward) {
      const t = floor(timestamp);
      if (t < cutoff) return;
      const h: HourBucket = byTime.get(t) ?? { t, blocks: 0, p: {} };
      h.blocks++;
      h.p[proposer] = (h.p[proposer] ?? 0) + 1;
      h.epochs ??= {};
      h.epochs[epoch] = (h.epochs[epoch] ?? 0) + 1;
      byTime.set(t, h);
    },
    values: () => Array.from(byTime.values()).sort((a, b) => a.t - b.t),
  };
}

export function mergeScan(
  prev: HistoryFile | null, plan: Scan, headTimestamp: number,
  observed: Map<number, Reward>, snapshots: Map<number, StakeSnapshot>,
): Pick<HistoryFile, "hours" | "recent" | "epochs" | "scan"> {
  const gaps = remainingGaps(plan.pending, observed);
  const hours = buckets(prev?.hours, 3600, headTimestamp - HOURS_KEPT * 3600);
  const recent = buckets(prev?.recent, 300, headTimestamp - 25 * 3600);
  const epochs = new Map<number, EpochRecord>();
  if (prev?.epochAttribution === 2) {
    for (const e of prev.epochs) {
      const fixed = snapshots.get(e.epoch);
      epochs.set(e.epoch, { ...e, p: { ...e.p }, ...fixed, activeStakeVerified: !!fixed || e.activeStakeVerified });
    }
  }
  let blocksScanned = 0;
  let lastObservedAt = prev?.scan.lastObservedAt ?? prev?.headTimestamp ?? 0;
  for (const [height, reward] of observed) {
    const { block, timestamp, epoch, proposer } = reward;
    if (height !== block || timestamp > headTimestamp) throw new Error("Invalid reward metadata");
    let e = epochs.get(epoch);
    if (!e) {
      const snapshot = snapshots.get(epoch);
      if (!snapshot) throw new Error("Missing stake snapshot for epoch " + epoch);
      e = { epoch, firstBlock: block, lastBlock: block, startedAt: timestamp, blocks: 0, p: {},
        ...snapshot, activeStakeVerified: true };
      epochs.set(epoch, e);
    }
    if (block < e.firstBlock) {
      e.firstBlock = block;
      e.startedAt = timestamp;
    }
    e.lastBlock = Math.max(e.lastBlock, block);
    e.blocks++;
    e.p[proposer] = (e.p[proposer] ?? 0) + 1;
    hours.add(reward);
    recent.add(reward);
    if (block >= plan.primaryFrom) blocksScanned++;
    lastObservedAt = Math.max(lastObservedAt, timestamp);
  }
  // Weekly expectations use every epoch represented in the retained hours,
  // including those older than the rows visible on the epoch page.
  const hourly = hours.values();
  const weighted = new Set(hourly.flatMap((h) => Object.keys(h.epochs ?? {}).map(Number)));
  const ordered = Array.from(epochs.values()).sort((a, b) => a.epoch - b.epoch);
  return {
    scan: {
      fromBlock: plan.primaryFrom, toBlock: plan.head, blocksScanned,
      repairedBlocks: observed.size - blocksScanned, lastObservedAt, gaps,
    },
    hours: hourly,
    recent: recent.values(),
    epochs: ordered.filter((e, i) => i >= ordered.length - EPOCH_TABLE_SIZE || weighted.has(e.epoch)),
  };
}
