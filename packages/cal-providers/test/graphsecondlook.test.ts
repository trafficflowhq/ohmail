/**
 * An event read that answers with HTTP 200 but a body the calendar cannot make an event from — an
 * empty one, a single instance with no start — is an incomplete answer, not "no event of a kind the
 * card shows": the letter may find its invitation card on a later try. Only a real day of a series
 * or a removed item stays a successful null.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { makeExchangeInvitations, MS_GRAPH_BASE } from "../src/microsoft/index.js";
import type { Connection } from "../src/port.js";
import type { HttpPort } from "../src/request/index.js";

const BASE = MS_GRAPH_BASE;
const TRANSLATE = `${BASE}/me/translateExchangeIds`;
const SOURCE_ID = "A".repeat(24);
const TARGET_ID = "B".repeat(24);
const EVENTS = `${BASE}/me/events/${TARGET_ID}`;
const NOW = Date.UTC(2026, 10, 24, 9, 0, 0);

function serving(events: unknown) {
  const sent: { url: string; method: string }[] = [];
  const http: HttpPort = {
    async request(url, o) {
      sent.push({ url, method: o.method });
      const json =
        url === TRANSLATE
          ? { value: [{ sourceId: SOURCE_ID, targetId: TARGET_ID }] }
          : url === EVENTS
            ? events
            : null;
      if (json === null) throw new Error(`the test serves nothing at ${url}`);
      return {
        arrived: true,
        status: 200,
        header: () => null,
        body: new TextEncoder().encode(JSON.stringify(json)),
        location: null,
        url,
        hops: 0,
      };
    },
  };
  return {
    http,
    sent,
    lookup: makeExchangeInvitations({
      http,
      clock: { now: () => NOW },
      zones: intlZones(),
      graphBase: BASE,
    }),
  };
}

const signedIn: Connection = {
  provider: "microsoft",
  credential: { kind: "bearer", accessToken: async () => ({ ok: true, token: "t1" }) },
  start: null,
};
const never = new AbortController().signal;

const askedOnceEach = (sent: { url: string; method: string }[]) =>
  expect(sent).toEqual([
    { url: TRANSLATE, method: "POST" },
    { url: EVENTS, method: "GET" },
  ]);

describe("an event Graph returns half-read is refused for a later try", () => {
  it.each([
    ["an empty body", {}],
    ["a single instance with no start", { id: TARGET_ID, type: "singleInstance" }],
  ])("%s refuses as unreadable after one look", async (_what, events) => {
    const { lookup, sent } = serving(events);
    expect(await lookup.eventOfItem(signedIn, SOURCE_ID, never)).toEqual({
      ok: false,
      reason: "unreadable",
      retryAfterMs: null,
    });
    askedOnceEach(sent);
  });

  it("a genuine day of a series stays a successful null", async () => {
    const { lookup, sent } = serving({
      id: TARGET_ID,
      type: "occurrence",
      seriesMasterId: "m-1",
      originalStart: "2026-12-03T09:00:00Z",
    });
    expect(await lookup.eventOfItem(signedIn, SOURCE_ID, never)).toEqual({ ok: true, value: null });
    askedOnceEach(sent);
  });
});
