import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { makeTestDb } from "@trafficflow/db/testing";
import { accounts, mailboxes } from "@trafficflow/db";
import { calCalendars, calConnections, calSuggestions } from "@trafficflow/db/mail";
import type { CalendarSuggestionRecord } from "@ohmail/wire";
import type { CalendarSnapshotRecord } from "../src/calendar-port.js";
import { CALENDAR_SNAPSHOT_SUGGESTIONS, CALENDAR_WINDOW, calendarSnapshotPage } from "../src/calendar/snapshot.js";
import { buildCalendarRecords } from "../src/calendar/feed.js";

/**
 * THE FIRST PAGE READS THE OPEN SUGGESTIONS ONCE.
 *
 * A device with a full page of proposals used to be served twice over: the page picked the newest
 * ids, then the builder fetched those very rows a second time. One ordered read serves both, and
 * what it serves is what the builder would have served — same rows, same order, same words.
 */

const NOW = new Date("2026-07-27T12:00:00.000Z");
const DAY = 86_400_000;

/** More rows than a page carries, so the ceiling — not the store — decides what is served. */
const SEEDED = CALENDAR_SNAPSHOT_SUGGESTIONS + 5;

interface Door {
  query: (...a: unknown[]) => Promise<unknown>;
}

/** Count the statements that read the suggestions table, then hand the client back untouched. */
function countSuggestionReads(db: object) {
  const client = (db as { $client: Door }).$client;
  const inner = client.query.bind(client);
  let n = 0;
  client.query = (...a: unknown[]) => {
    if (typeof a[0] === "string" && a[0].includes("cal_suggestions")) n += 1;
    return inner(...(a as []));
  };
  return { count: () => n, restore: () => { client.query = inner; } };
}

interface SeedRow {
  id: string;
  messageId: string;
  sourceWords: string | null;
  createdAt: Date;
}

/** Past the ceiling, with only a few distinct instants so the order is decided by ties. */
function seedRows(): SeedRow[] {
  let s = 173;
  return Array.from({ length: SEEDED }, (_, i) => {
    s = (s * 16807) % 2147483647;
    return {
      id: randomUUID(),
      messageId: randomUUID(),
      sourceWords: i % 2 === 0 ? "words from the letter" : null,
      createdAt: new Date(NOW.getTime() - (s % 4) * DAY),
    };
  });
}

async function world() {
  const db = await makeTestDb();
  const accountId = randomUUID();
  const foreignId = randomUUID();
  await db.insert(accounts).values([
    { id: accountId, name: `lead-${accountId.slice(0, 8)}` },
    { id: foreignId, name: `lead-${foreignId.slice(0, 8)}` },
  ]);
  const [mb] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: "a@x.example" }).returning();
  const connectionId = randomUUID();
  const calendarId = randomUUID();
  await db.insert(calConnections).values({ id: connectionId, accountId, provider: "google", label: "Personal" });
  await db.insert(calCalendars).values({ id: calendarId, accountId, connectionId, providerId: "primary", name: "Home", access: "owner" });
  return { db, accountId, foreignId, mailboxId: mb!.id, connectionId, calendarId };
}

type World = Awaited<ReturnType<typeof world>>;

/** Seed the account's own rows plus a newer decided one and a newer one belonging to someone else. */
async function seed(w: World): Promise<SeedRow[]> {
  const rows = seedRows();
  const proposal = { title: "Lunch", start: { kind: "date" as const, value: "20260801" }, end: null, place: null };
  const values = rows.map((r) => ({
    id: r.id, accountId: w.accountId, messageId: r.messageId, mailboxId: w.mailboxId, evidence: "dates",
    proposed: proposal, sourceWords: r.sourceWords, state: "open", createdAt: r.createdAt,
  }));
  values.push(
    {
      id: randomUUID(), accountId: w.accountId, messageId: randomUUID(), mailboxId: w.mailboxId, evidence: "dates",
      proposed: proposal, sourceWords: null, state: "dismissed", createdAt: new Date(NOW.getTime() + DAY),
    },
    {
      id: randomUUID(), accountId: w.foreignId, messageId: randomUUID(), mailboxId: w.mailboxId, evidence: "dates",
      proposed: proposal, sourceWords: null, state: "open", createdAt: new Date(NOW.getTime() + DAY),
    },
  );
  await w.db.insert(calSuggestions).values(values);
  return rows;
}

/** What the store's own ordering says: newest first, and among equals the greatest id first. */
function expectedOrder(rows: SeedRow[]): SeedRow[] {
  return [...rows]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    .slice(0, CALENDAR_SNAPSHOT_SUGGESTIONS);
}

const suggestionEntities = (page: { lead: readonly CalendarSnapshotRecord[] }): CalendarSuggestionRecord[] =>
  page.lead.flatMap((r) => (r.kind === "calendar_suggestion" ? [r.entity as CalendarSuggestionRecord] : []));

describe("the first page's open suggestions", () => {
  it("are read in one statement, newest first, with the words and both times the row holds", async () => {
    const w = await world();
    const rows = await seed(w);
    const expected = expectedOrder(rows);

    const probe = countSuggestionReads(w.db);
    const page = await calendarSnapshotPage(w.db, w.accountId, {
      now: NOW, window: CALENDAR_WINDOW, span: null, after: null, limit: 10,
    });
    const reads = probe.count();
    probe.restore();

    expect(reads, "the page read the suggestions table more than once").toBe(1);

    const served = suggestionEntities(page);
    expect(served.map((r) => r.id)).toEqual(expected.map((r) => r.id));

    const built = await buildCalendarRecords(w.db, w.accountId, "calendar_suggestion", expected.map((r) => r.id));
    expect(served).toEqual(expected.map((r) => built.get(r.id)));
    for (const [i, r] of served.entries()) {
      expect(r.messageId).toBe(expected[i]!.messageId);
      expect(r.sourceWords).toBe(expected[i]!.sourceWords);
      expect(r.createdAt).toBe(expected[i]!.createdAt.toISOString());
      expect(r.updatedAt).toBe(expected[i]!.createdAt.toISOString());
    }

    // The small state still leads, and the suggestions still follow it.
    expect(page.lead.map((r) => r.kind).slice(0, 2)).toEqual(["calendar_connection", "calendar"]);
    expect(page.lead.map((r) => r.id).slice(0, 2)).toEqual([w.connectionId, w.calendarId]);
    expect(page.lead).toHaveLength(2 + CALENDAR_SNAPSHOT_SUGGESTIONS);
  });

  it("are not read at all when the page excludes them, and a cursor page leads with nothing", async () => {
    const w = await world();
    await seed(w);

    const probe = countSuggestionReads(w.db);
    const without = await calendarSnapshotPage(w.db, w.accountId, {
      now: NOW, window: CALENDAR_WINDOW, span: null, after: null, limit: 10, excludeSuggestions: true,
    });
    const reads = probe.count();
    const later = await calendarSnapshotPage(w.db, w.accountId, {
      now: NOW, window: CALENDAR_WINDOW, span: null, after: { startsAtMs: NOW.getTime(), id: randomUUID() }, limit: 10,
    });
    probe.restore();

    expect(reads, "a page that excludes suggestions still read them").toBe(0);
    expect(suggestionEntities(without)).toEqual([]);
    expect(without.lead.map((r) => r.kind)).toEqual(["calendar_connection", "calendar"]);
    expect(later.lead).toEqual([]);
  });
});