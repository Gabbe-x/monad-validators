/**
 * Assembles the view models used by pages and the JSON API. All functions are
 * cached for a short time so a burst of visitors costs a handful of RPC calls.
 */
import { cacheFor } from "./cache";
import { getClient } from "./client";
import { activeSet, activeStake, epochBoundary, membership, withdrawalState, type ValidatorStatus } from "./epoch";
import { epochWeights, productionSummary, proposerTotals, windowBuckets } from "./production";
import { getRewards } from "./rewards";
import type { Address } from "viem";
import { NETWORKS, type NetworkId } from "./chains";
import { commissionPct, toMon } from "./format";
import { getHistory, type RegistryEntry } from "./history";
import {
  getDelegations,
  getDelegatorPositions,
  getDelegatorsOf,
  getDelegatorStakes,
  getEpoch,
  getAllValidators,
  getValidator,
  getValidatorSets,
  getWithdrawals,
  type EpochInfo,
  type ValidatorOnChain,
} from "./staking";

export type { ValidatorStatus } from "./epoch";

export interface ValidatorRow {
  id: number;
  name: string | null;
  logo: string | null;
  authAddress: Address;
  status: ValidatorStatus;
  /** Active in this epoch, including the boundary delay. */
  inConsensus: boolean;
  /** Next membership is known only after a boundary. */
  inNextSet: boolean | null;
  nextStake: number | null;
  inSnapshot: boolean;
  inExecution: boolean;
  /** MON */
  stake: number;
  consensusStake: number;
  snapshotStake: number;
  /** Share of total consensus stake, in percent. */
  stakeShare: number;
  commission: number;
  flags: string;
  /** Blocks proposed in the last 24h / expected from stake share (null when no history). */
  blocks24h: number | null;
  expected24h: number | null;
  blocks1h: number | null;
  /** blocks24h / expected24h, 1.0 = exactly its share. */
  performance: number | null;
  vdp: boolean | null;
  decommissioned: boolean | null;
}

export interface Overview {
  network: NetworkId;
  chainId: number;
  generatedAt: number;
  epoch: EpochInfo & { blocksIntoEpoch: number | null; blocksToBoundary: number | null; boundaryBlock: number | null };
  head: { number: number; timestamp: number; blockTimeSec: number };
  totals: {
    validators: number;
    active: number;
    candidates: number;
    inactive: number;
    consensusStakeMon: number;
    executionStakeMon: number;
    avgCommission: number;
    medianCommission: number;
    nakamoto: number;
  };
  history: ReturnType<typeof productionSummary>;
  validators: ValidatorRow[];
}

