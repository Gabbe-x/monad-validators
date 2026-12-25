"use client";

import { useEffect, useState } from "react";
import { fmtDate, fmtNum, timeAgo } from "@/lib/format";
import type { Overview } from "@/lib/model";
import type { NetworkId } from "@/lib/chains";
import { RecentBlocks } from "./RecentBlocks";

type History = Overview["history"];

export function HistoryCoverage({ history, now, network }: { history: History; now: number; network?: NetworkId }) {
  const [time, setTime] = useState(now);
  useEffect(() => {
    const timer = setInterval(() => setTime(Date.now() / 1000), 30_000);
    return () => clearInterval(timer);
  }, []);
  const { lastObservedAt, coveredHours, hourlyCoverage, blocks24h } = history;
  const stale = lastObservedAt === null || Math.max(now, time) - lastObservedAt > 1800;
  const peak = Math.max(1, ...hourlyCoverage.map((h) => h.blocks));
  return (
    <section aria-label="Block history coverage" className="card mt-4 flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
      <div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="font-medium">Block history</h2>
          <span className={stale ? "text-warn" : "text-ok"}>
            {lastObservedAt === null ? "History unavailable" :
              (stale ? "Delayed · " : "") + "Last observation " + timeAgo(lastObservedAt, Math.max(time, now))}
          </span>
        </div>
        <p className="mt-1 text-muted">
          {history.available ? fmtNum(blocks24h) + " blocks observed in 24h" : "No samples in the last 24h"}
          {lastObservedAt !== null ? <span className="whitespace-nowrap"> · {fmtDate(lastObservedAt)}</span> : null}
        </p>
      </div>
      <div className="min-w-0 w-full sm:w-64">
        <div className="flex h-5 items-end gap-[3px]" role="img" aria-label={coveredHours + " of 24 UTC hours with observations"}>
          {hourlyCoverage.map(({ t, blocks }) => (
            <span key={t} title={fmtDate(t) + " · " + fmtNum(blocks) + " observed blocks"}
              className={"flex-1 rounded-sm " + (blocks ? "bg-accent-2" : "bg-line")}
              style={{ height: blocks ? Math.max(14, blocks / peak * 100) + "%" : "100%" }} />
          ))}
        </div>
        <div className="mt-1 flex justify-between text-muted">
          <span>{coveredHours}/24 hours sampled</span><span>Gray = no samples</span>
        </div>
      </div>
      {network ? <RecentBlocks key={network} network={network} /> : null}
    </section>
  );
}

type Point = { t: number; value: number; expected?: number };

/** Hourly samples keep their UTC spacing. Never draw a line across missing hours. */
export function HourlyChart({ points, label }: { points: Point[]; label: string }) {
  const [cursor, setCursor] = useState<number | null>(null);
  if (!points.length) return null;
  const start = points[0].t;
  const end = points[points.length - 1].t;
  const hours = (end - start) / 3600;
  const peak = Math.max(1, ...points.flatMap((p) => [p.value, p.expected ?? 0]));
  const x = (t: number) => 4 + ((t - start) / Math.max(3600, end - start)) * 592;
  const y = (v: number) => 112 - (v / peak) * 104;
  const path = (key: "value" | "expected") => points.map((p, i) => {
    const contiguous = i && p.t - points[i - 1].t === 3600;
    return (contiguous ? "L" : "M") + x(p.t) + "," + y(p[key] ?? 0);
  }).join(" ");
  const offset = Math.min(hours, cursor ?? hours);
  const ts = start + offset * 3600;
  const selected = points.find((p) => p.t === ts);
  const detail = selected ? fmtNum(selected.value) + " " + label +
    (selected.expected === undefined ? "" : " · " + fmtNum(selected.expected, 1) + " expected") : "No samples";
  const hasExpected = points[0].expected !== undefined;
  return (
    <div className="mt-3">
      <div className="flex flex-wrap justify-between gap-1 text-xs">
        <span className="text-muted">{fmtDate(ts)}</span><span className="num">{detail}</span>
      </div>
      <div className="relative my-2 rounded focus-within:ring-2 focus-within:ring-accent" onMouseLeave={() => setCursor(null)}
        onMouseMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          setCursor(Math.max(0, Math.round((event.clientX - box.left) / box.width * hours)));
        }}>
        <svg viewBox="0 0 600 120" className="h-[120px] w-full" preserveAspectRatio="none" aria-hidden>
          {[8, 60, 112].map((line) => <path key={line} d={"M0," + line + "h600"} stroke="var(--line)" />)}
          {hasExpected ? <path d={path("expected")} fill="none" stroke="var(--muted)" strokeDasharray="4 4" /> : null}
          <path d={path("value")} fill="none" stroke="var(--accent-2)" strokeWidth="2" />
          {points.map((p, i) => {
            if (points[i - 1]?.t === p.t - 3600 || points[i + 1]?.t === p.t + 3600) return null;
            return <circle key={p.t} cx={x(p.t)} cy={y(p.value)} r="2" fill="var(--accent-2)" />;
          })}
          <path d={"M" + x(ts) + ",0v120"} stroke="var(--muted)" opacity=".6" />
          {selected ? <circle cx={x(ts)} cy={y(selected.value)} r="3" fill="var(--fg)" /> : null}
        </svg>
        <input type="range" min={0} max={hours} step={1} value={offset}
          onChange={(e) => setCursor(Number(e.target.value))}
          aria-label="Inspect hourly observations" aria-valuetext={fmtDate(ts) + " · " + detail}
          className="absolute inset-0 h-full w-full cursor-crosshair opacity-0" />
      </div>
      <div className="flex justify-between gap-2 text-xs text-muted">
        <span>{fmtDate(start)}</span><span>{fmtDate(end)}</span>
      </div>
    </div>
  );
}
