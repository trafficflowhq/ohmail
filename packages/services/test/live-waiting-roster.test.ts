import { describe, expect, it } from "vitest";
import { mailboxes, readGoneMailboxIds } from "@trafficflow/db";
import { ScreenerReadService } from "../src/screener-service.js";
import type { ServiceContext } from "../src/index.js";
import { makeCtx, seedMessage } from "./helpers.js";

/**
 * THE LIVE WAITING PAGE USED TO READ THE ACCOUNT'S MAILBOXES TWICE: once through the window
 * resolver, and once more, standalone, for the list of removed mailboxes. The list now rides the
 * resolver's own read. These cases count the standalone mailbox-id read on the store's client:
 * the live page must issue none, and its `gone` list must still be exactly the sorted reference.
 */

/** A bare select of mailbox ids carrying the own-test's predicate, with no join in sight. */
function isStandaloneGoneRead(text: string): boolean {
  const t = text.trim().toLowerCase();
  return /^select\s+"?id"?\s+from\s+"?mailboxes/i.test(t)
    && !t.includes("join")
    && t.includes("disabled_reason");
}

/** Counts the standalone mailbox-id reads the store is handed while the spy is installed. */
function spyGoneReads(db: unknown): { reads: string[]; restore: () => void } {
  const client = (db as { $client: { query: (...args: unknown[]) => Promise<unknown> } }).$client;
  const inner = client.query;
  const reads: string[] = [];
  client.query = (...args: unknown[]) => {
    const [text] = args as [string, ...unknown[]];
    if (typeof text === "string" && isStandaloneGoneRead(text)) reads.push(text);
    return inner(...args);
  };
  return { reads, restore: () => { client.query = inner; } };
}

/**
 * Eight empty mailboxes drawn from a fixed seed, so the roster is the same on every run: the
 * draw picks the state — connected, disabled with the organizer's reason, or disabled without
 * one, and the last is the shape a removed mailbox keeps. Ids are random, so the insertion
 * order is deliberately not id order.
 */
function drawnRoster(): Array<{ address: string; status: string; disabledReason: string | null }> {
  let seed = 17;
  const roster: Array<{ address: string; status: string; disabledReason: string | null }> = [];
  for (let i = 0; i < 8; i += 1) {
    seed = (seed * 16807) % 2147483647;
    const kind = seed % 3;
    roster.push({
      address: `drawn-${i}@lottery.example`,
      status: kind === 0 ? "connected" : "disabled",
      disabledReason: kind === 1 ? "organized_elsewhere:local" : null,
    });
  }
  return roster;
}

type Page = Awaited<ReturnType<ScreenerReadService["list"]>>;

/** Walks every page at the given limit, live or legacy, and returns them in order. */
async function walkPages(svc: ScreenerReadService, ctx: ServiceContext, live: boolean, limit: number): Promise<Page[]> {
  const pages: Page[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 5; i += 1) {
    const page = await svc.list(ctx, { limit, live, cursor });
    pages.push(page);
    if (page.nextCursor === null) break;
    cursor = page.nextCursor;
  }
  return pages;
}

describe("the live waiting page's removed-mailbox list", () => {
  it("names the removed mailboxes from the page's own mailbox read, with none beside it", async () => {
    const { db, accountId, mailboxId, ctx } = await makeCtx();
    for (const from of ["first-contact@ex.example", "second-contact@ex.example", "third-contact@ex.example"]) {
      await seedMessage(db, accountId, mailboxId, { from, subject: `about ${from}` });
    }
    const roster = drawnRoster();
    await db.insert(mailboxes).values(roster.map((r) => ({ accountId, provider: "imap", ...r })));

    // The removed-mailbox ids the page must present, read beside the count as the reference.
    const reference = await readGoneMailboxIds(db as never, accountId);
    const removedDrawn = roster.filter((r) => r.status === "disabled" && r.disabledReason === null).length;
    expect(reference).toEqual([...reference].sort());
    expect(removedDrawn).toBeGreaterThanOrEqual(2);

    const svc = new ScreenerReadService({});
    const spy = spyGoneReads(db);
    let livePages: Page[] = [];
    let legacyPages: Page[] = [];
    try {
      livePages = await walkPages(svc, ctx, true, 2);
      legacyPages = await walkPages(svc, ctx, false, 2);
    } finally {
      spy.restore();
    }

    // The live page asks the mailbox question once — through the window resolver — and never
    // standalone; the legacy page never asked at all.
    expect(spy.reads).toHaveLength(0);

    expect(livePages.length).toBe(legacyPages.length);
    for (const [i, live] of livePages.entries()) {
      const legacy = legacyPages[i]!;
      const shape = (p: Page) => p.items.map((it) => [it.sender.address, it.subject, p.nextCursor, p.total]);
      expect(shape(live)).toEqual(shape(legacy));
      expect(live.gone).toEqual(reference);
      expect("gone" in legacy).toBe(false);
    }
  });

  it("states an empty list beside one active mailbox, and reads no ids on either side", async () => {
    const { db, accountId, mailboxId, ctx } = await makeCtx();
    await seedMessage(db, accountId, mailboxId, { from: "holder@ex.example", subject: "one letter" });

    const svc = new ScreenerReadService({});
    const spy = spyGoneReads(db);
    let livePages: Page[] = [];
    let legacyPages: Page[] = [];
    try {
      livePages = await walkPages(svc, ctx, true, 2);
      legacyPages = await walkPages(svc, ctx, false, 2);
    } finally {
      spy.restore();
    }

    expect(spy.reads).toHaveLength(0);
    expect(livePages).toHaveLength(1);
    expect(livePages[0]!.gone).toEqual([]);
    expect("gone" in legacyPages[0]!).toBe(false);
  });
});