async function buildOverview(network: NetworkId) {
  const [epoch, history] = await Promise.all([getEpoch(network), getHistory(network)]);
  const at = BigInt(epoch.block);
  const [sets, earlier] = await Promise.all([
    getValidatorSets(network, at),
    getClient(network).getBlock({ blockNumber: BigInt(Math.max(0, epoch.block - 100)) }),
  ]);
  const maxSetId = Math.max(0, ...sets.consensus, ...sets.snapshot, ...sets.execution);
  const validators = await getAllValidators(network, maxSetId, at);
  const delay = epoch.inEpochDelayPeriod;
  const roles = membership(sets, delay);
  const activeValidators = validators.filter((v) => roles(v.id).inConsensus);
  if (!activeValidators.length || activeValidators.length !== activeSet(sets, delay).length) {
    throw new Error("Incomplete active validator set");
  }
  const consensusTotalWei = activeValidators.reduce((a, v) => a + BigInt(activeStake(v, delay)), 0n);
  const consensusTotal = toMon(consensusTotalWei);
  const executionTotal = toMon(validators.filter((v) => roles(v.id).inExecution).reduce((a, v) => a + BigInt(v.stake), 0n));

  const now = Math.floor(Date.now() / 1000);
  const weights = epochWeights(history?.epochs ?? []);
  const totals24 = proposerTotals(windowBuckets(history, now, 86_400), weights);
  const totals1 = proposerTotals(windowBuckets(history, now, 3_600), weights);
  const registry = history?.registry.byId ?? {};

  const rows: ValidatorRow[] = validators.map((v) => {
    const role = roles(v.id);
    const stake = toMon(activeStake(v, delay));
    const share = role.inConsensus && consensusTotal > 0 ? (stake / consensusTotal) * 100 : 0;
    const reg: RegistryEntry | undefined = registry[String(v.id)];
    const b24 = totals24.total ? (totals24.byId.get(v.id) ?? 0) : null;
    const b1 = totals1.total ? (totals1.byId.get(v.id) ?? 0) : null;
    const exp24 = totals24.expected(v.id, share / 100) || null;
    const activeCommission = delay ? v.snapshotCommission : v.consensusCommission;
    return {
      id: v.id,
      name: reg?.name ?? null,
      logo: reg?.logo ?? null,
      authAddress: v.authAddress,
      ...role,
      nextStake: delay ? toMon(v.consensusStake) : null,
      stake: toMon(v.stake),
      consensusStake: stake,
      snapshotStake: toMon(v.snapshotStake),
      stakeShare: share,
      commission: commissionPct(role.inConsensus ? activeCommission : v.commission),
      flags: v.flags,
      blocks24h: b24,
      expected24h: exp24,
      blocks1h: b1,
      performance: exp24 && exp24 > 0 && b24 !== null ? b24 / exp24 : null,
      vdp: reg?.vdp ?? null,
      decommissioned: reg?.decommissioned ?? null,
    };
  });
  rows.sort((a, b) => b.consensusStake - a.consensusStake || b.stake - a.stake || a.id - b.id);

  const active = rows.filter((r) => r.inConsensus);
  const commissions = active.map((r) => r.commission).sort((a, b) => a - b);
  const mid = Math.floor(commissions.length / 2);
  const median = commissions.length % 2 ? commissions[mid] : (commissions[mid - 1] + commissions[mid]) / 2;
  let acc = 0;
  let nakamoto = 0;
  for (const r of active) {
    acc += r.stakeShare;
    nakamoto++;
    if (acc > 100 / 3) break;
  }

  const count = epoch.block - Number(earlier.number);
  const blockTime = count > 0 ? (epoch.timestamp - Number(earlier.timestamp)) / count : 0;
  const overview: Overview = {
    network,
    chainId: NETWORKS[network].chainId,
    generatedAt: Math.floor(now),
    epoch: { ...epoch, ...epochBoundary(epoch) },
    head: { number: epoch.block, timestamp: epoch.timestamp, blockTimeSec: blockTime },
    totals: {
      validators: rows.length,
      active: active.length,
      candidates: rows.filter((r) => r.status === "candidate").length,
      inactive: rows.filter((r) => r.status === "inactive").length,
      consensusStakeMon: consensusTotal,
      executionStakeMon: executionTotal,
      avgCommission: active.length ? active.reduce((a, r) => a + r.commission, 0) / active.length : 0,
      medianCommission: median,
      nakamoto,
    },
    history: productionSummary(history, now, totals24.total),
    validators: rows,
  };
  return { overview, history };
}

// Share exactly the history revision used for the overview with drill-downs.
const getState = cacheFor(buildOverview, 60);
export async function getOverview(network: NetworkId): Promise<Overview> {
  return (await getState(network)).overview;
}

// ---------------------------------------------------------------- validator page

export interface ValidatorDetail {
  network: NetworkId;
  generatedAt: number;
  row: ValidatorRow;
  onchain: ValidatorOnChain;
  registry: RegistryEntry | null;
  rank: number | null;
  totals: Overview["totals"];
  history: Overview["history"];
  epoch: Overview["epoch"];
  /** Hourly proposer counts for the last 7 days (oldest first). */
  hourly: { t: number; blocks: number; mine: number; expected: number }[];
  windows: { label: string; blocks: number; observed: number; expected: number; ratio: number | null }[];
  epochHistory: { epoch: number; startedAt: number; blocks: number; mine: number; stake: number; share: number; valsetSize: number }[];
  delegators: { address: Address; stake: number; unclaimedRewards: number }[];
  delegatorsComplete: boolean;
  delegatorCount: number;
}

