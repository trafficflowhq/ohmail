/**
 * A link slot that is filled but blank is no link: an empty delta link must not make a page with a
 * real next link the end, and two spaces of next must not hide a real delta link.
 */
import { instant, intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { makeReader, MS_GRAPH_BASE } from "../src/microsoft/index.js";
import type { Connection } from "../src/port.js";
import type { HttpPort } from "../src/request/index.js";

const BASE = MS_GRAPH_BASE;
const VIEW = `${BASE}/me/calendars/cal-1/calendarView/delta`;
const FIRST = `${VIEW}?startDateTime=2026-11-16T00:00:00Z&endDateTime=2027-01-01T00:00:00Z`;
const NEXT = `${VIEW}?page=2`;
const DELTA = `${VIEW}?$deltatoken=one`;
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
const single = {
  id: "e-1",
  type: "singleInstance",
  iCalUId: "uid-e-1",
  subject: "Kiln cooling",
  start: { dateTime: "2026-11-30T07:00:00.0000000", timeZone: "UTC" },
  end: { dateTime: "2026-11-30T08:00:00.0000000", timeZone: "UTC" },
};

/** One page carrying one single event, with whatever link slots the case gives. */
async function pageWith(links: Record<string, unknown>) {
  return readerOver({ [FIRST]: { json: { value: [single], ...links } } }).readChanges(
    signedIn(),
    cal,
    null,
    firstPage,
    never,
  );
}

describe("a link slot that holds only blank", () => {
  it("takes a real next page over an empty delta link and says there is more", async () => {
    const answer = await pageWith({ "@odata.nextLink": NEXT, "@odata.deltaLink": "" });
    if (!answer.ok) throw new Error(`refused: ${answer.reason}`);
    expect(answer.value.items).toHaveLength(1);
    expect(answer.value.items[0]).toMatchObject({ kind: "upsert", id: "e-1" });
    expect(answer.value.cursor.kind).toBe("more");
  });

  it("lets the delta link through a next page of two spaces and ends at it", async () => {
    const answer = await pageWith({ "@odata.nextLink": "  ", "@odata.deltaLink": DELTA });
    if (!answer.ok) throw new Error(`refused: ${answer.reason}`);
    expect(answer.value.items).toHaveLength(1);
    expect(answer.value.items[0]).toMatchObject({ kind: "upsert", id: "e-1" });
    expect(answer.value.cursor).toEqual({
      kind: "end",
      token: { provider: "microsoft", value: expect.stringContaining(DELTA) },
    });
  });

  it("still refuses a real next page and a real delta link together", async () => {
    expect(await pageWith({ "@odata.nextLink": NEXT, "@odata.deltaLink": DELTA })).toEqual(
      refusal("unreadable"),
    );
  });
});
