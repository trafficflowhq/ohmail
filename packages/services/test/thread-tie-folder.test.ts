import { describe, it, expect } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { materializeThread, materializeThreads } from "../src/dto/materialize.js";

/**
 * Letters of one conversation sharing a timestamp sort by ascending id, so whichever order the
 * row store hands back, both readers answer the same ids and the same folder (the first letter's).
 */

type Row = {
  id: string; threadId: string; date: number; unread: boolean; nativeLocator: { folder: string };
};

const THREAD_ROW = {
  id: "t", accountId: "u", updatedAt: new Date(0), participants: [], muted: false, subject: "Test",
};

const pg = new PgDialect();

function sorted(rows: readonly Row[], keys: readonly SQL[]): Row[] {
  const renders = keys.map((k) => pg.sqlToQuery(k).sql);
  return [...rows].sort((x, y) => {
    for (const r of renders) {
      if (r.endsWith(`"date" asc nulls last`)) {
        const byDate = x.date - y.date;
        if (byDate !== 0) return byDate;
        continue;
      }
      if (r.endsWith(`"date" asc`)) {
        const byDate = x.date - y.date;
        if (byDate !== 0) return byDate;
        continue;
      }
      if (r.endsWith(`"id" asc`)) return x.id < y.id ? -1 : x.id > y.id ? 1 : 0;
      throw new Error(`unknown order key ${r}`);
    }
    return 0;
  });
}

function double(rows: readonly Row[]) {
  let selects = 0;
  const db = {
    select: () => ({
      from: () => ({
        where: () => {
          selects += 1;
          if (selects === 2) return { orderBy: (...keys: SQL[]) => sorted(rows, keys) };
          const call = selects === 1 ? [THREAD_ROW] : [];
          return Object.assign(call, { limit: () => call });
        },
      }),
    }),
  };
  return { db: db as never, selects: () => selects };
}

const row = (id: string, date: number, folder: string, unread: boolean): Row =>
  ({ id, threadId: "t", date, unread, nativeLocator: { folder } });

const tie = [row("a", 1, "INBOX", false), row("b", 1, "Archive", true), row("c", 2, "Archive", true)];

describe("letters sharing a timestamp stay in one folder", () => {
  for (const [name, feed] of [
    ["b first", [row("b", 1, "Archive", true), row("a", 1, "INBOX", false), row("c", 2, "Archive", true)]],
    ["a first", tie],
  ] as const) {
    it(`${name} on the tie, both readers answer a, b, c and INBOX`, async () => {
      const one = double(feed);
      const single = await materializeThread(one.db, "u", "t");
      expect(one.selects(), "one thread read is three round trips").toBe(3);
      expect(single).toMatchObject({ messageIds: ["a", "b", "c"], folder: "INBOX", unreadCount: 2 });

      const many = double(feed);
      const map = await materializeThreads(many.db, "u", ["t"]);
      expect(many.selects(), "the batch read is also three round trips").toBe(3);
      expect(map.get("t")).toMatchObject({ messageIds: ["a", "b", "c"], folder: "INBOX", unreadCount: 2 });
      expect(single).toEqual(map.get("t"));
    });
  }

  it("an older letter leads whatever the ids say", async () => {
    const feed = [row("a", 1, "INBOX", false), row("b", 0, "Archive", true), row("c", 2, "Archive", true)];
    const single = await materializeThread(double(feed).db, "u", "t");
    expect(single).toMatchObject({ messageIds: ["b", "a", "c"], folder: "Archive" });
    const map = await materializeThreads(double(feed).db, "u", ["t"]);
    expect(map.get("t")).toEqual(single);
  });
});