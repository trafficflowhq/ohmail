/**
 * `calendarFacts=1` IS THE WHOLE ASK. The four doors a calendar record leaves by (`GET /sync`,
 * `GET /sync/snapshot`, `GET /calendar/sync`, `GET /calendar/sync/snapshot`) hand the calendar's
 * port the ask only for a request that says exactly that. A request that does not say it (every
 * released client) is built as it always was: the port is told nothing. The port is stood in for;
 * what it reads for an ask is proven on a real Postgres in the services' own test.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createApp, apiRoutes, type ApiDeps } from "@trafficflow/api";
import { calendarRoutes } from "@trafficflow/api/calendar";
import { recordChange } from "@trafficflow/db";
import type { CalendarFeedPort } from "@trafficflow/services/mail";
import { makeDeps, seedSession, req, FIXED_NOW } from "./helpers.js";

const app = createApp([...apiRoutes, ...calendarRoutes]);
const H = (r: Request, d: ApiDeps): Promise<Response> => app.handle(r, { ...d, session: null, idempotency: null });

/** A port that builds nothing real and says what it was asked. */
function listeningPort() {
  const asked: string[] = [];
  const port: CalendarFeedPort = {
    enabledAt: async () => FIXED_NOW,
    build: async (_db, _accountId, kind, ids, ask) => {
      if (kind === "calendar_event") asked.push(`build ${ask?.facts === true ? "facts" : "plain"}`);
      return new Map(ids.map((id) => [id, { id, updatedAt: FIXED_NOW.toISOString(), writes: [] }])) as never;
    },
    window: { daysBack: 30, daysAhead: 30, maxRows: 100 },
    snapshotPage: async (_db, _accountId, q) => {
      asked.push(`snapshot ${q.facts === true ? "facts" : "plain"}`);
      return { span: { fromMs: 0, toMs: 1 }, lead: [], events: [], full: false, readTo: null };
    },
  };
  return { asked, port };
}

async function world() {
  const { db, deps } = await makeDeps();
  const s = await seedSession(db, { now: FIXED_NOW });
  const { asked, port } = listeningPort();
  await db.transaction((tx) => recordChange(tx as never, {
    accountId: s.accountId, entityType: "calendar_event", entityId: randomUUID(), op: "update",
  }));
  const served: ApiDeps = { ...deps, services: { ...deps.services, calendar: port } as ApiDeps["services"] };
  const read = async (path: string): Promise<Response> => (await H(req("GET", path, { bearer: s.token }), served));
  const get = async (path: string) => (await read(path)).status;
  return { asked, get, read, port };
}

describe("the status facts of a calendar change are asked for by the request", () => {
  const TYPES = "types=settings,calendar_event";
  const doors: ReadonlyArray<readonly [string, string, string]> = [
    ["GET /sync", `/sync?since=0&${TYPES}`, "build"],
    ["GET /calendar/sync", "/calendar/sync?since=0", "build"],
    ["GET /sync/snapshot", `/sync/snapshot?phase=calendar&${TYPES}`, "snapshot"],
    ["GET /calendar/sync/snapshot", "/calendar/sync/snapshot?limit=10", "snapshot"],
  ];

  it.each(doors)("%s tells the port nothing for a request that does not ask", async (_door, path, word) => {
    const { asked, get } = await world();
    expect(await get(path)).toBe(200);
    expect(asked).toEqual([`${word} plain`]);
  });

  it.each(doors)("%s hands the ask on for calendarFacts=1, and for no other spelling", async (_door, path, word) => {
    const { asked, get } = await world();
    expect(await get(`${path}&calendarFacts=1`)).toBe(200);
    for (const other of ["true", "0", "", "yes", "11"]) expect(await get(`${path}&calendarFacts=${other}`)).toBe(200);
    expect(asked).toEqual([`${word} facts`, ...Array.from({ length: 5 }, () => `${word} plain`)]);
  });
});

it.each(["/sync", "/calendar/sync"])("reports enabled calendar providers on every %s tail", async (path) => {
  const { read, port } = await world();
  const first = await (await read(path + "?since=0")).json();
  expect(first.calendarCapabilityProviders).toBeUndefined();
  const tail = async () => (await read(path + "?since=" + encodeURIComponent(first.cursor))).json();
  Object.assign(port, { capabilityProviders: ["microsoft", "google"] });
  expect(await tail()).toMatchObject({
    calendarCapabilityProviders: ["microsoft", "google"],
    changes: { updates: [], creates: [] },
  });
  Object.assign(port, { capabilityProviders: ["google"] });
  expect((await tail()).calendarCapabilityProviders).toEqual(["google"]);
  Object.assign(port, { capabilityProviders: undefined });
  expect((await tail()).calendarCapabilityProviders).toBeUndefined();
});
