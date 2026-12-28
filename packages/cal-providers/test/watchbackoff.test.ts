/**
 * Google that answers a timeout status (408, 425) with Retry-After of ten minutes: the worker must
 * keep that wait on the unknown refusal when the fixes are on, and drop it when they are off. No
 * request leaves the process: an in-memory port answers one planted status.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { makeNotices, makeReader } from "../src/google/index.js";
import type { Connection, Credential } from "../src/port.js";
import type { HttpPort } from "../src/request/index.js";

const NOW = Date.UTC(2026, 10, 14, 12, 0, 0);
const firstPage = { limit: 250, cursor: null, window: null };
const never = new AbortController().signal;
const ask = { id: "n", word: () => "w", address: "https://example.test", untilMs: NOW + 7_200_000 };

/** A request port that answers one status with an empty body and Retry-After of 600 seconds. */
function serving(status: number): HttpPort {
  return {
    async request(url) {
      return {
        arrived: true,
        status,
        header: (name: string) => (name === "retry-after" ? "600" : null),
        body: new Uint8Array(),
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

/** Both paths over one status: the reader's change page and the notice's open. */
async function pair(status: number, fixes: boolean): Promise<unknown[]> {
  const deps = { http: serving(status), clock: { now: () => NOW }, zones: intlZones(), fixes };
  const read = await makeReader(deps).readChanges(signedIn, { id: "cal-1" }, null, firstPage, never);
  const opened = await makeNotices(deps).open(signedIn, { id: "cal-1" }, ask, never);
  return [read, opened];
}

describe("Google: a server's timeout keeps its named wait on the unknown refusal", () => {
  it("waits the ten minutes on both paths with the fixes on", async () => {
    for (const status of [408, 425]) {
      expect(await pair(status, true)).toEqual([
        { ok: false, reason: "unknown", retryAfterMs: 600_000 },
        { ok: false, reason: "unknown", retryAfterMs: 600_000 },
      ]);
    }
  });

  it("keeps the earlier decisions with the fixes off", async () => {
    expect(await pair(408, false)).toEqual([
      { ok: false, reason: "unknown", retryAfterMs: null },
      { ok: false, reason: "unknown", retryAfterMs: null },
    ]);
    expect(await pair(429, false)).toEqual([
      { ok: false, reason: "throttled", retryAfterMs: 600_000 },
      { ok: false, reason: "throttled", retryAfterMs: 600_000 },
    ]);
  });
});
