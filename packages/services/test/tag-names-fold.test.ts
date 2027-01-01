import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { makeTestDb } from "@trafficflow/db/testing";
import { accounts, mailboxes, messages, tags } from "@trafficflow/db";
import { eq } from "drizzle-orm";
import { TagsService } from "../src/tags-service.js";
import { dbFor, type ServiceContext } from "../src/context.js";

/**
 * A tag's name is taken in any letter case, on both stores. The unique index folds with `lower()`: Postgres folds "Ä",
 * the device store only A to Z, so "ärzte" and "Ärzte" stood as two tags on a phone.
 */
const svc = new TagsService();

async function world() {
  const db = await makeTestDb();
  const accountId = randomUUID();
  await db.insert(accounts).values({ id: accountId, name: `fold-${accountId.slice(0, 8)}` });
  const [mb] = await db.insert(mailboxes).values({
    accountId, provider: "imap", address: `fold-${accountId.slice(0, 8)}@example.test`,
    organizerRole: "organizer", status: "connected",
  }).returning();
  const [m] = await db.insert(messages).values({
    accountId, mailboxId: mb!.id, bodyHash: randomUUID(), dedupKey: randomUUID(),
    subject: "Note", fromAddress: "sender@example.test",
  }).returning();
  const ctx: ServiceContext = {
    db: dbFor(db, accountId), accountId, userId: null,
    now: () => new Date("2026-12-25T12:00:00Z"), requestId: `fold-${randomUUID().slice(0, 8)}`,
  };
  return { db, ctx, messageId: m!.id };
}

const namesOf = async (db: Awaited<ReturnType<typeof makeTestDb>>, accountId: string) =>
  (await db.select({ name: tags.name }).from(tags).where(eq(tags.accountId, accountId))).map((r) => r.name);

describe("tag names fold the same on every store", () => {
  it("a name the account already holds in another case is refused on create", async () => {
    const w = await world();
    await svc.create(w.ctx, { name: "ärzte" });
    await expect(svc.create(w.ctx, { name: "Ärzte" })).rejects.toMatchObject({ code: "conflict" });
    expect(await namesOf(w.db, w.ctx.accountId)).toEqual(["ärzte"]);
  });

  it("a rename onto a held name folded across umlauts is refused", async () => {
    const w = await world();
    await svc.create(w.ctx, { name: "Öffentlich" });
    await svc.create(w.ctx, { name: "Straße" });
    const street = (await svc.list(w.ctx)).find((t) => t.name === "Straße")!;
    await expect(svc.update(w.ctx, street.id, { name: "öffentlich" }))
      .rejects.toMatchObject({ code: "conflict" });
    expect((await namesOf(w.db, w.ctx.accountId)).sort(), "the refused rename changed a name")
      .toEqual(["Straße", "Öffentlich"].sort());
  });

  it("a rename of a tag that is gone says so, also onto a name another tag holds", async () => {
    const w = await world();
    await svc.create(w.ctx, { name: "Bills" });
    await expect(svc.update(w.ctx, randomUUID(), { name: "bills" })).rejects.toMatchObject({ httpStatus: 404 });
  });

  it("renaming a tag to another case of its own name is allowed", async () => {
    const w = await world();
    const first = (await svc.create(w.ctx, { name: "ärzte" })).dto;
    const res = await svc.update(w.ctx, first.id, { name: "Ärzte" });
    expect(res.dto.name).toBe("Ärzte");
    expect(await namesOf(w.db, w.ctx.accountId)).toEqual(["Ärzte"]);
  });

  it("tag-or-create lands on the standing tag when only the case differs", async () => {
    const w = await world();
    const standing = (await svc.create(w.ctx, { name: "ärzte" })).dto;
    const res = await svc.assign(w.ctx, w.messageId, randomUUID(), true, "Ärzte");
    expect(res.tagId, "the assign made or wore a second tag").toBe(standing.id);
    expect(await namesOf(w.db, w.ctx.accountId)).toEqual(["ärzte"]);
  });

  it("two tags that differ by case alone from before: each still changes its colour, and a press lands on the one it names", async () => {
    const w = await world();
    for (const name of ["Ärzte", "ärzte"]) {
      await w.db.insert(tags).values({ accountId: w.ctx.accountId, name }).onConflictDoNothing();
    }
    const held = await svc.list(w.ctx);
    for (const tag of held) {
      const res = await svc.update(w.ctx, tag.id, { name: tag.name, hue: "denim" });
      expect([res.dto.name, res.dto.hue]).toEqual([tag.name, "denim"]);
      expect((await svc.assign(w.ctx, w.messageId, randomUUID(), true, tag.name)).tagId).toBe(tag.id);
    }
  });

  it("plain case collisions were already refused (control)", async () => {
    const w = await world();
    await svc.create(w.ctx, { name: "Invoices" });
    await expect(svc.create(w.ctx, { name: "invoices" })).rejects.toMatchObject({ code: "conflict" });
  });
});
