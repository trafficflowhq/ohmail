import { describe, it, expect, vi } from "vitest";
import { makeTestDb } from "@trafficflow/db/testing";
import { accounts, mailboxes, messages, threads } from "@trafficflow/db";
import { materializeThread, materializeThreads } from "../src/dto/materialize.js";

/**
 * ONE THREAD READS ONLY THE COLUMNS THE THREAD DTO USES (THREAD-MEMBER-COLUMNS).
 *
 * The single-thread reader used to pull every message column of every member of the conversation,
 * so a long thread dragged each letter's subject and snippet through the read even though the DTO
 * publishes only ids, an unread count and a folder. The batch reader already selects just its
 * columns; this checks the single reader selects the same three, orders every id, and still
 * answers what the batch reader answers.
 */

const NOW = new Date("2026-09-27T05:00:00.000Z");
type Db = Awaited<ReturnType<typeof makeTestDb>>;

async function seed(db: Db) {
  const [a] = await db.insert(accounts).values({ name: "thread-member-columns" }).returning();
  const accountId = a!.id;
  const [mb] = await db.insert(mailboxes)
    .values({ accountId, provider: "imap", address: `t-${accountId.slice(0, 8)}@example.test` }).returning();
  return { accountId, mailboxId: mb!.id };
}

type Seed = Awaited<ReturnType<typeof seed>>;

/** Seeded generator: multiply by the Lehmer constant, mod the Mersenne prime. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

describe("one long conversation opens without reading every preview", () => {
  it("the member read selects exactly the three columns the DTO reads, and orders every id", async () => {
    const db = await makeTestDb();
    const s = await seed(db);
    const [t] = await db.insert(threads).values({ accountId: s.accountId }).returning();
    const threadId = t!.id;

    // Letters inserted in chunks, dates descending from the newest, so insertion order and date
    // order disagree; unread alternates, so half the members are unread.
    const perChunk = 50;
    const inserted: string[] = [];
    for (let c = 0; c < 1000 / perChunk; c++) {
      const rows = [];
      for (let j = 0; j < perChunk; j++) {
        const n = c * perChunk + j;
        rows.push({
          accountId: s.accountId, mailboxId: s.mailboxId, threadId,
          messageIdHeader: `key-${n}`, bodyHash: `hash-${n}`, dedupKey: `mid:<key-${n}>`,
          subject: "the plan", fromAddress: "anna@example.test",
          unread: n % 2 === 0,
          date: new Date(NOW.getTime() - n * 60_000),
          nativeLocator: { folder: n % 3 === 0 ? "Archive" : "INBOX", ref: `7:${n}` },
        });
      }
      const back = await db.insert(messages).values(rows).returning();
      inserted.push(...back.map((m) => m!.id));
    }

    const select = vi.spyOn(db, "select");
    const dto = await materializeThread(db as never, s.accountId, threadId);
    const calls = select.mock.calls;
    select.mockRestore();

    expect(calls.length, "one thread read still makes its three round trips").toBeGreaterThanOrEqual(2);
    expect(Object.keys((calls[1]?.[0] as Record<string, unknown> | undefined) ?? {}).sort(),
      "the member select's fields").toEqual(["id", "nativeLocator", "unread"]);
    expect(dto?.unreadCount, "every other letter is unread").toBe(500);
    expect(dto?.messageIds.length).toBe(1000);
    expect(dto?.messageIds, "date-ascending, oldest first").toEqual([...inserted].reverse());
    expect(new Set(dto?.messageIds).size, "every letter appears once").toBe(1000);
  });

  it("every single-thread DTO equals the batch reader's, twelve threads and a missing id", async () => {
    const db = await makeTestDb();
    const s: Seed = await seed(db);
    const next = seeded(17);
    const folders: (string | null)[] = ["INBOX", "Archive", "Projects", null];
    const dates = new Set<number>();
    const uniqueDate = () => {
      let off = 0;
      do { off = Math.floor(next() * 2_000_000); } while (dates.has(off));
      dates.add(off);
      return new Date(NOW.getTime() - off * 1000);
    };

    const ids: string[] = [];
    for (let i = 0; i < 12; i++) {
      const [t] = await db.insert(threads).values({ accountId: s.accountId }).returning();
      ids.push(t!.id);
      const members = Math.floor(next() * 21);
      const order = Array.from({ length: members }, (_, j) => j);
      // Shuffle insertion order so it disagrees with date order.
      for (let j = order.length - 1; j > 0; j--) {
        const k = Math.floor(next() * (j + 1));
        [order[j], order[k]] = [order[k]!, order[j]!];
      }
      for (const j of order) {
        const key = `g-${i}-${j}`;
        await db.insert(messages).values({
          accountId: s.accountId, mailboxId: s.mailboxId, threadId: t!.id,
          messageIdHeader: key, bodyHash: key, dedupKey: `mid:<${key}>`,
          subject: "the plan", fromAddress: "anna@example.test",
          unread: next() < 0.5, date: uniqueDate(),
          nativeLocator: (() => { const f = folders[Math.floor(next() * folders.length)]!; return f === null ? null : { folder: f, ref: `7:${key}` }; })(),
        });
      }
    }

    const absent = "00000000-0000-4000-8000-000000000000";
    const many = await materializeThreads(db as never, s.accountId, [...ids, absent]);
    expect(many.size, "a missing id is absent from the map").toBe(12);
    expect(many.has(absent)).toBe(false);
    for (const id of ids) {
      expect(JSON.stringify(many.get(id)), id).toBe(
        JSON.stringify(await materializeThread(db as never, s.accountId, id)));
    }
    const empty = ids.filter((id) => many.get(id)?.messageIds.length === 0);
    expect(empty.length, "an empty thread is served as an empty list by both readers").toBeGreaterThan(0);

    expect(await materializeThread(db as never, s.accountId, absent), "a missing id").toBeNull();
  });
});