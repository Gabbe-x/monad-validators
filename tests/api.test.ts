import test from "node:test";
import assert from "node:assert/strict";
import { readApi } from "../src/lib/api";

test("successful reads expose the documented cache lifetime and allow browser clients", async () => {
  const response = await readApi(async () => ({ head: 101 }), 20);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control")!, /s-maxage=20/);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.deepEqual(await response.json(), { head: 101 });
});

test("unknown validators and temporary RPC failures have different uncached JSON responses", async (t) => {
  const missing = await readApi(async () => null, 60, "unknown validator");
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "unknown validator" });
  assert.equal(missing.headers.get("cache-control"), "no-store");

  const log = t.mock.method(console, "error", () => {});
  const result = await readApi(async () => { throw new Error("upstream request details"); }, 20);
  assert.equal(result.status, 503);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.equal(result.headers.get("access-control-allow-origin"), "*");
  assert.equal(result.headers.get("retry-after"), "15");
  assert.doesNotMatch(JSON.stringify(await result.json()), /upstream request details/);
  assert.doesNotMatch(JSON.stringify(log.mock.calls[0].arguments), /upstream request details/);
});
