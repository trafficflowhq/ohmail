/**
 * Google's quota refusal keeps its wait on all three surfaces: opening a notice channel and moving
 * an event, like the reader. A padded quota reason with Retry-After of seventeen seconds waits
 * 17000 milliseconds; a reason that is no quota stays forbidden on the notice and read-only on the
 * move, both without a wait. No request leaves the process: the in-memory request port answers 403.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { makeNotices, makeWriter } from "../src/google/index.js";
import type { Connection, Credential } from "../src/port.js";
import type { HttpPort } from "../src/request/index.js";

const NOW = Date.UTC(2026, 10, 14, 12, 0, 0);

/** A request port that answers one 403 with the given reason and a Retry-After of seventeen seconds. */
function portReturning(reason: string): HttpPort {
  const body = new TextEncoder().encode(JSON.stringify({ error: { errors: [{ reason }] } }));
  return {
    async request(url) {
      return {
        arrived: true,
        status: 403,
        header: (name: string) => (name === "retry-after" ? "17" : null),
        body,
        location: null,
        url,
        hops: 0,
      };
    },
  };
}

const bearer = (token: string): Credential => ({
  kind: "bearer",
  accessToken: async () => ({ ok: true, token }),
});
const signedIn: Connection = { provider: "google", credential: bearer("t1"), start: null };
const never = new AbortController().signal;
const ask = { id: "n", word: () => "w", address: "https://example.test", untilMs: NOW + 7_200_000 };

/** The notice's open and the writer's read-for-move over the same planted 403, as a pair. */
async function pair(reason: string): Promise<unknown[]> {
  const deps = { http: portReturning(reason), clock: { now: () => NOW }, zones: intlZones() };
  const opened = await makeNotices(deps).open(signedIn, { id: "cal-1" }, ask, never);
  const moved = await makeWriter(deps).readForMove!(signedIn, { id: "cal-1" }, "team1", never);
  return [opened, moved];
}

describe("Google: the quota wait survives a padded reason on notices and moves", () => {
  it("waits on both when the quota reason carries blanks", async () => {
    expect(await pair(" rateLimitExceeded\t")).toEqual([
      { ok: false, reason: "throttled", retryAfterMs: 17_000 },
      { ok: false, reason: "throttled", retryAfterMs: 17_000 },
    ]);
  });

  it("refuses a non-quota reason without a wait on both", async () => {
    expect(await pair("other")).toEqual([
      { ok: false, reason: "forbidden", retryAfterMs: null },
      { ok: false, reason: "read_only", retryAfterMs: null },
    ]);
  });
});
