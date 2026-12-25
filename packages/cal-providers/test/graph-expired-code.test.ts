/**
 * A sync-state code with spaces around it, in an answer that continues an earlier one: Graph may pad
 * the code, and the reader must still read it as the signal to start over. No request leaves the
 * process: the reader is handed a request port that answers from a small table.
 */
import { instant, intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { makeReader, MS_GRAPH_BASE } from "../src/microsoft/index.js";
import type { Connection } from "../src/port.js";
import type { HttpPort } from "../src/request/index.js";

const BASE = MS_GRAPH_BASE;
const VIEW = `${BASE}/me/calendars/cal-1/calendarView/delta`;
const FIRST = `${VIEW}?startDateTime=2026-11-16T00:00:00Z&endDateTime=2027-01-01T00:00:00Z`;
const DELTA = `${VIEW}?$deltatoken=d1`;
const NOW = Date.UTC(2026, 10, 14, 12, 0, 0);
const WINDOW = { start: instant(Date.UTC(2026, 10, 16)), end: instant(Date.UTC(2027, 0, 1)) };

type Reply = { status?: number; json: unknown };

/** A request port that answers from a table. An address it does not hold is a failed test, never a request. */
function serving(routes: Record<string, Reply>): HttpPort {
  return {
    async request(url) {
      const reply = routes[url];
      if (reply === undefined) throw new Error(`the test serves nothing at ${url}`);
      return {
        arrived: true,
        status: reply.status ?? 200,
        header: () => null,
        body: new TextEncoder().encode(JSON.stringify(reply.json)),
        location: null,
        url,
        hops: 0,
      };
    },
  };
}

const zones = intlZones();
const readerOver = (routes: Record<string, Reply>) =>
  makeReader({ http: serving(routes), clock: { now: () => NOW }, zones, graphBase: BASE });
const signedIn = (): Connection => ({
  provider: "microsoft",
  credential: { kind: "bearer", accessToken: async () => ({ ok: true, token: "t1" }) },
  start: null,
});
const cal = { id: "cal-1" };
const firstPage = { limit: 250, cursor: null, window: WINDOW };
const refusal = (reason: string) => ({ ok: false as const, reason, retryAfterMs: null });
const never = new AbortController().signal;
// The code with spaces around it, as an odd server may pad it.
const padded = { error: { code: "BadRequest", innerError: { code: " SyncStateNotFound " } } };

describe("a sync-state code with spaces around it", () => {
  it("is the signal to start over when the request carried an earlier state", async () => {
    const begun = await readerOver({
      [FIRST]: { json: { value: [], "@odata.deltaLink": DELTA } },
    }).readChanges(signedIn(), cal, null, firstPage, never);
    if (!begun.ok || begun.value.cursor.kind !== "end" || begun.value.cursor.token === null)
      throw new Error("no token");
    const reader = readerOver({ [DELTA]: { status: 400, json: padded } });
    expect(await reader.readChanges(signedIn(), cal, begun.value.cursor.token, firstPage, never)).toEqual(
      refusal("token_gone"),
    );
  });

  it("is only the status it comes with when no state was carried", async () => {
    const reader = readerOver({ [FIRST]: { status: 400, json: padded } });
    expect(await reader.readChanges(signedIn(), cal, null, firstPage, never)).toEqual(refusal("unknown"));
  });
});
