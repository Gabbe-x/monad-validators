"use client";

import Link from "next/link";
import { useState } from "react";
import { NETWORKS, type NetworkId } from "@/lib/chains";
import { fmtNum } from "@/lib/format";
import type { LiveProposers } from "@/lib/model";

export function RecentBlocks({ network }: { network: NetworkId }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<LiveProposers | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  async function check() {
    setLoading(true);
    setError(false);
    try {
      const response = await fetch("/api/" + network + "/blocks", {
        cache: "no-store", signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error("Cannot read proposals");
      const next = await response.json() as LiveProposers;
      if (!next.blocks?.length) throw new Error("No observations");
      setData(next);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }

  const counts = new Map<number, number>();
  for (const { proposer } of data?.blocks ?? []) counts.set(proposer, (counts.get(proposer) ?? 0) + 1);
  const net = NETWORKS[network];
  return (
    <>
      <button type="button" className="cursor-pointer rounded-md border border-line px-3 py-2 text-sm text-accent-2 hover:bg-panel-2"
        aria-expanded={open} aria-controls="recent-blocks" onClick={() => {
          setOpen(!open);
          if (!open && !loading) void check();
        }}>
        {open ? "Hide recent blocks" : "Check last 60 blocks"}
      </button>
      <div id="recent-blocks" hidden={!open} className="w-full min-w-0 border-t border-line pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="status">
            {loading ? "Reading proposals from RPC…" : data ? (
              <span className="num">
                {data.blocks.length}/{data.to - data.from + 1} blocks observed · {counts.size} proposers · {net.name}
              </span>
            ) : null}
          </div>
          <button type="button" className="cursor-pointer text-accent-2 hover:underline disabled:opacity-50"
            disabled={loading} onClick={check}>Refresh blocks</button>
        </div>
        {error ? <p role="alert" className="mt-2 text-warn">
          Could not refresh proposals. {data ? "The table shows the last successful check." : "Try again in a moment."}
        </p> : null}
        {data ? (
          <div className="table-wrap mt-2 max-h-72" tabIndex={0} role="region" aria-label="Recent proposals">
            <table className="data">
              <thead className="sticky top-0 bg-panel">
                <tr><th>Block</th><th>Time UTC</th><th>Proposer</th><th className="text-right">By this proposer</th></tr>
              </thead>
              <tbody>
                {data.blocks.map((row) => (
                  <tr key={row.number}>
                    <td className="num">
                      <a className="text-accent-2 hover:underline" target="_blank" rel="noopener noreferrer"
                        href={net.explorer.block(row.number)}>#{fmtNum(row.number)} ↗</a>
                    </td>
                    <td className="num text-muted">{new Date(row.timestamp * 1000).toISOString().slice(11, 19)}</td>
                    <td><Link prefetch={false} href={"/" + network + "/validator/" + row.proposer}
                      className="hover:text-accent-2">{row.name ?? "Validator"} #{row.proposer}</Link></td>
                    <td className="num text-right">{counts.get(row.proposer)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <p className="mt-2 text-muted">Read separately from scheduled history. The RPC feed is cached for 20 seconds.</p>
      </div>
    </>
  );
}
