import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { folderState, mailboxes, messageInstances, messages, recordChange, type LedgerTx } from "@trafficflow/db";
import { MessageService, SyncService } from "../src/index.js";
import { ClientMirror } from "./_apply-harness.js";
import { makeCtx, seedMessage } from "./helpers.js";

const trash = "Deleted Messages";
const mail = new MessageService();
const sync = new SyncService();

async function letter() {
  const { db, ctx, accountId, mailboxId } = await makeCtx();
  await db.update(mailboxes).set({ trashFolder: trash }).where(eq(mailboxes.id, mailboxId));
  const id = await seedMessage(db, accountId, mailboxId, { folder: "INBOX", ref: "1:7" });
  await db.insert(messageInstances).values({
    accountId, mailboxId, messageId: id, folder: "INBOX", uidvalidity: 1n, uid: 7, isPrimary: true,
  });
  await db.transaction((tx) => recordChange(tx as unknown as LedgerTx, {
    accountId, entityType: "message", entityId: id, op: "create", meta: null,
  }));
  const devices = [new ClientMirror(), new ClientMirror()];
  const drain = async () => {
    const page = await sync.getChanges(ctx, { since: 0 });
    return devices.map((device) => {
      device.applyResponse(page);
      return device.snapshot().has(`message:${id}`);
    });
  };
  expect(await drain()).toEqual([true, true]);
  const state = async () => (await db.select().from(folderState).where(eq(folderState.messageId, id)))[0]!;
  const press = (offset: number, delay = 5000) => ({
    ...ctx, now: () => new Date(ctx.now().getTime() + delay),
    pressFloor: new Date(ctx.now().getTime() + offset), pressAged: delay - offset >= 23 * 3600_000,
  });
  return { db, ctx, id, accountId, mailboxId, state, drain, press };
}

describe("filing a letter deleted on another device", () => {
  it("drops an earlier move even within the retry window and both devices can see the restore", async () => {
    const { ctx, id, state, drain, press } = await letter();
    await mail.delete(ctx, id);
    await expect(mail.move(press(-1000), id, { folder: "ohmail/News" })).rejects.toMatchObject({ code: "stale_press" });
    expect(await state()).toMatchObject({ desiredFolder: trash, trashedFrom: "INBOX", decidedAt: ctx.now() });
    expect(await drain()).toEqual([false, false]);
    expect((await mail.listTrash(ctx, { view: "trash" })).items.map((m) => m.id)).toEqual([id]);
    expect(await mail.restore(ctx, id)).toMatchObject({ restoreTo: "INBOX", pending: false });
    expect(await drain()).toEqual([true, true]);
  });

  it("drops just the earlier folder half of a read and filing", async () => {
    const { ctx, db, id, state, press } = await letter();
    await mail.delete(ctx, id);
    await mail.patch(press(-1000), id, { folder: "ohmail/News", unread: false });
    expect(await state()).toMatchObject({ desiredFolder: trash, trashedFrom: "INBOX" });
    expect((await db.select().from(messages).where(eq(messages.id, id)))[0]!.unread).toBe(false);
  });

  it("a later patch back to the original folder cannot cancel a pending delete", async () => {
    const { ctx, id, state, drain, press } = await letter();
    await mail.delete(ctx, id);
    await expect(mail.patch(press(1000), id, { folder: "INBOX" })).rejects.toMatchObject({ code: "stale_press" });
    expect(await drain()).toEqual([false, false]);
    expect(await state()).toMatchObject({ desiredFolder: trash, trashedFrom: "INBOX" });
  });

  it("keeps a parked copy in Trash until an explicit Restore", async () => {
    const { ctx, db, id, press, state } = await letter();
    await mail.delete(ctx, id);
    await db.update(folderState).set({ observedFolder: trash, reconcileStatus: "reconciled" })
      .where(eq(folderState.messageId, id));
    await expect(mail.move(press(1000), id, { folder: "ohmail/News" })).rejects.toMatchObject({ code: "stale_press" });
    expect((await state()).desiredFolder).toBe(trash);
    expect(await mail.restore(ctx, id)).toMatchObject({ restoreTo: "INBOX", pending: true });
  });

  it("a selection files the live letters on either side of a deleted one", async () => {
    const { db, accountId, mailboxId, ctx, id, press, state } = await letter();
    const live = () => seedMessage(db, accountId, mailboxId, { folder: "INBOX" });
    const ids = [await live(), id, await live()];
    await mail.delete(ctx, id);
    const results = await Promise.allSettled(ids.map((m) => mail.move(press(1000, 25 * 3600_000), m, { folder: "ohmail/News" })));
    expect(results).toMatchObject([
      { status: "fulfilled" }, { status: "rejected", reason: { code: "stale_press" } }, { status: "fulfilled" },
    ]);
    expect((await state()).desiredFolder).toBe(trash);
    expect((await mail.list(ctx, { view: "feed" })).items.map((m) => m.id).sort()).toEqual([ids[0], ids[2]].sort());
  });

  it.each(["move", "patch"])("%s can file a live letter from the provider's Trash", async (verb) => {
    const { db, ctx, id, state } = await letter();
    await db.update(folderState).set({ desiredFolder: trash, observedFolder: trash, lastSetBy: "external" })
      .where(eq(folderState.messageId, id));
    const body = { folder: "ohmail/News" } as const;
    if (verb === "move") await mail.move(ctx, id, body);
    else await mail.patch(ctx, id, body);
    expect((await state()).desiredFolder).toBe(body.folder);
  });

  it("protects a forwarded delete even without a tombstone, and a tombstone outside Trash", async () => {
    const { db, ctx, id } = await letter();
    await db.update(folderState).set({ desiredFolder: trash, trashedFrom: "INBOX" }).where(eq(folderState.messageId, id));
    await expect(mail.move(ctx, id, { folder: "INBOX" })).rejects.toMatchObject({ code: "stale_press" });
    await db.update(folderState).set({ desiredFolder: "INBOX", trashedFrom: null }).where(eq(folderState.messageId, id));
    await db.update(messages).set({ deletedAt: ctx.now() }).where(eq(messages.id, id));
    await expect(mail.move(ctx, id, { folder: "ohmail/News" })).rejects.toMatchObject({ code: "stale_press" });
  });
});