async function buildValidatorDetail(network: NetworkId, id: number): Promise<ValidatorDetail | null> {
  const { overview, history } = await getState(network);
  const onchain = await getValidator(network, id, BigInt(overview.head.number));
  if (!onchain) return null;
  const idx = overview.validators.findIndex((r) => r.id === id);
  let row = idx >= 0 ? overview.validators[idx] : null;
  if (!row) {
    // Registered but outside every set: build a minimal row.
    row = {
      id,
      name: history?.registry.byId[String(id)]?.name ?? null,
      logo: history?.registry.byId[String(id)]?.logo ?? null,
      authAddress: onchain.authAddress,
      status: "inactive",
      inConsensus: false,
      inNextSet: overview.epoch.inEpochDelayPeriod ? false : null,
      nextStake: overview.epoch.inEpochDelayPeriod ? 0 : null,
      inSnapshot: false,
      inExecution: false,
      stake: toMon(onchain.stake),
      consensusStake: toMon(onchain.consensusStake),
      snapshotStake: toMon(onchain.snapshotStake),
      stakeShare: 0,
      commission: commissionPct(onchain.commission),
      flags: onchain.flags,
      blocks24h: null,
      expected24h: null,
      blocks1h: null,
      performance: null,
      vdp: null,
      decommissioned: null,
    };
  }
  const share = row.stakeShare / 100;
  const now = overview.generatedAt;
  const weights = epochWeights(history?.epochs ?? []);
  const hourly = (history?.hours ?? [])
    .filter((h) => h.t + 3600 > now - 7 * 86_400)
    .map((h) => ({
      t: h.t, blocks: h.blocks, mine: h.p[String(id)] ?? 0,
      expected: proposerTotals([h], weights).expected(id, share),
    }));

  const windows = [
    ["1h", 3_600],
    ["24h", 86_400],
    ["7d", 7 * 86_400],
  ].map(([label, secs]) => {
    const totals = proposerTotals(windowBuckets(history, now, Number(secs)), weights);
    const mine = totals.byId.get(id) ?? 0;
    const expected = totals.expected(id, share);
    return { label: String(label), blocks: mine, observed: totals.total, expected, ratio: expected > 0 ? mine / expected : null };
  });
  const epochHistory = (history?.epochs ?? [])
    .slice()
    .sort((a, b) => b.epoch - a.epoch)
    .map((e) => {
      const stakeWei = e.stake[String(id)];
      const total = Object.values(e.stake).reduce((a, s) => a + BigInt(s), 0n);
      const stake = stakeWei ? toMon(stakeWei) : 0;
      return {
        epoch: e.epoch,
        startedAt: e.startedAt,
        blocks: e.blocks,
        mine: e.p[String(id)] ?? 0,
        stake,
        share: total > 0n && stakeWei ? (toMon(stakeWei) / toMon(total)) * 100 : 0,
        valsetSize: e.valset.length,
      };
    });

  const at = BigInt(overview.head.number);
  const { delegators, complete } = await getDelegatorsOf(network, id, 3, at);
  const stakes = await getDelegatorStakes(network, id, delegators, at);
  const delegatorRows = stakes
    .map((s) => ({ address: s.address, stake: toMon(s.stake), unclaimedRewards: toMon(s.unclaimedRewards) }))
    .sort((a, b) => b.stake - a.stake);

  return {
    network,
    generatedAt: Math.floor(now),
    row,
    onchain,
    registry: history?.registry.byId[String(id)] ?? null,
    rank: idx >= 0 ? idx + 1 : null,
    totals: overview.totals,
    history: overview.history,
    epoch: overview.epoch,
    hourly,
    windows,
    epochHistory,
    delegators: delegatorRows,
    delegatorsComplete: complete,
    delegatorCount: delegators.length,
  };
}

export const getValidatorDetail = cacheFor(buildValidatorDetail, 60);

// ---------------------------------------------------------------- epoch page

export interface EpochView {
  network: NetworkId;
  generatedAt: number;
  epoch: Overview["epoch"];
  head: Overview["head"];
  history: Overview["history"];
  nextCount: number | null;
  joining: ValidatorRow[];
  leaving: ValidatorRow[];
  waiting: ValidatorRow[];
  activeCount: number;
  snapshotCount: number;
  minActiveStake: number;
  epochs: { epoch: number; startedAt: number; firstBlock: number; lastBlock: number; blocks: number; valsetSize: number; totalStake: number; topProposer: { id: number; name: string | null; blocks: number } | null }[];
  hours: { t: number; blocks: number; proposers: number }[];
}

async function buildEpochView(network: NetworkId): Promise<EpochView> {
  const { overview, history } = await getState(network);
  const rows = overview.validators;
  const names = new Map(rows.map((r) => [r.id, r.name]));
  const active = rows.filter((r) => r.inConsensus);
  const epochs = (history?.epochs ?? [])
    .slice()
    .sort((a, b) => b.epoch - a.epoch)
    .map((e) => {
      const top = Object.entries(e.p).sort((a, b) => b[1] - a[1])[0];
      return {
        epoch: e.epoch,
        startedAt: e.startedAt,
        firstBlock: e.firstBlock,
        lastBlock: e.lastBlock,
        blocks: e.blocks,
        valsetSize: e.valset.length,
        totalStake: toMon(Object.values(e.stake).reduce((a, s) => a + BigInt(s), 0n)),
        topProposer: top ? { id: Number(top[0]), name: names.get(Number(top[0])) ?? null, blocks: top[1] } : null,
      };
    });
  return {
    network,
    generatedAt: overview.generatedAt,
    epoch: overview.epoch,
    head: overview.head,
    history: overview.history,
    nextCount: overview.epoch.inEpochDelayPeriod ? rows.filter((r) => r.inNextSet).length : null,
    joining: rows.filter((r) => r.status === "joining"),
    leaving: rows.filter((r) => r.status === "leaving"),
    waiting: rows.filter((r) => r.status === "candidate").sort((a, b) => b.stake - a.stake),
    activeCount: active.length,
    snapshotCount: rows.filter((r) => r.inSnapshot).length,
    minActiveStake: active.length ? Math.min(...active.map((r) => r.consensusStake)) : 0,
    epochs,
    hours: (history?.hours ?? []).map((h) => ({ t: h.t, blocks: h.blocks, proposers: Object.keys(h.p).length })),
  };
}

