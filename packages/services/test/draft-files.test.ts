import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { StaticKeyProvider } from "@trafficflow/core";
import {
  accounts, DRAFT_FILE_KEEP_MS, draftFilePiecePath, draftFiles, drafts, mailboxes, users, type LedgerTx,
} from "@trafficflow/db";
import { DRAFT_FILE_GRACE_MS, makeS3StagingStorage, makeSupabaseStagingStorage, reconcileStagingOrphans, sweepDraftFiles, type AttachmentStagingStorage } from "@trafficflow/db/cloud";
import { dialect } from "@trafficflow/db/dialect";
import { makeTestDb } from "@trafficflow/db/testing";
import { dbFor, deleteAccount, DraftFilesService, draftFileStore } from "../src/index.js";
import { refuseUncarried } from "../src/draft-files-of-letter.js";
import { sweepMailboxData } from "../src/mailbox-erasure.js";

/** THE FILES OF A DRAFT ON A SERVER: sealed in the store, and never left there without a row that knows them. */
const NOW = new Date("2027-01-10T12:00:00.000Z");
const keys = () => new StaticKeyProvider({ 1: randomBytes(32) });
const later = (ms: number): Date => new Date(NOW.getTime() + ms);

/** A store that holds what it is given. */
function memory(): { storage: AttachmentStagingStorage; held: Map<string, Uint8Array> } {
  const held = new Map<string, Uint8Array>();
  return {
    held,
    storage: {
      signUpload: async () => { throw new Error("no address is ever handed out"); },
      download: async (path) => held.get(path) ?? Promise.reject(new Error("missing")),
      put: async (path, bytes) => void held.set(path, bytes),
      remove: async (paths) => { for (const path of paths) held.delete(path); },
    },
  };
}

async function world() {
  const db = await makeTestDb();
  const [account] = await db.insert(accounts).values({ name: "a" }).returning();
  const [user] = await db.insert(users).values({ accountId: account!.id, email: `${randomUUID()}@people.test` } as never).returning();
  const box = async () => (await db.insert(mailboxes).values({
    accountId: account!.id, provider: "imap", address: `${randomUUID()}@people.test`,
  }).returning())[0]!.id;
  const [first, second] = [await box(), await box()];
  const { storage, held } = memory();
  const store = draftFileStore(keys(), storage);
  /** A whole file of one draft in this mailbox, two pieces, the way a finished upload leaves it. */
  const file = async (mailboxId: string) => {
    const [draft] = await db.insert(drafts).values({ accountId: account!.id, mailboxId, subject: "s", body: "b" } as never).returning();
    const id = randomUUID();
    const key = await store.newKey();
    for (const piece of [0, 1]) await store.put({ accountId: account!.id, id, piece }, key, Buffer.from(`piece ${piece}`));
    await db.insert(draftFiles).values({
      accountId: account!.id, id, draftId: draft!.id, filename: "plan.pdf", contentType: "application/pdf", sizeBytes: 14,
      contentSha256: createHash("sha256").update("x").digest("hex"), pieces: 2, received: 2, ...key, readyAt: NOW,
      expiresAt: later(DRAFT_FILE_KEEP_MS),
    });
    return id;
  };
  const row = async (id: string) => (await db.select().from(draftFiles).where(eq(draftFiles.id, id)))[0];
  return { db, accountId: account!.id, userId: user!.id, first, second, storage, held, store, file, row };
}

describe("a file in the store", () => {
  /** Both shipped stores over one map, by what each puts on the wire. */
  const shipped = (kind: "hosted" | "s3") => {
    const held = new Map<string, Uint8Array>();
    const wire = (async (input: string | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input.url);
      const method = init?.method ?? (input as Request).method ?? "GET";
      const path = url.pathname.split("/staging/")[1]!;
      if (method === "GET") return held.has(path) ? new Response(held.get(path) as BodyInit) : new Response("", { status: 404 });
      held.set(path, new Uint8Array(await new Response(init?.body ?? (input as Request).body).arrayBuffer()));
      return new Response("{}");
    }) as unknown as typeof fetch;
    return { held, storage: kind === "hosted"
      ? makeSupabaseStagingStorage({ url: "https://store.test", serviceKey: "k", bucket: "staging" }, wire)
      : makeS3StagingStorage({ endpoint: "http://store.test:9000", region: "us-east-1", accessKeyId: "a", secretAccessKey: "b", bucket: "staging" }, wire) };
  };

  it.each(["hosted", "s3"] as const)("goes into the %s store sealed and comes back unchanged, and only as the piece it is", async (kind) => {
    const { held, storage } = shipped(kind);
    const store = draftFileStore(keys(), storage);
    const at = { accountId: randomUUID(), id: randomUUID(), piece: 0 };
    const key = await store.newKey();
    const bytes = randomBytes(300_000);
    await store.put(at, key, bytes);
    expect(await store.get(at, key)).toEqual(bytes);
    const path = draftFilePiecePath(at.accountId, at.id, 0);
    expect([...held.keys()]).toEqual([path]);
    expect(Buffer.from(held.get(path)!).includes(bytes.subarray(0, 64))).toBe(false);

    // The same bytes under another place of the same file, another file or another account do not open.
    for (const moved of [{ ...at, piece: 1 }, { ...at, id: randomUUID() }, { ...at, accountId: randomUUID() }]) {
      held.set(draftFilePiecePath(moved.accountId, moved.id, moved.piece), held.get(path)!);
      await expect(store.get(moved, key)).rejects.toThrow();
    }
    await expect(store.get(at, await store.newKey())).rejects.toThrow();
  });
});

