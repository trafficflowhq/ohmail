/**
 * A quota refusal kept when Google reports the spent quota by status alone: a 403 whose error names
 * RESOURCE_EXHAUSTED, with no errors list. The same word in a message names no quota. No request
 * leaves the process: the reader is handed an in-memory request port that answers one planted 403.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { makeReader } from "../src/google/index.js";
import type { Connection, Credential } from "../src/port.js";
import type { HttpPort } from "../src/request/index.js";

const NOW = Date.UTC(2026, 10, 14, 12, 0, 0);

/** A request port that answers one 403 with the given error and a Retry-After of seventeen seconds. */
function portReturning(error: unknown): HttpPort {
  const body = new TextEncoder().encode(JSON.stringify({ error }));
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
const firstPage = { limit: 250, cursor: null, window: null };
const never = new AbortController().signal;
const readerOver = (error: unknown) =>
  makeReader({ http: portReturning(error), clock: { now: () => NOW }, zones: intlZones() });

describe("Google: the quota wait survives a status-only report", () => {
  it("waits the given seconds when the error names the spent quota by status", async () => {
    const answer = await readerOver({ status: "RESOURCE_EXHAUSTED" }).readChanges(
      signedIn,
      { id: "cal-1" },
      null,
      firstPage,
      never,
    );
    expect(answer).toEqual({ ok: false, reason: "throttled", retryAfterMs: 17000 });
  });

  it("refuses the same word in a message without a wait", async () => {
    const answer = await readerOver({
      status: "PERMISSION_DENIED",
      message: "RESOURCE_EXHAUSTED",
    }).readChanges(signedIn, { id: "cal-1" }, null, firstPage, never);
    expect(answer).toEqual({ ok: false, reason: "forbidden", retryAfterMs: null });
  });
});
