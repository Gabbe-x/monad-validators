import { NextResponse } from "next/server";
import { isNetworkId, type NetworkId } from "./chains";

export function json(data: unknown, maxAge: number, status = 200) {
  return NextResponse.json(data, {
    status,
    headers: {
      "access-control-allow-origin": "*",
      "cache-control": maxAge > 0 ? `public, max-age=0, s-maxage=${maxAge}, must-revalidate` : "no-store",
    },
  });
}

/** Keep transient RPC failures out of caches and preserve JSON + CORS for clients. */
export async function readApi(load: () => Promise<unknown>, maxAge: number, missing?: string) {
  try {
    const data = await load();
    if (missing && data === null) return json({ error: missing }, 0, 404);
    return json(data, maxAge);
  } catch (error) {
    console.error("Could not read Monad data", error instanceof Error ? error.name : "unknown error");
    const response = json({ error: "Monad data is temporarily unavailable. Please retry." }, 0, 503);
    response.headers.set("Retry-After", "15");
    return response;
  }
}

export function badNetwork(network: string) {
  return json({ error: `unknown network '${network}', expected mainnet or testnet` }, 0, 404);
}

export function parseNetwork(network: string): NetworkId | null {
  return isNetworkId(network) ? network : null;
}
