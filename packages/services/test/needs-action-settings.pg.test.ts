import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  accounts, addNeedsActionExclusion, flagState, folderState, mailboxes, messages, NEEDS_ACTION_EXCLUSIONS_MAX, needsActionExclusions,
  needsActionLetters, readNeedsActionExclusions, recordNeedsActionAnswer,
} from "@trafficflow/db";
import { makeOwnedDb, type OwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { dbFor, type ServiceContext } from "../src/context.js";
import { ServiceError } from "../src/errors.js";
import { MessageService } from "../src/message-service.js";
import { SyncService } from "../src/sync-service.js";
import { needsActionSettings } from "../src/needs-action-settings.js";

/**
 * ACTION SETTINGS AND PRESSES through the service (Needs action in code), on real Postgres: the key Settings
 * removes is the key the list holds; a press from a second device on a letter already settled says so,
 * carries no stamp for an Undo, and an Undo naming another settlement reopens nothing; Not action, an
 * exclusion by hand and Off answer the letters they sent back and the places, each with one Undo.
 */

const PG_UP = await realPgAvailable();

let owned: OwnedDb;
let db: OwnedDb["db"];

async function accountWithLift(
  o: { folder?: string; from?: string } = {},
): Promise<{ ctx: ServiceContext; id: string; lift: (folder: string, from?: string) => Promise<string> }> {
  const accountId = randomUUID();
  await db.insert(accounts).values({ id: accountId, name: `nas-${accountId.slice(0, 8)}`, aiEnabled: true });
  const [mb] = await db.insert(mailboxes).values({
    accountId, provider: "imap", address: `nas-${accountId.slice(0, 8)}@home.example`,
  }).returning();
  const lift = async (folder: string, from = "billing@paperbird.example"): Promise<string> => {
    const [m] = await db.insert(messages).values({
      accountId, mailboxId: mb!.id, bodyHash: randomUUID(), dedupKey: `nas:${randomUUID()}`,
      subject: "Your payment failed", fromAddress: from, snippet: "",
      nativeLocator: { folder, ref: "1:1" },
    }).returning();
    await db.insert(folderState).values({
      messageId: m!.id, accountId, desiredFolder: folder, observedFolder: folder,
      lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
    });
    await db.insert(needsActionLetters).values({ accountId, messageId: m!.id, domain: from, verdict: "pending" });
    await recordNeedsActionAnswer(db as never, {
      accountId, messageId: m!.id, yes: true, reason: "Update the card", deadline: null, place: folder,
    });
    return m!.id;
  };
  const id = await lift(o.folder ?? "ohmail/News", o.from);
  let clock = Date.now();
  const ctx: ServiceContext = {
    db: dbFor(db, accountId), accountId, userId: null, now: () => new Date((clock += 1000)), requestId: "na-settings",
  };
  return { ctx, id, lift };
}

const outcomeOf = async (id: string) =>
  (await db.select().from(needsActionLetters).where(eq(needsActionLetters.messageId, id)))[0]!.outcome;

describe.skipIf(!PG_UP)("Needs action settings through the service", () => {
  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    owned = makeOwnedDb(PG_TEST_URL);
    db = owned.db;
  }, 120_000);
  afterAll(async () => {
    await owned?.close();
  });

  it("syncs the switch and exclusion count even when a change returns no letters", async () => {
    const { ctx, id } = await accountWithLift();
    await db.delete(needsActionLetters).where(eq(needsActionLetters.messageId, id));
    const sync = new SyncService();
    let since = (await sync.getChanges(ctx)).cursor;
    for (const [edit, expected] of [
      [{ kind: "enable", enabled: true }, { needsActionOn: true, needsActionExcluded: 0 }],
      [{ kind: "exclude", value: "other.example" }, { needsActionOn: true, needsActionExcluded: 1 }],
      [{ kind: "enable", enabled: false }, { needsActionOn: false, needsActionExcluded: 1 }],
    ] as const) {
      await needsActionSettings(ctx, edit);
      const delta = await sync.getChanges(ctx, { since });
      const changes = Object.values(delta.changes).flat();
      expect(changes.find((change) => change.type === "settings")?.entity).toMatchObject(expected);
      since = delta.cursor;
    }
  });

  it("accepts Done after a previously completed letter was marked unread again", async () => {
    const { ctx, id } = await accountWithLift();
    await needsActionSettings(ctx, { kind: "enable", enabled: true });
    const done = { kind: "resolve", messageId: id, outcome: "done" } as const;
    const first = await needsActionSettings(ctx, done);
    expect(first.resolved).toBe(true);
    await db.update(messages).set({ unread: true, lastReadAt: null }).where(eq(messages.id, id));
    const second = await needsActionSettings(ctx, done);
    expect(second.resolved).toBe(true);
    expect(second.settledAt).not.toEqual(first.settledAt);
    expect((await needsActionSettings(ctx, done)).resolved).toBe(false);
    const undo = (settledAt: string) => needsActionSettings(ctx, { kind: "reopen", messageId: id, settledAt });
    expect((await undo(first.settledAt!)).returned?.ids).toEqual([]);
    expect((await db.select().from(messages).where(eq(messages.id, id)))[0]?.unread).toBe(false);
    expect((await undo(second.settledAt!)).returned?.ids).toEqual([id]);
    expect((await db.select().from(messages).where(eq(messages.id, id)))[0]?.unread).toBe(true);
  });

  it("accepts one fresh Done after opening a completed letter that was marked unread again", async () => {
    const { ctx, id } = await accountWithLift();
    await needsActionSettings(ctx, { kind: "enable", enabled: true });
    const svc = new MessageService();
    const done = () => needsActionSettings(ctx, { kind: "resolve", messageId: id, outcome: "done" });
    const first = await done();
    expect(first.resolved).toBe(true);
    await svc.markSeen(ctx, { ids: [id], unread: true });
    await svc.markSeen(ctx, { ids: [id], unread: false, openRead: true });
    const [read] = await db.select().from(messages).where(eq(messages.id, id));
    expect(read?.unread).toBe(false);
    expect(read?.openReadAt).toBeTruthy();
    const results = await Promise.all([done(), done()]);
    expect(results.filter(r => r.resolved)).toHaveLength(1);
    expect(results.find(r => r.resolved)?.settledAt).not.toBe(first.settledAt);
    await svc.markSeen(ctx, { ids: [id], unread: false, openRead: true });
    expect((await done()).resolved).toBe(false);
    const old = await needsActionSettings(ctx, { kind: "reopen", messageId: id, settledAt: first.settledAt! });
    expect(old.returned?.ids).toEqual([]);
  });

  it("restores a learned www host without widening it to its parent", async () => {
    const { ctx } = await accountWithLift();
    const value = "www.paperbird.example";
    await addNeedsActionExclusion(db as never, ctx.accountId, value, true);
    expect((await needsActionSettings(ctx, { kind: "include", value })).excluded).toEqual([]);
    const restored = await needsActionSettings(ctx, { kind: "exclude", value, exact: true });
    expect(restored.excluded.map(entry => entry.value)).toEqual([value]);
  });

  it("Done and its stamped Undo persist the read flag and the settlement together", async () => {
    const { ctx, id } = await accountWithLift();
    await needsActionSettings(ctx, { kind: "enable", enabled: true });
    await db.update(messages).set({ unread: true }).where(eq(messages.id, id));
    const unread = async () => (await db.select().from(messages).where(eq(messages.id, id)))[0]?.unread;
    const flag = async () => (await db.select().from(flagState).where(eq(flagState.messageId, id)))[0];
    const done = await needsActionSettings(ctx, { kind: "resolve", messageId: id, outcome: "done" });
    expect(done.resolved).toBe(true);
    expect(await unread()).toBe(false);
    expect(await flag()).toMatchObject({ desiredSeen: true, decidedAt: new Date(done.settledAt!) });
    expect(await outcomeOf(id)).toBe("done");
    const undo = { kind: "reopen", messageId: id, settledAt: done.settledAt! };
    await needsActionSettings(ctx, undo);
    expect(await unread()).toBe(true);
    expect(await flag()).toMatchObject({ desiredSeen: false });
    expect(await outcomeOf(id)).toBeNull();
    await db.update(messages).set({ unread: false }).where(eq(messages.id, id));
    await needsActionSettings(ctx, undo);
    expect(await unread()).toBe(false);
  });

  it("Also check Screened out is off by default, turns on only beside the main switch, and goes off with it", async () => {
    const { ctx } = await accountWithLift();
    expect((await needsActionSettings(ctx)).screened).toBe(false);
    // Not while the check itself is off.
    await expect(needsActionSettings(ctx, { kind: "screened", enabled: true })).rejects.toMatchObject({ httpStatus: 409 });
    await needsActionSettings(ctx, { kind: "enable", enabled: true });
    expect((await needsActionSettings(ctx)).screened).toBe(false);
    expect(await needsActionSettings(ctx, { kind: "screened", enabled: true })).toMatchObject({ on: true, screened: true });
    await needsActionSettings(ctx, { kind: "enable", enabled: false });
    expect(await needsActionSettings(ctx)).toMatchObject({ on: false, screened: false });
    await needsActionSettings(ctx, { kind: "enable", enabled: true });
    expect((await needsActionSettings(ctx)).screened).toBe(false);
    await expect(needsActionSettings(ctx, { kind: "screened", enabled: "yes" })).rejects.toMatchObject({ httpStatus: 400 });
  });

  it("removing a learned www. host leaves a parent the person excluded on their own", async () => {
    const { ctx } = await accountWithLift();
    await addNeedsActionExclusion(db as never, ctx.accountId, "www.paperbird.example", true);
    await needsActionSettings(ctx, { kind: "exclude", value: "paperbird.example" });
    await needsActionSettings(ctx, { kind: "include", value: "www.paperbird.example" });
    expect((await needsActionSettings(ctx)).excluded.map((e) => e.value)).toEqual(["paperbird.example"]);
  });

  it("two saves at one short of the cap: the list never passes it and every sender a save kept is read back", async () => {
    for (let round = 0; round < 4; round += 1) {
      const { ctx } = await accountWithLift();
      await db.insert(needsActionExclusions).values(Array.from({ length: NEEDS_ACTION_EXCLUSIONS_MAX - 1 }, (_, i) => ({
        accountId: ctx.accountId, value: `sender${String(i).padStart(3, "0")}.example`, learned: false,
      })));
      const asked = ["zz-first.example", "zz-second.example"];
      const said = await Promise.allSettled(asked.map((value) => needsActionSettings(ctx, { kind: "exclude", value })));
      const kept = asked.filter((_, i) => said[i]!.status === "fulfilled");
      expect(kept).toHaveLength(1);
      const all = await db.select({ value: needsActionExclusions.value }).from(needsActionExclusions)
        .where(eq(needsActionExclusions.accountId, ctx.accountId));
      expect(all).toHaveLength(NEEDS_ACTION_EXCLUSIONS_MAX);
      const read = new Set((await readNeedsActionExclusions(db as never, ctx.accountId)).map((e) => e.value));
      for (const value of kept) expect(read.has(value)).toBe(true);
    }
  });

  it("removes exactly the key the list holds, a learned host that starts with www. included", async () => {
    const { ctx } = await accountWithLift();
    await addNeedsActionExclusion(db as never, ctx.accountId, "www.paperbird.example", true);
    await needsActionSettings(ctx, { kind: "exclude", value: "www.name@paperbird.example" });
    expect((await needsActionSettings(ctx)).excluded.map((e) => e.value).sort())
      .toEqual(["www.name@paperbird.example", "www.paperbird.example"]);
    await needsActionSettings(ctx, { kind: "include", value: "www.paperbird.example" });
    await needsActionSettings(ctx, { kind: "include", value: "www.name@paperbird.example" });
    expect((await needsActionSettings(ctx)).excluded).toEqual([]);
  });

  it("a second device's press finds it settled: no stamp, no Undo, and a stale Undo reopens nothing", async () => {
    const { ctx, id } = await accountWithLift();
    await needsActionSettings(ctx, { kind: "enable", enabled: true });
    const first = await needsActionSettings(ctx, { kind: "resolve", messageId: id, outcome: "done" });
    expect(first).toMatchObject({ resolved: true });
    expect(typeof first.settledAt).toBe("string");
    const second = await needsActionSettings(ctx, { kind: "resolve", messageId: id, outcome: "done" });
    expect(second.resolved).toBe(false);
    expect(second.settledAt).toBeUndefined();
    // An Undo that names a settlement that is not the one standing leaves it settled.
    const stale = new Date(Date.parse(first.settledAt!) - 5000).toISOString();
    await needsActionSettings(ctx, { kind: "reopen", messageId: id, settledAt: stale });
    const [row] = await db.select().from(needsActionLetters).where(eq(needsActionLetters.messageId, id));
    expect(row!.outcome).toBe("done");
    // Its own Undo reopens it.
    await needsActionSettings(ctx, { kind: "reopen", messageId: id, settledAt: first.settledAt! });
    const [open] = await db.select().from(needsActionLetters).where(eq(needsActionLetters.messageId, id));
    expect(open!.outcome).toBeNull();
  });

  it("Not action answers the address and every letter it sent back with their places; one Undo brings all", async () => {
    const { ctx, id, lift } = await accountWithLift({ folder: "ohmail/Receipts" });
    await needsActionSettings(ctx, { kind: "enable", enabled: true });
    const news = await lift("ohmail/News");
    const other = await lift("ohmail/News", "alerts@paperbird.example");
    const r = await needsActionSettings(ctx, { kind: "resolve", messageId: id, outcome: "not_action" });
    expect(r).toMatchObject({ resolved: true, learned: "billing@paperbird.example" });
    expect(r.returned!.ids[0]).toBe(id);
    expect([...r.returned!.ids].sort()).toEqual([id, news].sort());
    expect(r.returned!.places).toEqual(["ohmail/News", "ohmail/Receipts"]);
    expect(r.excluded).toEqual([{ value: "billing@paperbird.example", learned: true }]);
    expect(await outcomeOf(other)).toBeNull();
    const back = await needsActionSettings(ctx, { kind: "reopen", messageId: id, settledAt: r.settledAt! });
    expect([...back.returned!.ids].sort()).toEqual([id, news].sort());
    expect(back.excluded).toEqual([]);
  });

  it("does not report Not action as applied when the sender cannot be excluded", async () => {
    const { ctx, id } = await accountWithLift();
    await needsActionSettings(ctx, { kind: "enable", enabled: true });
    await db.insert(needsActionExclusions).values(
      Array.from({ length: NEEDS_ACTION_EXCLUSIONS_MAX }, (_, number) => ({
        accountId: ctx.accountId,
        value: `excluded-${number}.example.invalid`,
        learned: false,
      })),
    );

    await expect(
      needsActionSettings(ctx, { kind: "exclude", value: "new-sender.example.invalid" }),
    ).rejects.toMatchObject({ httpStatus: 400 });
    let status: number | null = null;
    try {
      await needsActionSettings(ctx, { kind: "resolve", messageId: id, outcome: "not_action" });
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error;
      status = error.httpStatus;
    }
    expect(status).toBe(400);
    expect(await outcomeOf(id)).toBeNull();
  });

  it("excluding by hand sends back what it covers, and × with its stamp is that exclusion's Undo", async () => {
    const { ctx, id } = await accountWithLift();
    await needsActionSettings(ctx, { kind: "enable", enabled: true });
    const r = await needsActionSettings(ctx, { kind: "exclude", value: "paperbird.example" });
    expect(r.returned).toEqual({ ids: [id], places: ["ohmail/News"] });
    expect(await outcomeOf(id)).toBe("not_action");
    const back = await needsActionSettings(ctx, { kind: "include", value: "paperbird.example", settledAt: r.settledAt! });
    expect(back.returned!.ids).toEqual([id]);
    expect(back.excluded).toEqual([]);
    expect(await outcomeOf(id)).toBeNull();
  });

  it("a duplicate exclusion never grants a second Undo, and explicit removal remains available", async () => {
    const { ctx } = await accountWithLift();
    await needsActionSettings(ctx, { kind: "enable", enabled: true });
    const value = "paperbird.example";
    const first = await needsActionSettings(ctx, { kind: "exclude", value });
    expect(first.settledAt).toBeTruthy();
    const again = await needsActionSettings(ctx, { kind: "exclude", value });
    expect(again.settledAt).toBeUndefined();
    expect(again.returned).toBeUndefined();
    expect((await needsActionSettings(ctx, { kind: "include", value })).excluded).toEqual([]);
  });

  it("an Undo while off cannot reopen a previously settled lift", async () => {
    const { ctx, id } = await accountWithLift();
    await needsActionSettings(ctx, { kind: "enable", enabled: true });
    const moved = await needsActionSettings(ctx, { kind: "resolve", messageId: id, outcome: "moved" });
    await needsActionSettings(ctx, { kind: "enable", enabled: false });
    const undo = { kind: "reopen", messageId: id, settledAt: moved.settledAt };
    expect((await needsActionSettings(ctx, undo)).returned?.ids).toEqual([]);
    await needsActionSettings(ctx, { kind: "enable", enabled: true });
    expect((await needsActionSettings(ctx, undo)).returned?.ids).toEqual([]);
    expect(await outcomeOf(id)).toBe("moved");
  });

  it("reports the whole Off settlement with a bounded sample and restores it after restart", async () => {
    const { ctx, id, lift } = await accountWithLift();
    await needsActionSettings(ctx, { kind: "enable", enabled: true });
    for (let n = 0; n < 100; n++) await lift("ohmail/Receipts");
    const off = await needsActionSettings(ctx, { kind: "enable", enabled: false }, { compact: true });
    expect(off.off).toMatchObject({ returned: 101, places: ["ohmail/News", "ohmail/Receipts"] });
    expect(off.returned?.count).toBe(101);
    expect(off.returned!.ids.length).toBeLessThan(101);
    const receipt = JSON.parse(JSON.stringify(off.off));
    const restarted = { ...ctx, db: dbFor(db, ctx.accountId) };
    const undo = await needsActionSettings(restarted, { kind: "undo_off", ...receipt }, { compact: true });
    expect(undo.returned?.count).toBe(101);
    expect(undo.returned!.ids.length).toBeLessThan(101);
    expect(await outcomeOf(id)).toBeNull();
  }, 30000);

  it("Off answers how many went back and where, and its one Undo restores the switches and the letters", async () => {
    const { ctx, id, lift } = await accountWithLift({ folder: "ohmail/Receipts" });
    const news = await lift("ohmail/News", "alerts@paperbird.example");
    await needsActionSettings(ctx, { kind: "enable", enabled: true });
    await needsActionSettings(ctx, { kind: "screened", enabled: true });
    const off = await needsActionSettings(ctx, { kind: "enable", enabled: false });
    expect(off).toMatchObject({ on: false, screened: false });
    expect(off.off).toMatchObject({ returned: 2, places: ["ohmail/News", "ohmail/Receipts"] });
    expect(off.off!.since).not.toBeNull();
    expect(off.off!.screenedSince).not.toBeNull();
    expect(await outcomeOf(id)).toBe("off");
    const undo = {
      kind: "undo_off" as const, settledAt: off.off!.settledAt, since: off.off!.since!, screenedSince: off.off!.screenedSince,
    };
    // Stamps from after the Off are refused: an Undo never moves the watermark.
    await expect(needsActionSettings(ctx, { ...undo, since: new Date(Date.parse(undo.settledAt) + 5000).toISOString() }))
      .rejects.toMatchObject({ httpStatus: 400 });
    const back = await needsActionSettings(ctx, undo);
    expect(back).toMatchObject({ on: true, screened: true });
    expect([...back.returned!.ids].sort()).toEqual([id, news].sort());
    expect(await outcomeOf(news)).toBeNull();
    // Twice: on already, refused.
    await expect(needsActionSettings(ctx, undo)).rejects.toMatchObject({ httpStatus: 409 });
  });

  it("Undo of Off respects a sender exclusion saved in another window", async () => {
    const domain = "studio.example.invalid";
    const sender = ["billing", domain].join(String.fromCharCode(64));
    const { ctx, id, lift } = await accountWithLift({ from: sender });
    const other = await lift("ohmail/Receipts");
    await needsActionSettings(ctx, { kind: "enable", enabled: true });

    const off = await needsActionSettings(ctx, { kind: "enable", enabled: false });
    expect(off.returned?.ids).toContain(id);
    expect(off.returned?.ids).toContain(other);
    await needsActionSettings(ctx, { kind: "exclude", value: domain });

    const sync = new SyncService();
    const before = await sync.getChanges(ctx);
    const restored = await needsActionSettings(ctx, {
      kind: "undo_off",
      settledAt: off.off!.settledAt,
      since: off.off!.since!,
      screenedSince: off.off!.screenedSince,
    });
    expect(restored.on).toBe(true);
    expect(restored.excluded.some((entry) => entry.value === domain)).toBe(true);

    const delta = await sync.getChanges(ctx, { since: before.cursor });
    const changes = Object.values(delta.changes).flat();
    const lifted = changes.filter((change) =>
      change.type === "message" && change.entity && "needsAction" in change.entity
    ).map((change) => change.id);
    expect(lifted.includes(other)).toBe(true);
    expect(lifted.includes(id)).toBe(false);
  });

  it("refuses an outcome that is not a press: Off is the switch's, and the retired one", async () => {
    const { ctx, id } = await accountWithLift();
    for (const outcome of ["off", "not_important"]) {
      await expect(needsActionSettings(ctx, { kind: "resolve", messageId: id, outcome })).rejects.toMatchObject({ httpStatus: 400 });
    }
  });

  it("refuses an Undo without the stamp of the settlement it reopens", async () => {
    const { ctx, id } = await accountWithLift();
    await expect(needsActionSettings(ctx, { kind: "reopen", messageId: id })).rejects.toMatchObject({ httpStatus: 400 });
  });
});
