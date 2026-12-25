/**
 * Resuming a calendar page after a broken graph answer: the first slice of a shuffled split of six
 * single meetings ends with a next link, the read of that link first meets a reply with no link at
 * all and is refused unreadable with the first page kept, and the same read again, now with the
 * delta link, ends the window with every meeting shown once. No request leaves the process: the
 * reader is handed a request port that answers from a queue of replies.
 */
import { instant, intlZones } from "@ohmail/cal-core";
import { describe, it } from "vitest";
import { makeReader, MS_GRAPH_BASE } from "../src/microsoft/index.js";
import type { ChangeItem, Connection } from "../src/port.js";
import type { HttpPort } from "../src/request/index.js";

const BASE = MS_GRAPH_BASE;
const VIEW = `${BASE}/me/calendars/cal-1/calendarView/delta`;
const FIRST = `${VIEW}?startDateTime=2026-11-16T00:00:00Z&endDateTime=2027-01-01T00:00:00Z`;
const NEXT = `${VIEW}?$skiptoken=s1`;
const DELTA = `${VIEW}?$deltatoken=d1`;
const NOW = Date.UTC(2026, 10, 14, 12, 0, 0);
const WINDOW = { start: instant(Date.UTC(2026, 10, 16)), end: instant(Date.UTC(2027, 0, 1)) };

type Reply = { status?: number; json?: unknown; headers?: Record<string, string> };
type Routes = Record<string, Reply | Reply[]>;

/** A request port that answers from a queue and records what it was asked. An unknown address is a failed test, never a request. */
function serving(routes: Routes) {
  const sent: { url: string; method: string }[] = [];
  const http: HttpPort = {
    async request(url, o) {
      sent.push({ url, method: o.method });
      const route = routes[url];
      if (route === undefined) throw new Error(`the test serves nothing at ${url}`);
      const reply = Array.isArray(route) ? route.shift() : route;
      if (reply === undefined) throw new Error(`the test has no further answer for ${url}`);
      const body = new TextEncoder().encode(JSON.stringify(reply.json ?? {}));
      return {
        arrived: true,
        status: reply.status ?? 200,
        header: (name) => reply.headers?.[name.toLowerCase()] ?? null,
        body,
        location: reply.headers?.location ?? null,
        url,
        hops: 0,
      };
    },
  };
  return { http, sent };
}

const zones = intlZones();
const readerOver = (routes: Routes) => {
  const { http, sent } = serving(routes);
  return { reader: makeReader({ http, clock: { now: () => NOW }, zones, graphBase: BASE }), sent };
};
const signedIn = (token = "t1"): Connection => ({
  provider: "microsoft",
  credential: { kind: "bearer", accessToken: async () => ({ ok: true, token }) },
  start: null,
});
const never = new AbortController().signal;
const cal = { id: "cal-1" };
const page = { limit: 40, cursor: null, window: WINDOW };
const upserts = (items: readonly ChangeItem[]) =>
  items.filter((i): i is Extract<ChangeItem, { kind: "upsert" }> => i.kind === "upsert");

/** Microsoft's own form of a time when no zone is asked for: seven digits of a second's fraction, in UTC. */
const utc = (dateTime: string) => ({ dateTime: `${dateTime}.0000000`, timeZone: "UTC" });
const W_EUROPE = {
  originalStartTimeZone: "W. Europe Standard Time",
  originalEndTimeZone: "W. Europe Standard Time",
};
const single = (over: Record<string, unknown> = {}) => ({
  id: "e-1",
  type: "singleInstance",
  iCalUId: "uid-e-1",
  subject: "Kiln cooling",
  start: utc("2026-11-30T07:00:00"),
  end: utc("2026-11-30T08:00:00"),
  ...W_EUROPE,
  ...over,
});

describe("Microsoft: resuming a calendar page after a broken graph answer", () => {
  it("keeps the first page past a linkless continuation, then ends the window on the repeat with the delta link", async () => {
    for (let seed = 1; seed <= 12; seed++) {
      let x = seed;
      let step = 0;
      const draw = (choices: number) => {
        step += 1;
        x = (Math.imul(1664525, x) + 1013904223) >>> 0;
        return Math.floor((x / 4294967296) * choices);
      };
      const fail = (what: string) => new Error(`seed ${seed}, step ${step}: ${what}`);
      const shuffled = [1, 2, 3, 4, 5, 6].map((n) => single({ id: `e-${n}`, iCalUId: `uid-e-${n}` }));
      for (let from = shuffled.length - 1; from > 0; from--) {
        const to = draw(from + 1);
        [shuffled[from], shuffled[to]] = [shuffled[to], shuffled[from]];
      }
      const cut = 1 + draw(5);
      const { reader, sent } = readerOver({
        [FIRST]: { json: { value: shuffled.slice(0, cut), "@odata.nextLink": NEXT } },
        [NEXT]: [
          { json: { value: shuffled.slice(cut) } },
          { json: { value: shuffled.slice(cut), "@odata.deltaLink": DELTA } },
        ],
        [DELTA]: { json: { value: [], "@odata.deltaLink": `${VIEW}?$deltatoken=d2` } },
      });
      const first = await reader.readChanges(signedIn(), cal, null, page, never);
      if (!first.ok) throw fail(`the first slice was refused: ${first.reason}`);
      if (first.value.cursor.kind !== "more") throw fail("the first slice must end with a next link");
      const cursor = first.value.cursor.value;
      if (cursor === "") throw fail("the cursor must hold the next link");
      if (first.value.items.length !== cut) throw fail("the first page must hold the first slice");
      if (first.value.left.length > 0) throw fail("nothing of the first slice may be left out");

      // The repeat of that read first meets a reply with no link at all: refused, the first page stands.
      const broken = await reader.readChanges(signedIn(), cal, null, { ...page, cursor }, never);
      if (broken.ok) throw fail("the linkless continuation must be refused");
      if (broken.reason !== "unreadable") throw fail(`the refusal must be unreadable, not ${broken.reason}`);
      if (first.value.cursor.kind !== "more" || first.value.cursor.value !== cursor)
        throw fail("the first page and its cursor must stay");
      if (first.value.items.length !== cut) throw fail("the first page must still hold its slice");

      // The same read again, now with the delta link, ends the window.
      const again = await reader.readChanges(signedIn(), cal, null, { ...page, cursor }, never);
      if (!again.ok) throw fail(`the repeat was refused: ${again.reason}`);
      if (again.value.cursor.kind !== "end" || again.value.cursor.token === null)
        throw fail("the repeat must end with a token");
      if (again.value.left.length > 0) throw fail("nothing of the rest may be left out");
      const seen = [...upserts(first.value.items), ...upserts(again.value.items)].map((i) => i.id);
      const wanted = shuffled.map((r) => r.id).sort();
      if (seen.length !== 6 || new Set(seen).size !== 6 || seen.some((id) => !wanted.includes(id)))
        throw fail("the six meetings must each appear exactly once");

      const delta = await reader.readChanges(signedIn(), cal, again.value.cursor.token, page, never);
      if (!delta.ok) throw fail(`the delta reading was refused: ${delta.reason}`);
      if (delta.value.mode !== "delta" || delta.value.items.length > 0)
        throw fail("the empty delta must be a delta with no items");
      if (sent.map((s) => s.url).join(" ") !== [FIRST, NEXT, NEXT, DELTA].join(" "))
        throw fail(`the requests must run in order, got ${sent.map((s) => s.url).join(" ")}`);
    }
  });
});
