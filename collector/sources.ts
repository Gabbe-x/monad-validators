import { existsSync, readFileSync } from "node:fs";
import { NETWORKS, type NetworkId } from "../src/lib/chains";
import { isHistoryFile, type HistoryFile, type RegistryEntry } from "../src/lib/history-data";

const REGISTRY_TTL = 6 * 3600;
const registryRepo = "monad-developers/validator-info";

async function github(path: string, options: { raw?: boolean; optional?: boolean } = {}) {
  const headers: Record<string, string> = {
    "user-agent": "monad-validators-collector",
    accept: options.raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
  };
  if (process.env.GITHUB_TOKEN) headers.authorization = "Bearer " + process.env.GITHUB_TOKEN;
  const response = await fetch("https://api.github.com/repos/" + path, {
    headers, signal: AbortSignal.timeout(8000), redirect: "error",
  });
  if (response.status === 404 && options.optional) return null;
  if (!response.ok) throw new Error("GitHub API returned " + response.status);
  return response.json();
}

/** In Actions, avoid counting previously scanned blocks again after a stale
 * raw.githubusercontent.com download. Keep a valid local copy as fallback. */
export async function readPrevious(network: NetworkId, path: string): Promise<HistoryFile | null> {
  let prev: HistoryFile | null = null;
  if (existsSync(path)) {
    try {
      const file: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (!isHistoryFile(file, network)) throw new Error("Invalid history file " + path);
      prev = file;
    } catch (error) {
      if (process.env.GITHUB_ACTIONS !== "true") throw error;
      console.warn("Local history unavailable", String(error));
    }
  }
  const repo = process.env.GITHUB_REPOSITORY;
  if (process.env.GITHUB_ACTIONS === "true" && repo && process.env.GITHUB_TOKEN) {
    try {
      const file: unknown = await github(repo + "/contents/" + network + ".json?ref=data", { raw: true, optional: true });
      if (file === null && !prev && !existsSync(path)) {
        // A new fork has no data branch on its first run.
        if (await github(repo + "/git/ref/heads/data", { optional: true }) === null) return null;
      }
      if (!isHistoryFile(file, network)) throw new Error("Invalid history on data branch");
      if (!prev || file.head >= prev.head) return file;
    } catch (error) {
      console.warn("Could not verify previous history via GitHub API", String(error));
      if (!prev) throw new Error("Refusing to overwrite an unreadable data branch");
    }
  }
  return prev;
}

type Registry = HistoryFile["registry"];
type TreeItem = { path: string; type: string; sha: string };

export async function fetchRegistry(network: NetworkId, previous?: Registry): Promise<Registry> {
  const now = Math.floor(Date.now() / 1000);
  if (previous && now - previous.updatedAt < REGISTRY_TTL) return previous;
  const dir = NETWORKS[network].registryDir;
  try {
    const { tree, truncated } = await github(registryRepo + "/git/trees/main?recursive=1") as {
      tree: TreeItem[]; truncated: boolean;
    };
    const hash = tree.find((item) => item.path === dir && item.type === "tree")?.sha;
    if (!hash || truncated) throw new Error("Incomplete registry tree");
    if (previous?.tree === hash) return { ...previous, updatedAt: now };

    const files = tree.filter((t) => t.type === "blob" && t.path.startsWith(dir + "/") &&
      t.path.endsWith(".json") && !t.path.includes("_validators"));
    const byId: Record<string, RegistryEntry> = {};
    let idx = 0;
    const deadline = Date.now() + 30_000;
    async function worker() {
      while (idx < files.length && Date.now() < deadline) {
        const f = files[idx++];
        try {
          const res = await fetch("https://raw.githubusercontent.com/" + registryRepo + "/main/" + f.path, {
            signal: AbortSignal.timeout(5000),
          });
          if (!res.ok) continue;
          const e = (await res.json()) as RegistryEntry;
          if (Number.isSafeInteger(e.id) && typeof e.name === "string" && e.name) byId[e.id] = e;
        } catch {
          // A single unavailable entry should not remove a known validator name.
        }
      }
    }
    await Promise.all(Array.from({ length: 8 }, worker));
    const count = Object.keys(byId).length;
    console.log("registry: %d validators from %d files", count, files.length);
    if (!count) throw new Error("Empty registry");
    if (count < files.length) return { updatedAt: now, byId: { ...previous?.byId, ...byId } };
    return { updatedAt: now, tree: hash, byId };
  } catch (error) {
    console.warn("Registry refresh failed", String(error));
    return previous ?? { updatedAt: 0, byId: {} };
  }
}
