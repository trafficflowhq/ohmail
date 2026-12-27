/**
 * Renewal against Graph's changing case of a subscription id. Graph names subscriptions with
 * uppercase GUIDs sometimes and echoes the id back in another case; renewal must ask for the
 * lowercase subscription path and compare the echoed id without regard to case. Tested against
 * an in-memory port: no request leaves the process.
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
const UPPED = ID.toUpperCase();
const never = new AbortController().signal;

const signedIn: Connection = {
  provider: "microsoft",
  start: null,
  credential: { kind: "bearer", accessToken: async () => ({ ok: true, token: "short-lived" }) },
};

/** The port that answers every request with the given echoed id, keeping what was sent. */
function world(echo: string) {
  const sent: Array<{ method: string; url: string }> = [];
  const http: HttpPort = {
    request: async (url, req) => {
      sent.push({ method: req.method, url });
      const body = new TextEncoder().encode(
        JSON.stringify({ id: echo, expirationDateTime: "2026-11-19T09:00:00Z" }),
      );
      const answer: HttpResponse = {
        arrived: true,
        status: 200,
        header: () => null,
        body,
        location: null,
        url,
        hops: 0,
      };
      return answer;
    },
  };
  const notices = makeNotices({ http, clock: { now: () => NOW }, zones: intlZones(), graphBase: BASE });
  return { notices, sent };
}

describe("Graph renews a subscription id in either case", () => {
  it("renews an uppercase request against a lowercase echo", async () => {
    const { notices, sent } = world(ID);
    const renewed = await notices.renew!(signedIn, UPPED, NOW + 7 * DAY, never);
    expect(renewed).toEqual({ ok: true, value: 1795078800000 });
    expect(sent).toEqual([{ method: "PATCH", url: `${BASE}/subscriptions/${ID}` }]);
  });

  it("renews a lowercase request against an uppercase echo", async () => {
    const { notices, sent } = world(UPPED);
    const renewed = await notices.renew!(signedIn, ID, NOW + 7 * DAY, never);
    expect(renewed).toEqual({ ok: true, value: 1795078800000 });
    expect(sent).toEqual([{ method: "PATCH", url: `${BASE}/subscriptions/${ID}` }]);
  });

  it("reads an echo of another subscription as unreadable", async () => {
    const other = ID.slice(0, -1) + "3";
    const { notices } = world(other);
    const renewed = await notices.renew!(signedIn, UPPED, NOW + 7 * DAY, never);
    expect(renewed.ok).toBe(false);
    expect(renewed.ok === false && renewed.reason).toBe("unreadable");
  });
});
