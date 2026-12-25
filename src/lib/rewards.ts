import { parseAbiItem } from "viem";
import { PROTOCOL, type NetworkId } from "./chains";
import { getClient } from "./client";
import { getEpoch } from "./staking";
import { STAKING_ABI } from "./staking-abi";

// The staking precompile also emits ValidatorRewarded for externalReward.
// Only the system transaction identifies the proposer of the block.
// https://github.com/category-labs/monad/blob/main/category/execution/monad/system_sender.hpp
export const SYSTEM_SENDER = "0x6f49a8f621353f12378d0046e7d7e4b9b249dc9e";
const rewardEvent = parseAbiItem(
  "event ValidatorRewarded(uint64 indexed validatorId, address indexed from, uint256 amount, uint64 epoch)",
);
export const LOG_BATCH_SIZE = 100;

export interface Reward {
  block: number;
  timestamp: number;
  epoch: number;
  proposer: number;
}

interface RewardLog {
  address: string;
  removed: boolean;
  blockNumber: bigint | null;
  blockTimestamp?: bigint | null;
  args: { from: string; validatorId: bigint; epoch: bigint };
}

/** A conflicting or incomplete response leaves a hole for a separate lookup. */
export function decodeRewards(logs: RewardLog[], from: number, to: number): Map<number, Reward> {
  const rewards = new Map<number, Reward>();
  const conflicts = new Set<number>();
  for (const log of logs) {
    if (log.removed || log.address.toLowerCase() !== PROTOCOL.stakingPrecompile ||
        log.args.from.toLowerCase() !== SYSTEM_SENDER) continue;
    const block = Number(log.blockNumber);
    if (!Number.isSafeInteger(block) || block < from || block > to || conflicts.has(block)) continue;
    const timestamp = Number(log.blockTimestamp);
    const epoch = Number(log.args.epoch);
    const proposer = Number(log.args.validatorId);
    if (![timestamp, epoch, proposer].every((n) => Number.isSafeInteger(n) && n > 0)) continue;
    const old = rewards.get(block);
    if (old && (old.timestamp !== timestamp || old.epoch !== epoch || old.proposer !== proposer)) {
      rewards.delete(block);
      conflicts.add(block);
      continue;
    }
    rewards.set(block, { block, timestamp, epoch, proposer });
  }
  return rewards;
}

/** One bounded log query, with direct precompile reads only for isolated holes. */
export async function getRewards(network: NetworkId, from: number, to: number): Promise<Map<number, Reward>> {
  const count = to - from + 1;
  if (from < 1 || count < 1 || count > LOG_BATCH_SIZE) throw new RangeError("Invalid reward log range");
  const client = getClient(network);
  const logs = await client.getLogs({
    address: PROTOCOL.stakingPrecompile,
    event: rewardEvent,
    args: { from: SYSTEM_SENDER },
    fromBlock: BigInt(from),
    toBlock: BigInt(to),
    strict: true,
  });
  const rewards = decodeRewards(logs, from, to);
  if (count - rewards.size <= 3) {
    for (let block = from; block <= to; block++) {
      if (rewards.has(block)) continue;
      try {
        const [id, info] = await Promise.all([
          client.readContract({
            address: PROTOCOL.stakingPrecompile,
            abi: STAKING_ABI,
            functionName: "getProposerValId",
            blockNumber: BigInt(block),
          }),
          getEpoch(network, block),
        ]);
        const proposer = Number(id);
        if (proposer > 0 && Number.isSafeInteger(proposer) && info.block === block) {
          rewards.set(block, { block, timestamp: info.timestamp, epoch: info.epoch, proposer });
        }
      } catch {
        // Keep this height in the repair queue. An RPC failure is never a zero vote.
      }
    }
  }
  return rewards;
}
