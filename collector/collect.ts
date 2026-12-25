/**
 * Each run scans new blocks first and then repairs known gaps, newest first.
 * Usage: npx tsx collector/collect.ts <mainnet|testnet> [--max-blocks N]
 *        [--repair-blocks N] [--in DIR] [--out DIR] [--to BLOCK]
 */
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isNetworkId, type NetworkId } from "../src/lib/chains";
import { activeSet, activeStake } from "../src/lib/epoch";
import type { HistoryFile } from "../src/lib/history-data";
import { getRewards, type Reward } from "../src/lib/rewards";
import { getEpoch, getValidatorSets, getValidators, type EpochInfo } from "../src/lib/staking";
import { afterHeight, expired, mergeScan, planScan, type Range, type StakeSnapshot } from "./history";
import { fetchRegistry, readPrevious } from "./sources";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  if (i < 0) return fallback;
  const value = process.argv[i + 1];
  if (!value || value.startsWith("--")) throw new Error("Missing value for " + name);
  return value;
}

function integer(name: string, fallback: number, min: number): number {
  const value = Number(arg(name, String(fallback)));
  if (!Number.isSafeInteger(value) || value < min) throw new RangeError("Invalid value for " + name);
  return value;
}

async function scan(network: NetworkId, batches: Range[], tip: EpochInfo, deadline: number) {
  const observations = new Map<number, Reward>();
  let expiredThrough = 0;
  let next = 0;
  let consecutiveFailures = 0;
  let incomplete = 0;
  async function worker() {
    while (!expiredThrough && next < batches.length && Date.now() < deadline && consecutiveFailures < 6) {
      const [from, to] = batches[next++];
      const started = Date.now();
      try {
        const batch = await getRewards(network, from, to);
        if (!batch.size) throw new Error("Empty log response");
        for (const [height, reward] of batch) {
          if (expired(reward, tip)) expiredThrough = Math.max(expiredThrough, height);
          else observations.set(height, reward);
        }
        if (batch.size !== to - from + 1) incomplete++;
        consecutiveFailures = 0;
      } catch (error) {
        if (incomplete++ < 3) console.warn("Could not read blocks %d..%d: %s", from, to, String(error).slice(0, 180));
        consecutiveFailures++;
        await sleep(500);
      }
      // Three workers, each sending at most five log queries per second.
      const delay = started + 200 - Date.now();
      if (delay > 0) await sleep(delay);
    }
  }
  await Promise.all(Array.from({ length: 3 }, worker));
  if (incomplete || (!expiredThrough && next < batches.length)) {
    console.warn("::warning::%d incomplete and %d deferred batches will be retried", incomplete, batches.length - next);
  }
  return { observations, expiredThrough };
}

async function readStake(network: NetworkId, epoch: number, block: number): Promise<StakeSnapshot> {
  const at = BigInt(block);
  const [info, sets] = await Promise.all([getEpoch(network, block), getValidatorSets(network, at)]);
  if (info.epoch !== epoch) throw new Error("Cannot verify epoch at block " + block);
  const valset = activeSet(sets, info.inEpochDelayPeriod);
  const validators = await getValidators(network, valset, at);
  if (!valset.length || validators.length !== valset.length) throw new Error("Incomplete stake snapshot");
  const stake = Object.fromEntries(validators.map((v) => [v.id, activeStake(v, info.inEpochDelayPeriod)]));
  return { stake, valset };
}

/** Read one stake snapshot per newly observed epoch at a block belonging to it. */
async function stakeSnapshots(network: NetworkId, prev: HistoryFile | null, observed: Map<number, Reward>, deadline: number) {
  const existing = new Set(prev?.epochAttribution === 2 ? prev.epochs.map((e) => e.epoch) : []);
  const first = new Map<number, number>();
  for (const { block, epoch } of observed.values()) {
    if (!existing.has(epoch)) first.set(epoch, Math.min(block, first.get(epoch) ?? block));
  }
  const snapshots = new Map<number, StakeSnapshot>();
  for (const [epoch, block] of first) {
    snapshots.set(epoch, await readStake(network, epoch, block));
  }
  // Older files used the raw consensus view, which can belong to the next
  // epoch. Verify the most recent records first and migrate each one once.
  const legacy = prev?.epochAttribution === 2 ? prev.epochs.filter((e) => !e.activeStakeVerified) : [];
  for (const entry of legacy.reverse()) {
    if (Date.now() >= deadline) break;
    try {
      snapshots.set(entry.epoch, await readStake(network, entry.epoch, entry.firstBlock));
    } catch {
      console.warn("Could not verify old epoch %d, deferring remaining checks", entry.epoch);
      break;
    }
  }
  return snapshots;
}

function save(path: string, data: HistoryFile) {
  // A cancelled job must not leave a truncated JSON file for the publish step.
  writeFileSync(path + ".tmp", JSON.stringify(data));
  renameSync(path + ".tmp", path);
}

async function main() {
  const started = Date.now();
  const network = process.argv[2];
  if (!isNetworkId(network)) throw new Error("usage: collect.ts <mainnet|testnet>");
  const maxBlocks = integer("--max-blocks", 6000, 1);
  const actions = process.env.GITHUB_ACTIONS === "true";
  const repairBlocks = integer("--repair-blocks", actions ? 150_000 : 0, 0);
  const target = process.argv.includes("--to") ? integer("--to", 0, 1) : undefined;
  const outDir = arg("--out", "out");
  const name = network + ".json";
  const path = join(outDir, name);
  const prev = await readPrevious(network, join(arg("--in", "data"), name));
  mkdirSync(outDir, { recursive: true });
  if (prev) {
    console.log("loaded %s at head %d, %d gaps", network, prev.head, prev.scan.gaps.length);
    if (actions) save(path, prev);
  }
  const tip = await getEpoch(network, target);
  if (target !== undefined && tip.block !== target) throw new Error("RPC returned the wrong height");
  const plan = planScan(prev, tip.block, maxBlocks, repairBlocks);
  if (prev && !plan.batches.length) {
    console.log("No new blocks or requested repairs");
    save(path, prev);
    return;
  }
  console.log("head %d, %d log batches including repairs", tip.block, plan.batches.length);
  // Reserve time for epoch snapshots, registry and publication within the 11-minute step.
  const { observations, expiredThrough } = await scan(network, plan.batches, tip, actions ? started + 420_000 : Infinity);
  if (!observations.size && !expiredThrough) throw new Error("No usable reward logs, keeping previous history");
  plan.pending = afterHeight(plan.pending, expiredThrough);
  const [snapshots, registry] = await Promise.all([
    stakeSnapshots(network, prev, observations, actions ? started + 530_000 : Infinity),
    fetchRegistry(network, prev?.registry),
  ]);
  const result = mergeScan(prev, plan, tip.timestamp, observations, snapshots);
  const out: HistoryFile = {
    schema: 1, epochAttribution: 2, network,
    updatedAt: Math.floor(Date.now() / 1000),
    head: tip.block, headTimestamp: tip.timestamp,
    epoch: tip.epoch, inEpochDelayPeriod: tip.inEpochDelayPeriod,
    ...result, registry,
  };
  save(path, out);
  console.log("wrote %s in %ds: %d new, %d repaired, %d gaps left, %d hours, %d epochs",
    name, (Date.now() - started) / 1000, out.scan.blocksScanned, out.scan.repairedBlocks,
    out.scan.gaps.length, out.hours.length, out.epochs.length);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
