/**
 * When Graph returns a translation row whose sourceId is another id, eventOfItem must find the
 * matching row further down, not stop at position zero.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { makeExchangeInvitations, MS_GRAPH_BASE } from "../src/microsoft/index.js";
import type { Connection } from "../src/port.js";
import type { HttpPort } from "../src/request/index.js";

const BASE = MS_GRAPH_BASE;
const TRANSLATE = `${BASE}/me/translateExchangeIds`;
const EWS_ID = "AAMkADJh/TaHJ8AAV95f1jAAA+==";
const REST_ID = "AAMkADJh-TaHJ8AAV95f1jAAA_==";
const EVENT = `${BASE}/me/events/${encodeURIComponent(REST_ID)}`;
const NOW = Date.UTC(2026, 10, 24, 9, 0, 0);

type Reply = { status?: number; json?: unknown };

function serving(routes: Record<string, Reply>) {
  const sent: { url: string; method: string }[] = [];
  const http: HttpPort = {
    async request(url, o) {
      sent.push({ url, method: o.method });
      const reply = routes[url];
      if (reply === undefined) throw new Error(`the test serves nothing at ${url}`);
      const body = new TextEncoder().encode(JSON.stringify(reply.json ?? {}));
      return {
        arrived: true,
        status: reply.status ?? 200,
        header: () => null,
        body,
        location: null,
        url,
        hops: 0,
      };
    },
  };
  return { http, sent };
}

const lookupOver = (routes: Record<string, Reply>) => {
  const { http, sent } = serving(routes);
  return {
    lookup: makeExchangeInvitations({ http, clock: { now: () => NOW }, zones: intlZones(), graphBase: BASE }),
    sent,
  };
};

const signedIn: Connection = {
  provider: "microsoft",
  credential: { kind: "bearer", accessToken: async () => ({ ok: true, token: "t1" }) },
  start: null,
};
const never = new AbortController().signal;

const OTHER = "C".repeat(16);
const OTHER_TARGET = "D".repeat(16);
const MATCH = { sourceId: EWS_ID, targetId: REST_ID };
const OTHER_ROW = { sourceId: OTHER, targetId: OTHER_TARGET };

describe("translation rows that name another id first", () => {
  it("finds the matching row when an unrelated row comes first", async () => {
    const { lookup, sent } = lookupOver({
      [TRANSLATE]: { json: { value: [OTHER_ROW, MATCH] } },
      [EVENT]: { status: 503 },
    });
    const answer = await lookup.eventOfItem(signedIn, EWS_ID, never);
    expect(answer).toMatchObject({ ok: false, reason: "throttled" });
    expect(sent.map((s) => [s.method, s.url])).toEqual([
      ["POST", TRANSLATE],
      ["GET", EVENT],
    ]);
  });

  it("reports not_found when only an unrelated row is present", async () => {
    const { lookup, sent } = lookupOver({
      [TRANSLATE]: { json: { value: [OTHER_ROW] } },
    });
    expect(await lookup.eventOfItem(signedIn, EWS_ID, never)).toMatchObject({
      ok: false,
      reason: "not_found",
    });
    expect(sent).toHaveLength(1);
  });

  it("keeps the first matching row authoritative when it precedes the unrelated one", async () => {
    const { lookup, sent } = lookupOver({
      [TRANSLATE]: { json: { value: [MATCH, OTHER_ROW] } },
      [EVENT]: { status: 503 },
    });
    const answer = await lookup.eventOfItem(signedIn, EWS_ID, never);
    expect(answer).toMatchObject({ ok: false, reason: "throttled" });
    expect(sent.map((s) => [s.method, s.url])).toEqual([
      ["POST", TRANSLATE],
      ["GET", EVENT],
    ]);
  });
});
