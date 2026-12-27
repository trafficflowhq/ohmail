/** A changed day with a blank original start is looked up and kept whole, as one without the field is. */
import { instant, intlZones } from "@ohmail/cal-core";
import { expect, it } from "vitest";
import { makeReader, MS_GRAPH_BASE } from "../src/microsoft/index.js";
import type { ChangeItem, Connection } from "../src/port.js";
import type { HttpAnswer, HttpPort } from "../src/request/index.js";
const signedIn = (token: string): Connection => ({
  provider: "microsoft",
  credential: { kind: "bearer", accessToken: async () => ({ ok: true, token }) },
  start: null,
});
const studio = { id: "cal-studio" };
const upserts = (items: readonly ChangeItem[]) =>
  items.filter((i): i is Extract<ChangeItem, { kind: "upsert" }> => i.kind === "upsert");
const answer = (url: string, body: unknown): HttpAnswer => ({
  arrived: true,
  status: 200,
  header: () => null,
  body: new TextEncoder().encode(JSON.stringify(body)),
  location: null,
  url,
  hops: 0,
});
const master = {
  id: "series",
  type: "seriesMaster",
  isOrganizer: false,
  start: { dateTime: `2025-02-04${"T"}11:00:00.0000000`, timeZone: "UTC" },
  end: { dateTime: `2025-02-04${"T"}12:30:00.0000000`, timeZone: "UTC" },
  recurrence: {
    pattern: {
      type: "weekly",
      interval: 8,
      daysOfWeek: ["tuesday"],
      firstDayOfWeek: "sunday",
      index: "first",
    },
    range: { type: "noEnd", startDate: "2025-02-04", recurrenceTimeZone: "Central Europe Standard Time" },
  },
};
const day = (id: string, date: string, type: string, response: string) => ({
  ...master,
  id,
  type,
  seriesMasterId: "series",
  recurrence: null,
  responseStatus: { response },
  start: { dateTime: `${date}${"T"}11:00:00.0000000`, timeZone: "UTC" },
  end: { dateTime: `${date}${"T"}12:30:00.0000000`, timeZone: "UTC" },
});
const window = { start: instant(Date.UTC(2026, 10, 28)), end: instant(Date.UTC(2027, 3, 1)) };
const read = async (originalStart: string) => {
  const asked: string[] = [];
  const bodies: Record<string, unknown> = {
    delta: {
      value: [{ ...day("day-dec", "2026-12-08", "exception", "accepted"), originalStart }],
      "@odata.deltaLink": `${MS_GRAPH_BASE}/me/calendars/cal-studio/calendarView/delta?complete=1`,
    },
    series: master,
    "day-dec": { id: "day-dec", originalStart: `2026-12-08${"T"}11:00:00Z`, isOrganizer: false },
  };
  const http: HttpPort = {
    async request(url) {
      const id = new URL(url).pathname.split("/").at(-1)!;
      asked.push(id);
      return answer(url, bodies[id]);
    },
  };
  const lunch = makeReader({
    http,
    clock: { now: () => Date.UTC(2026, 11, 7, 16) },
    zones: intlZones(),
    graphBase: MS_GRAPH_BASE,
  });
  const result = await lunch.readChanges(
    signedIn("fixture"),
    studio,
    null,
    { limit: 250, cursor: null, window },
    new AbortController().signal,
  );
  if (!result.ok) throw new Error(result.reason);
  return { result, asked };
};
it.each(["", "  "])("keeps the changed day whole when originalStart is %j", async (originalStart) => {
  const { result, asked } = await read(originalStart);
  expect(result.value.left).toEqual([]);
  const kept = upserts(result.value.items);
  expect(kept.map((item) => item.id).sort()).toEqual(["day-dec", "series"]);
  expect(kept.find((item) => item.id === "day-dec")).toMatchObject({ selfResponse: "ACCEPTED" });
  expect(asked.slice().sort()).toEqual(["day-dec", "delta", "series"]);
});
it("asks no day lookup when the page already carries the original start", async () => {
  const { result, asked } = await read(`2026-12-08${"T"}11:00:00Z`);
  expect(result.value.left).toEqual([]);
  const kept = upserts(result.value.items);
  expect(kept.map((item) => item.id).sort()).toEqual(["day-dec", "series"]);
  expect(asked.slice().sort()).toEqual(["delta", "series"]);
});
