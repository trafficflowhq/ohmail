import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { makeTestDb } from "@trafficflow/db/testing";
import { accounts, mailboxes, messageTags, storeRefusalOf, tags } from "@trafficflow/db";
import { StaticKeyProvider } from "../src/auth/crypto.js";
import { dbFor, type ServiceContext } from "../src/context.js";
import { MailboxService } from "../src/mailbox-service.js";
import { TagsService } from "../src/tags-service.js";

/**
 * What is already there is refused by name on both stores. A phone that keeps its mail itself answered the store's raw
 * "UNIQUE constraint failed" where the server says the mailbox is already connected.
 */
const PROBE_OK = { probe: async () => ({ verdict: "ok" as const }) };
const body = (address: string) => ({
  provider: "imap", address,
  imap: { host: "imap.example.test", port: 993, secure: true, user: address, pass: "pw" },
});

async function world() {
  const db = await makeTestDb();
  const accountId = randomUUID();
  await db.insert(accounts).values({ id: accountId, name: `taken-${accountId.slice(0, 8)}` });
  const ctx: ServiceContext = {
    db: dbFor(db, accountId), accountId, userId: null,
    now: () => new Date("2026-12-25T12:00:00Z"), requestId: `taken-${randomUUID().slice(0, 8)}`,
  };
  return { db, ctx, accountId };
}

describe("what is already there is refused by name on every store", () => {
  it("a mailbox connected twice says it is connected", async () => {
    const { db, ctx, accountId } = await world();
    await db.insert(mailboxes).values({ accountId, provider: "imap", address: "twice@example.test" });
    const service = new MailboxService({ keyProvider: StaticKeyProvider.fromSecret(Buffer.alloc(32, 7), 1), allowance: async () => {} });
    await expect(service.create(ctx, body("Twice@example.test"), PROBE_OK)).rejects.toMatchObject({ code: "mailbox_exists", httpStatus: 409 });
    expect(await db.select().from(mailboxes).where(eq(mailboxes.accountId, accountId))).toHaveLength(1);
  });

  it("one of two older tags that differ in case takes the other's name only with a sentence", async () => {
    const { db, ctx, accountId } = await world();
    const [low] = await db.insert(tags).values({ accountId, name: "ärzte", hue: "moss" }).returning();
    const second = await db.insert(tags).values({ accountId, name: "Ärzte", hue: "moss" }).returning().catch(() => []);
    if (second.length === 0) return;
    await expect(new TagsService().update(ctx, low!.id, { name: "Ärzte" })).rejects.toMatchObject({ code: "conflict", httpStatus: 409 });
  });

  it("a row whose parent is gone and one that leaves a column empty are told apart", async () => {
    const { db, accountId } = await world();
    const orphan = await db.insert(messageTags).values({ accountId, messageId: randomUUID(), tagId: randomUUID() }).catch((e: unknown) => e);
    expect(storeRefusalOf(orphan)?.why).toBe("parent_gone");
    const empty = await db.insert(tags).values({ accountId, name: null as unknown as string, hue: "moss" }).catch((e: unknown) => e);
    expect(storeRefusalOf(empty)?.why).toBe("empty");
    expect(storeRefusalOf(new Error("UNIQUE constraint failed: tags.name"))).toBeNull();
  });
});
