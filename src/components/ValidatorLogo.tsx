"use client";

import { useState } from "react";
import { safeWebLink } from "@/lib/format";

export function ValidatorLogo({ logo, id }: { logo?: string | null; id: number }) {
  const [loaded, setLoaded] = useState(false);
  const url = safeWebLink(logo);
  return (
    <span aria-hidden className="relative h-6 w-6 rounded-full bg-panel-2 shrink-0 inline-flex items-center justify-center text-[10px] text-muted">
      {loaded ? null : id}
      {url?.startsWith("https://") ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" className={"absolute inset-0 h-6 w-6 rounded-full object-cover " + (loaded ? "" : "opacity-0")}
          loading="lazy" referrerPolicy="no-referrer" onLoad={() => setLoaded(true)}
          ref={(img) => { if (img?.complete && img.naturalWidth) setLoaded(true); }} />
      ) : null}
    </span>
  );
}
