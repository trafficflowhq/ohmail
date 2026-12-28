/**
 * An invitation card whose answer Outlook already holds: Graph writes `responseStatus.response` in
 * mixed case (`Accepted`, `TentativelyAccepted`, `Declined`), so the answer must be read whatever
 * the letter's case. No request leaves the process: the lookup is handed a request port that answers
 * from a table and throws on any other address. Every value is invented.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { makeExchangeInvitations, MS_GRAPH_BASE } from "../src/microsoft/index.js";
import type { Connection } from "../src/port.js";
import type { HttpPort } from "../src/request/index.js";

const BASE = MS_GRAPH_BASE;
const TRANSLATE = `${BASE}/me/translateExchangeIds`;
const REST_ID = "AAMkADJh-TaHJ8AAV95f1jAAA_==";
const EVENT = `${BASE}/me/events/${encodeURIComponent(REST_ID)}`;
const NOW = Date.UTC(2026, 10, 24, 9, 0, 0);

type Reply = { status?: number; json?: unknown };

function serving(routes: Record<string, Reply>) {
  const http: HttpPort = {
    async request(url, o) {
      const reply = routes[url];
      if (reply === undefined) throw new Error(`the test serves nothing at ${url}`);
      return {
        arrived: true,
        status: reply.status ?? 200,
        header: () => null,
        body: new TextEncoder().encode(JSON.stringify(reply.json ?? {})),
        location: null,
        url,
        hops: 0,
      };
    },
  };
  return http;
}

const lookupOver = (routes: Record<string, Reply>) =>
  makeExchangeInvitations({
    http: serving(routes),
    clock: { now: () => NOW },
    zones: intlZones(),
    graphBase: BASE,
  });

const signedIn: Connection = {
  provider: "microsoft",
  credential: { kind: "bearer", accessToken: async () => ({ ok: true, token: "t1" }) },
  start: null,
};
const never = new AbortController().signal;
const utc = (dateTime: string) => ({ dateTime: `${dateTime}.0000000`, timeZone: "UTC" });

const invitation = (over: Record<string, unknown> = {}) => ({
  id: REST_ID,
  type: "singleInstance",
  iCalUId: "abc@example.test",
  subject: "Review",
  start: utc("2026-12-03T09:00:00"),
  end: utc("2026-12-03T10:00:00"),
  ...over,
});

const translated = { json: { value: [{ sourceId: REST_ID, targetId: REST_ID }] } };

describe("an answer Outlook already recorded", () => {
  it.each([
    ["Accepted", "accepted"],
    ["TentativelyAccepted", "tentative"],
    ["Declined", "declined"],
  ])("reads the mixed-case answer %s as %s", async (response, expected) => {
    const lookup = lookupOver({
      [TRANSLATE]: translated,
      [EVENT]: { json: invitation({ responseStatus: { response } }) },
    });
    const answer = await lookup.eventOfItem(signedIn, REST_ID, never);
    expect(answer.ok).toBe(true);
    if (!answer.ok || answer.value === null) throw new Error("no event");
    expect(answer.value.id).toBe(REST_ID);
    expect(answer.value.answer).toBe(expected);
  });

  it("keeps the event and finds no answer when Graph records none", async () => {
    const lookup = lookupOver({
      [TRANSLATE]: translated,
      [EVENT]: { json: invitation({ responseStatus: { response: "notResponded" } }) },
    });
    const answer = await lookup.eventOfItem(signedIn, REST_ID, never);
    expect(answer.ok && answer.value?.answer).toBe(null);
    if (!answer.ok || answer.value === null) throw new Error("no event");
    expect(answer.value.id).toBe(REST_ID);
    expect(answer.value.event.summary).toBe("Review");
    expect(answer.value.event.uid).toBe("abc@example.test");
  });
});
