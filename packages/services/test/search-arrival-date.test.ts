import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { messages } from "@trafficflow/db";
import { SearchService } from "../src/index.js";
import { makeCtx, seedMessage, seedSearchDocuments } from "./helpers.js";

describe("Search filters by the displayed date", () => {
  it("includes recent undated mail in range totals and every page", async () => {
    const now = new Date(Date.UTC(2026, 6, 28, 12));
    const { db, ctx, accountId, mailboxId } = await makeCtx(now);
    const put = async (day: number, dated: boolean) => {
      const arrivedAt = new Date(Date.UTC(2026, 6, day, 10));
      const id = await seedMessage(db, accountId, mailboxId, { subject: "Estuary packet", date: arrivedAt });
      await db.update(messages).set({ arrivedAt, date: dated ? arrivedAt : null }).where(eq(messages.id, id));
      return id;
    };
    const dated = await put(28, true);
    const recent = await put(27, false);
    const older = await put(13, false);
    await seedSearchDocuments(db, accountId);

    const search = new SearchService();
    const q = "estuary";
    const all = await search.search(ctx, { q });
    expect(all.total).toBe(3);
    expect(all.items.map(({ id }) => id)).toEqual(expect.arrayContaining([dated, recent, older]));

    const filters = { dateFrom: new Date(Date.UTC(2026, 6, 26)).toISOString(), dateTo: now.toISOString() };
    const first = await search.search(ctx, { q, filters, limit: 1 });
    expect(first.total).toBe(2);
    expect(first.nextCursor).toBeTruthy();
    const second = await search.search(ctx, { q, filters, limit: 1, cursor: first.nextCursor! });
    expect(new Set([...first.items, ...second.items].map(({ id }) => id))).toEqual(new Set([dated, recent]));
    expect(second.nextCursor).toBeNull();

    const boundsOnly = await search.search(ctx, { filters });
    expect(boundsOnly.total).toBe(2);
    expect(new Set(boundsOnly.items.map(({ id }) => id))).toEqual(new Set([dated, recent]));
  });
});
