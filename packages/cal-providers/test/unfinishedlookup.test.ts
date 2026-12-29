/**
 * A translation row whose error carries no usable code — an empty errorDetails, or one whose code
 * is null — is not an explicit "names nothing": the id may translate on a later try, so the answer
 * stays unreadable. Only a string code with content makes the row's error explicit.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { makeExchangeInvitations, MS_GRAPH_BASE } from "../src/microsoft/index.js";
import type { Connection } from "../src/port.js";
import type { HttpPort } from "../src/request/index.js";

const BASE = MS_GRAPH_BASE;
const TRANSLATE = `${BASE}/me/translateExchangeIds`;
const EWS_ID = "AAMkADJh/TaHJ8AAV95f1jAAA+==";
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

describe("a translation error without a code leaves the id retryable", () => {
  it.each([
    ["an empty errorDetails", {}],
    ["an errorDetails with a null code", { code: null }],
  ])("%s asks once and refuses as unreadable", async (_what, errorDetails) => {
    const { lookup, sent } = lookupOver({
      [TRANSLATE]: { json: { value: [{ sourceId: EWS_ID, errorDetails }] } },
    });
    expect(await lookup.eventOfItem(signedIn, EWS_ID, never)).toEqual({
      ok: false,
      reason: "unreadable",
      retryAfterMs: null,
    });
    expect(sent).toEqual([{ url: TRANSLATE, method: "POST" }]);
  });

  it("a matching row whose error carries a code still names nothing", async () => {
    const { lookup, sent } = lookupOver({
      [TRANSLATE]: {
        json: { value: [{ sourceId: EWS_ID, errorDetails: { code: "ErrorInvalidIdMalformed" } }] },
      },
    });
    expect(await lookup.eventOfItem(signedIn, EWS_ID, never)).toEqual({
      ok: false,
      reason: "not_found",
      retryAfterMs: null,
    });
    expect(sent).toEqual([{ url: TRANSLATE, method: "POST" }]);
  });
});
