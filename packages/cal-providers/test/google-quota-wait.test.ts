/**
 * A quota refusal keeps its wait when Google pads the reason with blanks, and a refusal for another
 * reason stays forbidden without a wait. No request leaves the process: the reader is handed an
 * in-memory request port that answers one planted 403.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { makeReader } from "../src/google/index.js";
import type { Connection, Credential } from "../src/port.js";
import type { HttpPort } from "../src/request/index.js";

const EVENTS =
  "https://www.googleapis.com/calendar/v3/calendars/cal-1/events?singleEvents=false&showDeleted=true&maxResults=250";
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
const firstPage = { limit: 250, cursor: null, window: null };
const never = new AbortController().signal;
const readerOver = (reason: string) =>
  makeReader({ http: portReturning(reason), clock: { now: () => NOW }, zones: intlZones() });

describe("Google: the quota wait survives a padded reason", () => {
  it("waits the given seconds when the quota reason carries blanks", async () => {
    const answer = await readerOver(" rateLimitExceeded\t").readChanges(
      signedIn,
      { id: "cal-1" },
      null,
      firstPage,
      never,
    );
    expect(answer).toEqual({ ok: false, reason: "throttled", retryAfterMs: 17000 });
  });

  it("refuses another reason without a wait", async () => {
    const answer = await readerOver("other").readChanges(signedIn, { id: "cal-1" }, null, firstPage, never);
    expect(answer).toEqual({ ok: false, reason: "forbidden", retryAfterMs: null });
  });
});
