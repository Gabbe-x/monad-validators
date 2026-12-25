import test from "node:test";
import assert from "node:assert/strict";
import { cacheFor } from "../src/lib/cache";
import { validatorCsv } from "../src/lib/csv";
import { activeSet, activeStake, epochBoundary, membership, withdrawalState } from "../src/lib/epoch";
import { isValidatorId, safeWebLink } from "../src/lib/format";
import type { HistoryFile, HourBucket } from "../src/lib/history-data";
import type { ValidatorRow } from "../src/lib/model";
import { epochWeights, productionSummary, proposerTotals, windowBuckets } from "../src/lib/production";
import type { ValidatorOnChain } from "../src/lib/staking";

const sets = { consensus: [1, 2], snapshot: [2, 3], execution: [1, 2, 4] };

test("before the boundary the snapshot is historical, not a forecast", () => {
  const role = membership(sets, false);
  assert.deepEqual(activeSet(sets, false), [1, 2]);
  assert.equal(role(1).status, "active");
  assert.equal(role(1).inNextSet, null);
  assert.equal(role(3).status, "inactive");
  assert.equal(role(4).status, "candidate");
});

test("in the epoch delay the old set still proposes and the next set is known", () => {
  const role = membership(sets, true);
  assert.deepEqual(activeSet(sets, true), [2, 3]);
  assert.equal(role(3).status, "leaving");
  assert.equal(role(3).inConsensus, true);
  assert.equal(role(2).status, "active");
  assert.equal(role(1).status, "joining");
  assert.equal(role(1).inConsensus, false);
  const validator = { snapshotStake: "1000", consensusStake: "0" } as ValidatorOnChain;
  assert.equal(activeStake(validator, true), "1000");
  assert.equal(activeStake(validator, false), "0");
});

test("progress measures the interval between consecutive boundary blocks", () => {
  const before = { epoch: 1823, block: 91149998, inEpochDelayPeriod: false, timestamp: 0 };
  assert.equal(epochBoundary(before).blocksToBoundary, 1);
  const after = epochBoundary({ ...before, block: 91149999, inEpochDelayPeriod: true });
  assert.equal(after.blocksIntoEpoch, 0);
  assert.equal(after.blocksToBoundary, 50_000);
  assert.equal(after.boundaryBlock, 91199999);
});

test("withdrawals become claimable only after the protocol delay", () => {
  assert.deepEqual(withdrawalState(90, 90), { claimableEpoch: 91, claimable: false });
  assert.deepEqual(withdrawalState(90, 91), { claimableEpoch: 91, claimable: true });
  assert.equal(withdrawalState(90, 92).claimable, true);
});

function bucket(t: number, blocks = 10): HourBucket {
  return { t, blocks, p: { "1": blocks } };
}

test("1h and 24h windows avoid overlapping the oldest and newest hours", () => {
  const now = 25 * 3600 + 1800;
  const history = {
    hours: Array.from({ length: 26 }, (_, i) => bucket(i * 3600)),
    recent: Array.from({ length: 310 }, (_, i) => bucket(i * 300, 1)),
  } as HistoryFile;
  const one = windowBuckets(history, now, 3600);
  assert.deepEqual(one.map((b) => b.t), [88200, 88500, 88800, 89100, 89400, 89700, 90000]);
  assert.equal(proposerTotals(one, new Map()).total, 16);
  const day = windowBuckets(history, now, 86400);
  assert.equal(proposerTotals(day, new Map()).total, 246);
  assert.equal(windowBuckets(history, now + 2 * 86400, 86400).length, 0);
  assert.deepEqual(windowBuckets(null, now, 3600), []);
});

test("sparse and stale history cannot turn missing production into zero", () => {
  const history = { headTimestamp: 3600, scan: {}, hours: [bucket(3600)] } as HistoryFile;
  const stale = productionSummary(history, 100000, 0);
  assert.equal(stale.available, false);
  assert.equal(stale.stale, true);
  assert.equal(stale.coveredHours, 0);
  const current = productionSummary(history, 4000, 10);
  assert.equal(current.hourlyCoverage.length, 24);
  assert.equal(current.coveredHours, 1);
  assert.equal(current.stale, false);
  assert.equal(productionSummary(null, 6000, 0).lastObservedAt, null);
});

test("expected production follows changing validator weights and handles legacy observations", () => {
  const weights = epochWeights([
    { epoch: 1, stake: { "1": "90", "2": "10" } },
    { epoch: 2, stake: { "2": "50", "3": "50" } },
  ]);
  const totals = proposerTotals([{ ...bucket(0, 100), epochs: { "1": 60, "2": 40 } }, bucket(3600, 20)], weights);
  assert.equal(totals.expected(1, 0), 54);
  assert.equal(totals.expected(2, 0.5), 36);
  assert.equal(totals.expected(3, 0.5), 30);
  assert.equal(totals.total, 120);
});

test("cache coalesces requests, expires on first read and retries after a failure", async (t) => {
  let calls = 0;
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const read = cacheFor(async (key: string) => {
    calls++;
    if (key === "failure") throw new Error("offline");
    return calls;
  }, 30, 2);
  assert.deepEqual(await Promise.all([read("a"), read("a")]), [1, 1]);
  t.mock.timers.tick(30_001);
  assert.equal(await read("a"), 2);
  await assert.rejects(read("failure"), /offline/);
  await assert.rejects(read("failure"), /offline/);
  assert.equal(calls, 4);
  await read("b");
  await read("c");
  assert.equal(await read("a"), 7);
});

test("IDs must be positive safe integers and registry links must be web URLs", () => {
  assert(isValidatorId("97"));
  for (const id of ["0", "7.5", "-7", "0x45", "9007199254740992", "", " 2", "Infinity"]) assert(!isValidatorId(id));
  assert.equal(safeWebLink("https://example.org"), "https://example.org/");
  assert.equal(safeWebLink("javascript:alert(1)"), null);
  assert.equal(safeWebLink("https://user:pass@example.org"), null);
});

test("CSV preserves order, escapes quoted names and neutralizes spreadsheet formulas", () => {
  const row: ValidatorRow & { rank: number } = { rank: 7, id: 8, name: ' =sum(1,2)"', performance: null, status: "active",
    logo: null, inConsensus: true, inNextSet: null, nextStake: null, inExecution: true, inSnapshot: true,
    snapshotStake: 1, flags: "0", vdp: null, decommissioned: null,
    consensusStake: 1, stake: 2, stakeShare: 3, commission: 4, blocks1h: null,
    blocks24h: null, expected24h: null, authAddress: "0x01" };
  const csv = validatorCsv([row], "mainnet", 0);
  assert(csv.includes("\"' =sum(1,2)\"\"\""));
  assert(csv.includes('7,8,'));
  assert(csv.includes('4,,,,,"0x01"'));
});
