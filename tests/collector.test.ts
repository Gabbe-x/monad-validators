import test from "node:test";
import assert from "node:assert/strict";
import { afterHeight, expired, mergeScan, planScan, remainingGaps, type Range } from "../collector/history";
import { PROTOCOL } from "../src/lib/chains";
import { isHistoryFile, recentEpochs, type HistoryFile } from "../src/lib/history-data";
import { epochWeights, proposerTotals } from "../src/lib/production";
import { decodeRewards, getRewards, LOG_BATCH_SIZE, SYSTEM_SENDER, type Reward } from "../src/lib/rewards";

const snapshot = { valset: [1, 2], stake: { "1": "60", "2": "40" } };
const snapshots = new Map([[7, snapshot], [8, snapshot]]);
const prev: HistoryFile = {
  schema: 1, epochAttribution: 2, network: "mainnet",
  updatedAt: 3599, head: 10, headTimestamp: 3599, epoch: 7, inEpochDelayPeriod: true,
  scan: { fromBlock: 8, toBlock: 10, blocksScanned: 3, gaps: [[2, 7]] },
  hours: [{ t: 0, blocks: 3, p: { "1": 3 } }],
  epochs: [{ ...snapshot, epoch: 7, firstBlock: 8, lastBlock: 10, startedAt: 3598, blocks: 3, p: { "1": 3 } }],
  registry: { byId: {}, updatedAt: 0 },
};

function observed(...blocks: number[]) {
  return new Map<number, Reward>(blocks.map((block) => [block, {
    block, epoch: block < 12 ? 7 : 8, timestamp: 3589 + block, proposer: block % 2 + 1,
  }]));
}

test("only system rewards from the staking contract count, once per block", () => {
  const valid = {
    address: PROTOCOL.stakingPrecompile, removed: false, blockTimestamp: 3599n, blockNumber: 10n,
    args: { from: SYSTEM_SENDER.toUpperCase(), validatorId: 1n, epoch: 7n },
  };
  const logs = [
    valid, valid, { ...valid, blockNumber: 8n },
    { ...valid, blockNumber: 9n, args: { ...valid.args, from: "0x1234" } },
    { ...valid, blockNumber: 11n, removed: true },
    { ...valid, blockNumber: 12n, address: "0x1234" },
    { ...valid, blockNumber: 13n, blockTimestamp: null },
    { ...valid, blockNumber: 14n, args: { ...valid.args, validatorId: 0n } },
    { ...valid, blockNumber: 15n, args: { ...valid.args, epoch: 99999999999999999n } },
  ];
  assert.deepEqual(decodeRewards(logs, 9, 15), observed(10));
  const other = { ...valid, args: { ...valid.args, validatorId: 2n } };
  assert.equal(decodeRewards([valid, other, valid], 9, 15).size, 0);
});

test("oversized or inverted log requests fail before reaching a provider", async () => {
  await assert.rejects(getRewards("mainnet", 1, LOG_BATCH_SIZE + 1), RangeError);
  await assert.rejects(getRewards("testnet", 2, 1), RangeError);
});

test("repair budget fills the newest unknown heights while preserving the primary limit", () => {
  const plan = planScan(prev, 15, 3, 5);
  assert.equal(plan.primaryFrom, 13);
  assert.deepEqual(plan.batches, [[11, 15], [5, 7]]);
  assert.deepEqual(remainingGaps(plan.pending, observed(15, 13, 12, 11, 6, 5)), [[2, 4], [7, 7], [14, 14]]);
  assert.deepEqual(planScan(prev, 15, 3, 0).batches, [[13, 15]]);
  assert.deepEqual(planScan(prev, 10, 3, 0).batches, []);
  assert.deepEqual(planScan(prev, 10, 3, 2).batches, [[6, 7]]);
  assert.throws(() => planScan(prev, 9, 3, 0), RangeError);
});

test("overlapping or adjacent gaps coalesce and cannot double-count", () => {
  const gaps: Range[] = [[4, 6], [1, 3], [3, 5], [8, 8], [9, 9]];
  const plan = planScan({ ...prev, scan: { ...prev.scan, gaps } }, 12, 2, 10);
  assert.deepEqual(plan.pending, [[1, 6], [8, 9], [11, 12]]);
  assert.throws(() => remainingGaps(plan.pending, observed(7)), /outside/);
  assert.throws(() => remainingGaps(plan.pending, observed(13)), /beyond/);
});

