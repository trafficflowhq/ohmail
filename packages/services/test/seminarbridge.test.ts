import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { makeTestDb } from "@trafficflow/db/testing";
import { accounts, mailboxes } from "@trafficflow/db";
import { calCalendars, calConnections, calEvents } from "@trafficflow/db/mail";
import { CALENDAR_WINDOW, calendarSnapshotPage } from "../src/calendar/snapshot.js";

/**
 * A workshop listed on individual dates, moved into a later week: the device must still be served
 * the series behind the moved meeting. The series has no repeat rule — only added dates — so the
 * series check in the snapshot must count added dates as making a master, and must not drag in
 * another calendar's series that happens to share the uid.
 */

const NOW = new Date("2026-12-28T12:00:00.000Z");
const DAY = 86_400_000;
const SPAN = { fromMs: NOW.getTime(), toMs: NOW.getTime() + 5 * DAY };

type Db = Awaited<ReturnType<typeof makeTestDb>>;

async function world() {
  const db = await makeTestDb();
  const accountId = randomUUID();
  await db.insert(accounts).values({ id: accountId, name: `bridge-${accountId.slice(0, 8)}` });
  const [mb] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: "a@x.example" }).returning();
  const connectionId = randomUUID();
  const workId = randomUUID();
  const homeId = randomUUID();
  await db.insert(calConnections).values({ id: connectionId, accountId, provider: "google", label: "Personal" });
  await db.insert(calCalendars).values([
    { id: workId, accountId, connectionId, providerId: "work", name: "Work", access: "owner" },
    { id: homeId, accountId, connectionId, providerId: "home", name: "Home", access: "owner" },
  ]);
  return { db, accountId, mailboxId: mb!.id, workId, homeId };
}

type World = Awaited<ReturnType<typeof world>>;

const UID = "workshop@x.example";

/** One series on the work calendar, its one date moved into the week, and a same-uid master at home. */
async function seed(w: World): Promise<{ master: string; move: string }> {
  const master = randomUUID();
  const move = randomUUID();
  await w.db.insert(calEvents).values([
    {
      id: master, accountId: w.accountId, calendarId: w.workId, providerId: `m-${master}`, uid: UID,
      startKind: "instant", startLocal: "20261204T120000Z",
      startsAt: new Date("2026-12-04T12:00:00.000Z"), endsAt: new Date("2026-12-11T13:00:00.000Z"),
      recurrenceId: "", repeatRule: null, addedDates: [{ kind: "instant", value: "20261211T120000Z" }],
    },
    {
      id: move, accountId: w.accountId, calendarId: w.workId, providerId: `x-${move}`, uid: UID,
      startKind: "instant", startLocal: "20261229T120000Z",
      startsAt: new Date("2026-12-29T12:00:00.000Z"), endsAt: new Date("2026-12-29T13:00:00.000Z"),
      recurrenceId: String(Date.parse("2026-12-11T12:00:00Z")), occurrenceAt: new Date("2026-12-11T12:00:00.000Z"),
    },
    {
      id: randomUUID(), accountId: w.accountId, calendarId: w.homeId, providerId: "h-home", uid: UID,
      startKind: "instant", startLocal: "20261204T120000Z",
      startsAt: new Date("2026-12-04T12:00:00.000Z"), endsAt: new Date("2026-12-11T13:00:00.000Z"),
      recurrenceId: "", repeatRule: null, addedDates: [{ kind: "instant", value: "20261211T120000Z" }],
    },
  ]);
  return { master, move };
}

type Query = Parameters<typeof calendarSnapshotPage>[2];

const read = (w: World, extra: Partial<Query> = {}) => calendarSnapshotPage(w.db, w.accountId, {
  now: NOW, window: CALENDAR_WINDOW, span: SPAN, after: null, limit: 3, excludeSuggestions: true, ...extra,
});

describe("a moved meeting keeps its series of added dates", () => {
  it("serves the moved meeting and the series behind it, and nothing else", async () => {
    const w = await world();
    const { master, move } = await seed(w);
    const page = await read(w);
    expect(page.events.map((e) => e.id)).toEqual([move, master]);
  });

  it("ranks the same pair, and a weekly-rule master keeps it too", async () => {
    const w = await world();
    const { master, move } = await seed(w);
    const ranked = await read(w, { rankAt: NOW.getTime(), window: { ...CALENDAR_WINDOW, maxRows: 2 } });
    expect(ranked.events.map((e) => e.id)).toEqual([move, master]);
    await w.db.update(calEvents).set({ repeatRule: "FREQ=WEEKLY;COUNT=2", addedDates: null }).where(eq(calEvents.id, master));
    const ruled = await read(w);
    expect(ruled.events.map((e) => e.id)).toEqual([move, master]);
  });
});