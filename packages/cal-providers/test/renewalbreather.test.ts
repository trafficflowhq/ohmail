/**
 * A renewal that times out (408) names a long pause, and under fixes that pause must survive the
 * refusal so the worker waits it out instead of retrying an hour early. Tested against an
 * in-memory port: no request leaves the process and no timer runs.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { makeNotices } from "../src/microsoft/notices.js";
import type { Connection } from "../src/port.js";
import type { HttpResponse, HttpPort } from "../src/request/index.js";

const NOW = Date.UTC(2026, 10, 17, 9);
const DAY = 24 * 3_600_000;
const BASE = "https://graph.example/v1.0";
const ID = "aaaaaaaa-1234-4321-9876-123456789012";
const never = new AbortController().signal;

const signedIn: Connection = {
  provider: "microsoft",
  start: null,
  credential: { kind: "bearer", accessToken: async () => ({ ok: true, token: "short-lived" }) },
};

/** The port that refuses every renewal with the given status and a two-hour Retry-After. */
function world(status: number, fixes: boolean) {
  const http: HttpPort = {
    request: async (url): Promise<HttpResponse> => ({
      arrived: true,
      status,
      header: (name) => (name === "retry-after" ? "7200" : null),
      body: new Uint8Array(),
      location: null,
      url,
      hops: 0,
    }),
  };
  return makeNotices({ http, clock: { now: () => NOW }, zones: intlZones(), graphBase: BASE, fixes });
}

describe("A renewal refusal keeps a long server pause", () => {
  it("under fixes, a 408 keeps the named wait", async () => {
    const renewed = await world(408, true).renew!(signedIn, ID, NOW + 7 * DAY, never);
    expect(renewed).toEqual({ ok: false, reason: "unknown", retryAfterMs: 7200000 });
  });

  it.each([
    [502, { ok: false, reason: "unavailable", retryAfterMs: 7200000 }],
    [408, { ok: false, reason: "unknown", retryAfterMs: null }],
  ])("without fixes, status %i answers as before", async (status, expected) => {
    const renewed = await world(status, false).renew!(signedIn, ID, NOW + 7 * DAY, never);
    expect(renewed).toEqual(expected);
  });
});
