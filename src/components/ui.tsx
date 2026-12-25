import Link from "next/link";
import { ValidatorLogo } from "./ValidatorLogo";
import type { ValidatorStatus } from "@/lib/model";

export function Stat({ label, value, sub, mono = true }: { label: string; value: React.ReactNode; sub?: React.ReactNode; mono?: boolean }) {
  return (
    <div className="card break-words px-3 py-3 sm:px-4">
      <div className="text-xs uppercase tracking-wide text-muted">{label}</div>
      <div className={`mt-1 text-xl font-semibold ${mono ? "num" : ""}`}>{value}</div>
      {sub ? <div className="mt-0.5 text-xs text-muted">{sub}</div> : null}
    </div>
  );
}

const STATUS: Record<ValidatorStatus, { label: string; cls: string; title: string }> = {
  active: { label: "active", cls: "bg-ok/15 text-ok", title: "Active in the current epoch" },
  joining: { label: "joining", cls: "bg-info/15 text-info", title: "Joins the active set next epoch" },
  leaving: { label: "leaving", cls: "bg-warn/15 text-warn", title: "Leaves the active set next epoch" },
  candidate: { label: "candidate", cls: "bg-panel-2 text-muted", title: "Registered with stake but outside the top 200" },
  inactive: { label: "inactive", cls: "bg-panel-2 text-muted", title: "Registered and outside the active and execution sets" },
};

export function StatusBadge({ status }: { status: ValidatorStatus }) {
  const s = STATUS[status];
  return (
    <span title={s.title} className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${s.cls}`}>
      {s.label}
    </span>
  );
}

export function PerfBar({ ratio }: { ratio: number | null }) {
  if (ratio === null) return <span className="text-muted">–</span>;
  const pct = Math.min(150, ratio * 100);
  const color = ratio >= 0.9 ? "bg-ok" : ratio >= 0.6 ? "bg-warn" : "bg-bad";
  return (
    <span className="inline-flex items-center gap-2" title={`${(ratio * 100).toFixed(0)}% of the blocks expected from stake share`}>
      <span className="inline-block h-2 w-14 rounded bg-panel-2 overflow-hidden sm:w-20">
        <span className={`block h-full ${color}`} style={{ width: `${Math.min(100, pct / 1.5)}%` }} />
      </span>
      <span className="num text-xs">{(ratio * 100).toFixed(0)}%</span>
    </span>
  );
}

export function ValidatorName({
  network,
  id,
  name,
  logo,
  link = true,
}: {
  network: string;
  id: number;
  name: string | null;
  logo?: string | null;
  link?: boolean;
}) {
  const inner = (
    <span className="inline-flex max-w-full items-center gap-2 min-w-0">
      <ValidatorLogo key={logo ?? id} id={id} logo={logo} />
      <span className="truncate">
        <span className="font-medium">{name ?? `Validator #${id}`}</span>
        {name ? <span className="ml-1.5 text-xs text-muted">#{id}</span> : null}
      </span>
    </span>
  );
  return link ? (
    <Link href={`/${network}/validator/${id}`} prefetch={false} className="hover:text-accent-2">
      {inner}
    </Link>
  ) : (
    inner
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="card px-4 py-8 text-center text-sm text-muted">{children}</div>;
}

export function Footer() {
  return (
    <footer className="mt-12 border-t border-line py-6 text-xs text-muted">
      <div className="mx-auto max-w-7xl px-4 flex flex-wrap gap-x-6 gap-y-2">
        <span>Live staking data from Monad RPC. Block history updates on a separate schedule.</span>
        <a className="hover:text-fg" href="https://gabbe-x.github.io/monad-rpc-monitor/">RPC monitor</a>
        <a className="hover:text-fg" href="https://github.com/Gabbe-x/monad-validators">Source on GitHub</a>
        <a className="hover:text-fg" href="https://github.com/monad-developers/validator-info">Validator registry</a>
        <a className="hover:text-fg" href="https://docs.monad.xyz/reference/staking/api">Staking docs</a>
      </div>
    </footer>
  );
}