test("first run respects genesis and the provider range limit", () => {
  assert.deepEqual(planScan(null, 230, 999, 300).batches, [[131, 230], [31, 130], [1, 30]]);
  assert.deepEqual(planScan(null, 230, 200, 300).batches, [[131, 230], [31, 130]]);
});

test("repair updates the first timestamp and splits exact block times across hours and epochs", () => {
  const plan = planScan(prev, 13, 2, 4);
  const old = structuredClone(prev);
  const result = mergeScan(prev, plan, 3602, observed(13, 12, 11, 7, 6, 5), snapshots);
  assert.deepEqual(prev, old, "prior data remains intact on retry");
  assert.deepEqual(result.scan.gaps, [[2, 4]]);
  assert.equal(result.scan.blocksScanned, 2);
  assert.equal(result.scan.repairedBlocks, 4);
  assert.equal(result.scan.lastObservedAt, 3602);
  assert.deepEqual(result.hours.map((b) => [b.t, b.blocks]), [[0, 6], [3600, 3]]);
  assert.deepEqual(result.hours[1].epochs, { "7": 1, "8": 2 });
  assert.deepEqual(result.epochs.map((e) => [e.epoch, e.firstBlock, e.lastBlock, e.startedAt, e.blocks]),
    [[7, 5, 11, 3594, 7], [8, 12, 13, 3601, 2]]);
  const next = { ...prev, ...result, head: 13, headTimestamp: 3602 };
  assert.deepEqual(planScan(next, 13, 2, 10).batches, [[2, 4]]);
  assert.throws(() => mergeScan(next, planScan(next, 13, 2, 10), 3602, observed(5), snapshots));
});

test("weekly production retains the stake of older hours outside the 30 displayed epochs", () => {
  const history: HistoryFile = {
    ...prev,
    hours: [
      { t: 0, blocks: 10, p: { "1": 10 }, epochs: { "1": 10 } },
      { t: 7 * 86400, blocks: 10, p: { "2": 10 }, epochs: { "41": 10 } },
    ],
    epochs: Array.from({ length: 41 }, (_, i) => ({
      ...prev.epochs[0], epoch: i + 1,
      stake: i === 0 ? { "1": "90", "2": "10" } : snapshot.stake,
    })),
  };
  const plan = planScan(history, history.head, 1, 0);
  const full = mergeScan(history, plan, 7 * 86400, new Map(), new Map());
  const shown = recentEpochs({ ...history, ...full });
  assert.equal(shown.length, 30);
  assert.equal(shown[0].epoch, 41);
  assert.equal(shown.at(-1)?.epoch, 12);
  assert.equal(full.epochs.length, 31);
  assert.equal(full.epochs[0].epoch, 1);
  assert.equal(proposerTotals(full.hours, epochWeights(full.epochs)).expected(1, 0.6), 15);
  const next = mergeScan({ ...history, ...full }, plan, 7 * 86400 + 3600, new Map(), new Map());
  assert.equal(next.epochs.length, 30);
  assert.equal(next.epochs[0].epoch, 12);
  assert.deepEqual(recentEpochs(null), []);
});

test("missing heights survive partial scans and stale hours expire by time", () => {
  const plan = planScan(prev, 20, 10, 0);
  const partial = mergeScan(prev, plan, 3609, observed(11, 12, 15), snapshots);
  assert.deepEqual(partial.scan.gaps, [[2, 7], [13, 14], [16, 20]]);
  assert.equal(partial.scan.lastObservedAt, 3604);
  const expired = mergeScan(prev, plan, 10 * 86400, observed(11), snapshots);
  assert.deepEqual(expired.hours, []);
  assert.deepEqual(expired.recent, []);
  assert.throws(() => mergeScan(prev, plan, 3609, observed(15), new Map()), /Missing stake/);
});

test("history files must belong to the requested network", () => {
  assert(isHistoryFile(prev, "mainnet"));
  assert.equal(isHistoryFile(prev, "testnet"), false);
  assert(!isHistoryFile({ ...prev, scan: undefined }, "mainnet"));
  assert(!isHistoryFile(null, "mainnet"));
});

test("repairs stop only when the blocks are outside both retention windows", () => {
  const reward = { block: 1, epoch: 7, timestamp: 3600, proposer: 1 };
  assert.equal(expired(reward, { timestamp: 10 * 86400, epoch: 37 }), true);
  assert.equal(expired(reward, { timestamp: 10 * 86400, epoch: 36 }), false);
  assert.equal(expired(reward, { timestamp: 7 * 86400, epoch: 38 }), false);
  assert.deepEqual(afterHeight([[1, 4], [6, 12], [15, 20]], 8), [[9, 12], [15, 20]]);
});
