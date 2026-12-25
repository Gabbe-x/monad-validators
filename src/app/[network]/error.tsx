"use client";

import Link from "next/link";

export default function DataError({ reset }: { reset: () => void }) {
  return (
    <main className="mx-auto w-full max-w-xl px-4 py-16">
      <div className="card p-6">
        <h1 className="text-xl font-semibold">Could not load validator data</h1>
        <p className="mt-2 text-sm text-muted">
          A public data source may be unavailable. Try again or check the RPC monitor for provider status.
        </p>
        <div className="mt-5 flex flex-wrap items-center gap-4 text-sm">
          <button onClick={reset} className="cursor-pointer rounded-md bg-accent px-3 py-2 text-white">Try again</button>
          <a className="text-accent-2 hover:underline" href="https://gabbe-x.github.io/monad-rpc-monitor/">RPC monitor</a>
          <Link className="text-accent-2 hover:underline" href="/">Home</Link>
        </div>
      </div>
    </main>
  );
}