describe("the end of a draft's file", () => {
  it.each(["account", "mailbox"])("an erased %s leaves no key and no name at once, and no bytes after the clean-up", async (what) => {
    const w = await world();
    const [gone, other] = [await w.file(w.first), await w.file(w.second)];
    if (what === "account") {
      await deleteAccount({ db: dbFor(w.db, w.accountId), accountId: w.accountId, userId: w.userId, now: () => NOW, requestId: "r" } as never);
    } else {
      await w.db.transaction((tx) =>
        sweepMailboxData(tx as unknown as LedgerTx, dialect(tx), { accountId: w.accountId, mailboxId: w.first, now: NOW }) as never);
    }
    expect(await w.row(gone)).toMatchObject({ dekEnc: null, dekKeyVersion: null, filename: "", expiresAt: NOW });
    if (what === "mailbox") expect(await w.row(other)).toMatchObject({ filename: "plan.pdf", dekEnc: expect.any(String) });

    const left = (id: string) => [...w.held.keys()].filter((path) => path.includes(id));
    await sweepDraftFiles(w.db as never, w.storage, later(1_000));
    expect(left(gone)).toEqual([]);
    // A piece that was on its way when the file ended arrives now: its row is still here and takes it along.
    w.held.set(draftFilePiecePath(w.accountId, gone, 1), Buffer.from("late"));
    expect(await sweepDraftFiles(w.db as never, w.storage, later(DRAFT_FILE_GRACE_MS + 1_000))).toMatchObject({ drained: true });
    expect(left(gone)).toEqual([]);
    expect(await w.row(gone)).toBeUndefined();
    if (what === "mailbox") expect(left(other)).toHaveLength(2);
  });

  it("a whole file whose draft is gone answers no piece and no name", async () => {
    const w = await world();
    const id = await w.file(w.first);
    const { draftId } = (await w.row(id))!;
    const asked: string[] = [];
    const files = new DraftFilesService({ ...w.store, get: async (at, key) => (asked.push(at.id), w.store.get(at, key)) }, () => true);
    const ctx = { db: dbFor(w.db, w.accountId), accountId: w.accountId, userId: w.userId, now: () => NOW } as never;
    expect(Buffer.from((await files.readPiece(ctx, draftId, id, 0)).contentBase64, "base64").toString()).toBe("piece 0");
    await w.db.delete(drafts).where(eq(drafts.id, draftId));
    asked.length = 0;
    await expect(files.readPiece(ctx, draftId, id, 0)).rejects.toMatchObject({ code: "not_found" });
    const again = { piece: 0, contentSha256: createHash("sha256").update("piece 0").digest("hex"), contentBase64: Buffer.from("piece 0").toString("base64") };
    await expect(files.putPiece(ctx, draftId, id, again)).rejects.toMatchObject({ code: "not_found" });
    expect(asked).toEqual([]);
    expect(await w.row(id)).toMatchObject({ filename: "plan.pdf", dekEnc: expect.any(String) });
  });

  it("an erased mailbox ends the files that wait for an Undo, and leaves those of the other mailbox's drafts", async () => {
    const w = await world();
    const foreign = await world();
    const [gone, waiting, other] = [await w.file(w.first), await w.file(w.second), await w.file(w.second)];
    await w.db.delete(drafts).where(eq(drafts.id, (await w.row(waiting))!.draftId));
    const elsewhere = await foreign.file(foreign.first);
    await w.db.transaction((tx) =>
      sweepMailboxData(tx as unknown as LedgerTx, dialect(tx), { accountId: w.accountId, mailboxId: w.first, now: NOW }) as never);
    for (const id of [gone, waiting]) expect(await w.row(id)).toMatchObject({ dekEnc: null, dekKeyVersion: null, filename: "", expiresAt: NOW });
    expect(await w.row(other)).toMatchObject({ filename: "plan.pdf", dekEnc: expect.any(String) });
    expect(await foreign.row(elsewhere)).toMatchObject({ filename: "plan.pdf", dekEnc: expect.any(String) });
  });

  it("a file taken back after the clean-up read its row keeps its pieces", async () => {
    const w = await world();
    const [one, two] = [await w.file(w.first), await w.file(w.first)];
    await w.db.update(draftFiles).set({ expiresAt: later(-2_000) }).where(eq(draftFiles.id, one));
    await w.db.update(draftFiles).set({ expiresAt: later(-1_000) }).where(eq(draftFiles.id, two));
    const removed: string[] = [];
    await sweepDraftFiles(w.db as never, {
      remove: async (paths) => {
        removed.push(...paths);
        if (paths.some((path) => path.includes(one))) {
          await w.db.update(draftFiles).set({ expiresAt: later(DRAFT_FILE_KEEP_MS) }).where(eq(draftFiles.id, two));
        }
        await w.storage.remove(paths);
      },
    }, NOW);
    expect(removed.some((path) => path.includes(one))).toBe(true);
    expect(removed.filter((path) => path.includes(two))).toEqual([]);
    expect(await w.row(two)).toMatchObject({ filename: "plan.pdf", dekEnc: expect.any(String) });
  });

  it("the clean-up keeps the row of a file the store refuses to delete, goes on behind it, and leaves living files alone", async () => {
    const w = await world();
    const [stuck, free, living] = [await w.file(w.first), await w.file(w.first), await w.file(w.first)];
    for (const [id, minutes] of [[stuck, 60], [free, 30]] as const) {
      await w.db.update(draftFiles).set({ expiresAt: later(-minutes * 60_000) }).where(and(eq(draftFiles.accountId, w.accountId), eq(draftFiles.id, id)));
    }
    const refusing = { ...w.storage, remove: async (paths: readonly string[]) => {
      if (paths[0]!.includes(stuck)) throw new Error("the store says no");
      await w.storage.remove(paths);
    } };
    expect(await sweepDraftFiles(w.db as never, refusing, NOW)).toEqual({ cleared: 1, deleted: 1, failed: 1, drained: false });
    expect([await w.row(stuck) !== undefined, await w.row(free) === undefined]).toEqual([true, true]);
    expect(await sweepDraftFiles(w.db as never, w.storage, NOW)).toMatchObject({ deleted: 1, drained: true });
    expect([...w.held.keys()].every((path) => path.includes(living))).toBe(true);
  });

  it("the clean-up gives its turn back while the store hangs, and goes on with the rest the next time", async () => {
    const w = await world();
    for (let i = 0; i < 12; i += 1) {
      await w.db.update(draftFiles).set({ expiresAt: later(-3_600_000) }).where(eq(draftFiles.id, await w.file(w.first)));
    }
    let clock = 0;
    const hanging = { ...w.storage, remove: async () => { clock += 10_000; throw new Error("no answer"); } };
    expect(await sweepDraftFiles(w.db as never, hanging, NOW, { clock: () => clock })).toEqual({ cleared: 0, deleted: 0, failed: 6, drained: false });
    expect(await sweepDraftFiles(w.db as never, w.storage, NOW)).toMatchObject({ deleted: 12, drained: true });
  });

  it("the walk for leftovers of the same store passes over them without a word", async () => {
    const kept = draftFilePiecePath(randomUUID(), randomUUID(), 0);
    const objects = [kept, "stray"].map((objectPath) => ({ objectPath, lastModifiedAt: new Date(0), sizeBytes: 1 }));
    const removed: string[] = [];
    const walked = await reconcileStagingOrphans({
      storage: { ...memory().storage, list: async () => ({ objects, cursor: null }), remove: async (paths) => void removed.push(...paths) },
      ticketsPresent: async () => new Set(), now: NOW,
    });
    expect([walked.unrecognised, walked.complete, removed]).toEqual([1, true, []]);
  });
});

describe("a press that names no set carries the file itself, or is refused", () => {
  const same = createHash("sha256").update("x").digest("hex");
  it.each([
    ["the same content, stated", same, false],
    ["another content under the same name and size", createHash("sha256").update("y").digest("hex"), true],
    ["the same name and size, and nobody says what is in it", null, true],
  ])("%s", async (_what, contentSha256, refused) => {
    const w = await world();
    const id = await w.file(w.first);
    const draftId = (await w.row(id))!.draftId;
    const said = await refuseUncarried(w.db as never, w.accountId, draftId, NOW, () => [{ filename: "plan.pdf", sizeBytes: 14, contentSha256 }]);
    expect(said?.code ?? null).toBe(refused ? "draft_files_unseen" : null);
  });
});
