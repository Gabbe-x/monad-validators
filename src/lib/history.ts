import { cacheFor } from "./cache";
import type { NetworkId } from "./chains";
import { isHistoryFile, type HistoryFile } from "./history-data";

export type { EpochRecord, HistoryFile, HourBucket, RegistryEntry } from "./history-data";

const STALE_AFTER_S = 12 * 60;
let lastDispatch = 0;

/**
 * GitHub's cron for scheduled workflows is best-effort and, on busy days, fires only every
 * few hours. When GITHUB_DISPATCH_TOKEN (a fine-grained token with Actions: write on this
 * repository) is configured, the app kicks the collector itself whenever the published
 * history is older than STALE_AFTER_S. Visitors therefore keep the data fresh; the workflow's
 * concurrency group makes duplicate dispatches harmless.
 */
function maybeDispatchCollector(updatedAt: number | null): void {
  const token = process.env.GITHUB_DISPATCH_TOKEN;
  const repo = process.env.GITHUB_DISPATCH_REPO ?? "Gabbe-x/monad-validators";
  if (!token) return;
  const now = Date.now() / 1000;
  if (updatedAt !== null && now - updatedAt < STALE_AFTER_S) return;
  if (now - lastDispatch < STALE_AFTER_S / 2) return;
  lastDispatch = now;
  fetch(`https://api.github.com/repos/${repo}/actions/workflows/collect.yml/dispatches`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/json" },
    body: JSON.stringify({ ref: "main" }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => undefined);
}

const DATA_REPO = process.env.GITHUB_DISPATCH_REPO ?? "Gabbe-x/monad-validators";
const DATA_BRANCH = "data";
let refMemo: { sha: string; at: number } | null = null;

/**
 * raw.githubusercontent.com serves branch URLs from a CDN that ignores query strings and
 * can return a copy that is well over its 5-minute TTL. Content addressed by commit SHA is
 * immutable and therefore always correct, so resolve the branch head first (one small API
 * call, memoised for two minutes) and fetch by SHA. Falls back to the branch URL if the API
 * is unavailable or rate limited.
 */
async function resolveDataUrl(network: NetworkId): Promise<string> {
  if (process.env.HISTORY_BASE_URL) return `${process.env.HISTORY_BASE_URL}/${network}.json`;
  const now = Date.now();
  if (!refMemo || now - refMemo.at > 120_000) {
    try {
      const headers: Record<string, string> = { accept: "application/vnd.github+json", "user-agent": "monad-validators" };
      const token = process.env.GITHUB_DISPATCH_TOKEN;
      if (token) headers.authorization = `Bearer ${token}`;
      const res = await fetch(`https://api.github.com/repos/${DATA_REPO}/git/ref/heads/${DATA_BRANCH}`, {
        headers,
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const ref = (await res.json()) as { object?: { sha?: string } };
        if (ref.object?.sha) refMemo = { sha: ref.object.sha, at: now };
      }
    } catch {
      /* fall through to the branch URL */
    }
  }
  const rev = refMemo && now - refMemo.at <= 120_000 ? refMemo.sha : DATA_BRANCH;
  return `https://raw.githubusercontent.com/${DATA_REPO}/${rev}/${network}.json`;
}

const lastGood = new Map<NetworkId, HistoryFile>();

async function fetchHistory(network: NetworkId): Promise<HistoryFile | null> {
  const primary = await resolveDataUrl(network);
  const urls = new Set([primary]);
  if (!process.env.HISTORY_BASE_URL) {
    urls.add(`https://raw.githubusercontent.com/${DATA_REPO}/${DATA_BRANCH}/${network}.json`);
  }
  for (const url of urls) {
    try {
      const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(6000) });
      if (!res.ok) continue;
      const data: unknown = await res.json();
      if (!isHistoryFile(data, network)) continue;
      const prev = lastGood.get(network);
      if (!prev || data.updatedAt >= prev.updatedAt) lastGood.set(network, data);
      break;
    } catch {
      // The immutable URL may be briefly unavailable after the data branch changes.
    }
  }
  const data = lastGood.get(network) ?? null;
  maybeDispatchCollector(data?.updatedAt ?? null);
  return data;
}

export const getHistory = cacheFor(fetchHistory, 120);
