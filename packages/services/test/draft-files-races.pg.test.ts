import { createHash, randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { StaticKeyProvider } from "@trafficflow/core";
import { accounts, bindDb, draftFiles, drafts, mailboxes } from "@trafficflow/db";
import { runMigrations } from "@trafficflow/db/admin";
import { DRAFT_FILE_GRACE_MS, makeOwnedDb, sweepDraftFiles, type AttachmentStagingStorage } from "@trafficflow/db/cloud";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { acceptAccountErasure, DRAFT_FILE_LIMITS, DraftFilesService, draftFileStore, draftsService, resumeAccountErasure, sendService, type ServiceContext } from "../src/index.js";
import { LATER, NOW, seedFullAccount, type Db } from "./helpers/erasure-fixture.js";

/** TWO REQUESTS AT ONCE over the files of drafts, on a real Postgres: what one connection cannot show. */
const PG_UP = await realPgAvailable();
const owned = makeOwnedDb(PG_TEST_URL);
const db = owned.db;
const accountId = randomUUID();

const storage: AttachmentStagingStorage = {
  signUpload: async () => { throw new Error("no address is ever handed out"); },
  download: async () => { throw new Error("unused"); }, put: async () => {}, remove: async () => {},
};
const store = draftFileStore(new StaticKeyProvider({ 1: randomBytes(32) }), storage);
const ctx = (): ServiceContext => ({ db: bindDb(db, { account: accountId }), accountId, userId: null, now: () => new Date(), requestId: "r" }) as never;
let box: string;
const draft = async (): Promise<string> =>
  (await db.insert(drafts).values({ accountId, mailboxId: box, subject: "s", body: "b" } as never).returning())[0]!.id;
const file = (sizeBytes: number) => ({ id: randomUUID(), filename: "a.pdf", contentType: "application/pdf", sizeBytes, contentSha256: "ab".repeat(32) });

beforeAll(async () => {
  if (!PG_UP) return;
  await runMigrations(PG_TEST_URL);
  await db.insert(accounts).values({ id: accountId, name: "a" });
  box = (await db.insert(mailboxes).values({ accountId, provider: "imap", address: `${accountId}@people.test` }).returning())[0]!.id;
}, 120_000);
afterAll(async () => {
  if (PG_UP) {
    for (const table of [draftFiles, drafts, mailboxes]) await db.delete(table).where(eq(table.accountId, accountId));
  }
  await owned.close();
});

describe.skipIf(!PG_UP)("two requests at once", () => {
  it("files announced on several drafts together never pass the account's limit", async () => {
    const files = new DraftFilesService(store, () => true, { ...DRAFT_FILE_LIMITS, accountBytes: 30 });
    const ids = await Promise.all(Array.from({ length: 8 }, draft));
    const answers = await Promise.allSettled(ids.map((id) => files.announce(ctx(), id, file(10))));
    expect(answers.filter((a) => a.status === "fulfilled")).toHaveLength(3);
    for (const a of answers) if (a.status === "rejected") expect(a.reason).toMatchObject({ code: "draft_files_full" });
    await db.delete(draftFiles).where(eq(draftFiles.accountId, accountId));
  });

  it("a file removed while its letter is sent either goes with it or stops it", async () => {
    const files = new DraftFilesService({ ...store, get: async () => Buffer.from("x") }, () => true);
    const outcomes = new Set<string>();
    for (let i = 0; i < 16; i += 1) {
      const id = (await db.insert(drafts).values({ accountId, mailboxId: box, subject: `s${i}`, body: "b", to: [{ name: null, address: "you@people.test" }] } as never).returning())[0]!.id;
      const one = { ...file(1), contentSha256: createHash("sha256").update("x").digest("hex") };
      await files.announce(ctx(), id, one);
      await files.putPiece(ctx(), id, one.id, { piece: 0, contentBase64: Buffer.from("x").toString("base64"), contentSha256: one.contentSha256 });
      const carried: number[] = [];
      const openSendAdapter = async () => ({
        send: async (msg: { messageId?: string; attachments?: unknown[] }) => { carried.push(msg.attachments?.length ?? 0); return { providerMessageId: msg.messageId! }; },
        messageInSent: async () => false, close: async () => {},
      });
      const [sent, removed] = await Promise.allSettled([
        sendService.send(ctx(), id, randomUUID(), { openSendAdapter, draftFiles: files } as never, { seenFiles: { named: [{ id: one.id, contentSha256: one.contentSha256 }], carried: [] } }), files.remove(ctx(), id, one.id),
      ]);
      // Never both: a letter that left had its file, and a file that was removed left with nothing.
      expect([sent.status, removed.status, carried]).toEqual(sent.status === "fulfilled" ? ["fulfilled", "rejected", [1]] : ["rejected", "fulfilled", []]);
      outcomes.add(sent.status);
    }
    expect(outcomes.size, "both orders were met").toBe(2);
  });

  it("a file written between the erasure's own step and its completion is ended with the others, and its bytes go", async () => {
    const seeded = await seedFullAccount(db as unknown as Db, "Late file");
    const erased = seeded.accountId;
    const held = new Map<string, Uint8Array>();
    const kept: AttachmentStagingStorage = {
      ...storage, put: async (path, bytes) => void held.set(path, bytes),
      remove: async (paths) => { for (const path of paths) held.delete(path); },
    };
    const bytes = draftFileStore(new StaticKeyProvider({ 1: randomBytes(32) }), kept);
    const write = async (): Promise<void> => {
      const [id, key] = [randomUUID(), await bytes.newKey()];
      await bytes.put({ accountId: erased, id, piece: 0 }, key, Buffer.from("a report"));
      await db.insert(draftFiles).values({
        ...file(8), id, accountId: erased, draftId: randomUUID(), filename: "report.pdf", pieces: 1, received: 1, ...key, readyAt: NOW, expiresAt: LATER,
      });
    };
    // More than one page of the smallest slice before the late one.
    for (let i = 0; i < 3; i += 1) await write();
    const erasing = { db, accountId: erased, now: () => NOW } as never;
    await acceptAccountErasure(erasing, {});
    const again: string[] = [];
    let [late, done] = [false, false];
    for (let i = 0; !done && i < 4_000; i += 1) {
      done = await resumeAccountErasure(erasing, { slice: { page: 1, rows: 1, ms: 30_000 }, onAgain: (table) => again.push(table) }) !== null;
      const [account] = await db.select({ progress: accounts.erasureProgress }).from(accounts).where(eq(accounts.id, erased));
      if (done || late || !account!.progress!.finished!.includes("draft_files")) continue;
      await write();
      late = true;
    }
    expect([late, done, again.includes("draft_files")]).toEqual([true, true, true]);
    const rows = await db.select().from(draftFiles).where(eq(draftFiles.accountId, erased));
    expect(rows.map((r) => [r.dekEnc, r.filename, r.expiresAt.getTime()])).toEqual(rows.map(() => [null, "", NOW.getTime()]));
    expect([rows.length, held.size]).toEqual([5, 4]);
    await sweepDraftFiles(db as never, kept, new Date(NOW.getTime() + DRAFT_FILE_GRACE_MS));
    expect([held.size, (await db.select().from(draftFiles).where(eq(draftFiles.accountId, erased))).length]).toEqual([0, 0]);
  }, 240_000);

  it("a file announced while its draft is discarded never outlives it", async () => {
    const files = new DraftFilesService(store, () => true);
    for (let i = 0; i < 12; i += 1) {
      const id = await draft();
      const [, discarded] = await Promise.allSettled([files.announce(ctx(), id, file(10)), draftsService.remove(ctx(), id)]);
      expect(discarded.status).toBe("fulfilled");
      const left = await db.select().from(draftFiles).where(eq(draftFiles.draftId, id));
      expect(left.filter((f) => f.expiresAt.getTime() > Date.now() || f.dekEnc !== null)).toEqual([]);
    }
  });
});