export const getEpochView = cacheFor(buildEpochView, 60);

// ---------------------------------------------------------------- delegator page

export interface DelegatorView {
  network: NetworkId;
  generatedAt: number;
  address: Address;
  epoch: number;
  positions: {
    valId: number;
    name: string | null;
    logo: string | null;
    status: ValidatorStatus;
    commission: number;
    stake: number;
    unclaimedRewards: number;
    pendingStake: number;
    pendingEpoch: number | null;
    nextPendingStake: number;
    nextPendingEpoch: number | null;
  }[];
  withdrawals: { valId: number; name: string | null; withdrawId: number; amount: number; withdrawEpoch: number; claimableEpoch: number; claimable: boolean }[];
  totals: { stake: number; unclaimedRewards: number; pendingStake: number; withdrawing: number };
}

async function buildDelegatorView(network: NetworkId, address: Address): Promise<DelegatorView> {
  const overview = await getOverview(network);
  const at = BigInt(overview.head.number);
  const valIds = await getDelegations(network, address, at);
  const [positions, withdrawals] = await Promise.all([
    getDelegatorPositions(network, address, valIds, at),
    getWithdrawals(network, address, valIds, at),
  ]);
  const byId = new Map(overview.validators.map((r) => [r.id, r]));
  const rows = positions.map((p) => {
    const v = byId.get(p.valId);
    return {
      valId: p.valId,
      name: v?.name ?? null,
      logo: v?.logo ?? null,
      status: v?.status ?? ("inactive" as ValidatorStatus),
      commission: v?.commission ?? 0,
      stake: toMon(p.stake),
      unclaimedRewards: toMon(p.unclaimedRewards),
      pendingStake: toMon(p.deltaStake),
      pendingEpoch: p.deltaStake !== "0" ? p.deltaEpoch : null,
      nextPendingStake: toMon(p.nextDeltaStake),
      nextPendingEpoch: p.nextDeltaStake !== "0" ? p.nextDeltaEpoch : null,
    };
  });
  const w = withdrawals.map((x) => ({
    valId: x.valId,
    name: byId.get(x.valId)?.name ?? null,
    withdrawId: x.withdrawId,
    amount: toMon(x.amount),
    withdrawEpoch: x.withdrawEpoch,
    ...withdrawalState(x.withdrawEpoch, overview.epoch.epoch),
  }));
  return {
    network,
    generatedAt: overview.generatedAt,
    address,
    epoch: overview.epoch.epoch,
    positions: rows.sort((a, b) => b.stake - a.stake),
    withdrawals: w,
    totals: {
      stake: rows.reduce((a, r) => a + r.stake, 0),
      unclaimedRewards: rows.reduce((a, r) => a + r.unclaimedRewards, 0),
      pendingStake: rows.reduce((a, r) => a + r.pendingStake + r.nextPendingStake, 0),
      withdrawing: w.reduce((a, r) => a + r.amount, 0),
    },
  };
}

export const getDelegatorView = cacheFor(buildDelegatorView, 30);

// ---------------------------------------------------------------- live proposers (last N blocks)

export interface LiveProposers {
  from: number;
  to: number;
  blocks: { number: number; timestamp: number; proposer: number; name: string | null }[];
}

async function buildLiveProposers(network: NetworkId): Promise<LiveProposers> {
  const [head, history] = await Promise.all([getClient(network).getBlockNumber({ cacheTime: 0 }), getHistory(network)]);
  const to = Number(head);
  const from = Math.max(1, to - 59);
  const rewards = await getRewards(network, from, to);
  const names = history?.registry.byId ?? {};
  const blocks = [];
  for (let b = to; b >= from; b--) {
    const reward = rewards.get(b);
    if (!reward) continue;
    const { timestamp, proposer } = reward;
    blocks.push({ number: b, timestamp, proposer, name: names[proposer]?.name ?? null });
  }
  if (!blocks.length) throw new Error("Missing recent proposal data");
  return { from, to, blocks };
}

export const getLiveProposers = cacheFor(buildLiveProposers, 20);
