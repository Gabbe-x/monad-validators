import { PROTOCOL } from "./chains";
import type { EpochInfo, ValidatorOnChain, ValidatorSets } from "./staking";

export type ValidatorStatus = "active" | "joining" | "leaving" | "candidate" | "inactive";

// The precompile rotates consensus into snapshot at the boundary. Rewards keep
// using that snapshot until the delay ends. See StakingContract::this_epoch_view.
// https://github.com/category-labs/monad/blob/main/category/execution/monad/staking/staking_contract.hpp
export function activeStake(v: ValidatorOnChain, delay: boolean) {
  return delay ? v.snapshotStake : v.consensusStake;
}

export function activeSet(sets: ValidatorSets, delay: boolean) {
  return delay ? sets.snapshot : sets.consensus;
}

export function membership(sets: ValidatorSets, delay: boolean) {
  const active = new Set(activeSet(sets, delay));
  const snapshot = new Set(sets.snapshot);
  const execution = new Set(sets.execution);
  const next = delay ? new Set(sets.consensus) : null;
  return (id: number) => {
    const inConsensus = active.has(id);
    const inNextSet = next?.has(id) ?? null;
    const inExecution = execution.has(id);
    let status: ValidatorStatus;
    if (inConsensus) status = inNextSet === false ? "leaving" : "active";
    else if (inNextSet) status = "joining";
    else status = inExecution ? "candidate" : "inactive";
    return { status, inConsensus, inNextSet, inSnapshot: snapshot.has(id), inExecution };
  };
}

export function epochBoundary(info: EpochInfo) {
  const length = PROTOCOL.epochLengthBlocks;
  // The change is already visible in the post-state of block N * length - 1.
  const boundaryBlock = (info.epoch + Number(info.inEpochDelayPeriod)) * length - 1;
  const blocksToBoundary = Math.max(0, boundaryBlock - info.block);
  return { boundaryBlock, blocksToBoundary, blocksIntoEpoch: Math.max(0, length - blocksToBoundary) };
}

export function withdrawalState(withdrawEpoch: number, currentEpoch: number) {
  // getWithdrawalRequest returns the activation epoch. withdraw() applies a
  // separate delay before allowing the request to be claimed.
  const claimableEpoch = withdrawEpoch + PROTOCOL.withdrawalDelayEpochs;
  return { claimableEpoch, claimable: currentEpoch >= claimableEpoch };
}
