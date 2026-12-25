/**
 * Historical data produced by the collector (collector/collect.ts) and published
 * on the `data` branch of this repository. The app only reads it.
 */
import type { NetworkId } from "./chains";

/** Epoch tables have a fixed size. A week of observations can span more epochs. */
export const EPOCH_TABLE_SIZE = 30;

export function recentEpochs(history: HistoryFile | null) {
  return (history?.epochs ?? []).slice().sort((a, b) => b.epoch - a.epoch).slice(0, EPOCH_TABLE_SIZE);
}

export interface RegistryEntry {
  id: number;
  name: string;
  secp: string;
  bls?: string;
  website?: string;
  description?: string;
  logo?: string;
  x?: string;
  registration_date?: string;
  decommissioned?: boolean;
  vdp?: boolean;
}

export interface HourBucket {
  /** Unix seconds at the start of this bucket. */
  t: number;
  /** Blocks observed in the hour. */
  blocks: number;
  /** Validator id -> blocks proposed. */
  p: Record<string, number>;
  /** Number of observations per epoch, used for stake-weighted expectations. */
  epochs?: Record<string, number>;
}

export interface EpochRecord {
  epoch: number;
  /** Confirmed using the active set during both normal and delay periods. */
  activeStakeVerified?: boolean;
  firstBlock: number;
  lastBlock: number;
  /** Unix seconds of the first block seen in this epoch. */
  startedAt: number;
  blocks: number;
  p: Record<string, number>;
  /** Validator id -> consensus stake (wei, decimal string) captured at the first scan inside the epoch. */
  stake: Record<string, string>;
  /** Consensus validator set at the first scan inside the epoch. */
  valset: number[];
}

export interface HistoryFile {
  schema: 1;
  /** 2 = every block attributed to its real epoch. */
  epochAttribution?: number;
  network: NetworkId;
  updatedAt: number;
  head: number;
  headTimestamp: number;
  epoch: number;
  inEpochDelayPeriod: boolean;
  scan: {
    fromBlock: number;
    toBlock: number;
    blocksScanned: number;
    repairedBlocks?: number;
    lastObservedAt?: number;
    gaps: [number, number][];
  };
  hours: HourBucket[];
  /** Five-minute resolution at the edges of the 1h and 24h windows. */
  recent?: HourBucket[];
  epochs: EpochRecord[];
  registry: { updatedAt: number; tree?: string; byId: Record<string, RegistryEntry> };
}

export function isHistoryFile(data: unknown, network: NetworkId): data is HistoryFile {
  const h = data as Partial<HistoryFile> | null;
  return h?.schema === 1 && h.network === network && Number.isSafeInteger(h.head) &&
    Number.isSafeInteger(h.headTimestamp) && Number.isSafeInteger(h.updatedAt) &&
    Array.isArray(h.scan?.gaps) && Array.isArray(h.hours) && Array.isArray(h.epochs) &&
    !!h.registry?.byId && (h.recent === undefined || Array.isArray(h.recent));
}
