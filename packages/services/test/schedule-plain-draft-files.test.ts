import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { StaticKeyProvider } from "@trafficflow/core";
import { draftFiles, drafts, mailboxes, scheduledSendFiles } from "@trafficflow/db";
import type { AttachmentStagingStorage } from "@trafficflow/db/cloud";
import { makeTestDb } from "@trafficflow/db/testing";
import {
  attachmentBudgetFor, dbFor, draftFileStore, draftFilesTakenFor, DraftFilesService, DraftsService, ScheduleService,
} from "../src/index.js";
import type { ServiceContext } from "../src/index.js";
import type { DraftFileSource, HeldDraftFile } from "../src/draft-files-of-letter.js";

/**
 * SEND LATER ON A PLAIN HOST TAKES THE FILES THE SERVER HOLDS FOR THE DRAFT: the desktop's own
 * engine keeps a scheduled letter's files plain, and a press that names the draft's files gets
 * them copied into the appointment the way the sealed way does — in the order named, byte for
 * byte, under the same refusals — while the draft keeps its own files when the appointment ends.
 */

const schedules = new ScheduleService();
const draftsSvc = new DraftsService();

const NOW = new Date("2026-08-28T12:00:00.000Z");
const AT = new Date("2026-08-28T18:00:00.000Z");
const iso = (d: Date): string => d.toISOString();
const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

/** A store that holds what it is given. */
function memory(): AttachmentStagingStorage {
  const held = new Map<string, Uint8Array>();
  return {
    signUpload: async () => { throw new Error("no address is ever handed out"); },
    download: async (path) => held.get(path) ?? Promise.reject(new Error("missing")),
    put: async (path, bytes) => void held.set(path, bytes),
    remove: async (paths) => { for (const path of paths) held.delete(path); },
  };
}

async function world(opts: { smtpMaxSizeBytes?: number | null } = {}) {
  const db = await makeTestDb();
  const A = randomUUID();
  const [mb] = await db.insert(mailboxes).values({
    accountId: A, provider: "imap", address: "me@later.test", smtpMaxSizeBytes: opts.smtpMaxSizeBytes ?? null,
  }).returning();
  const ctx: ServiceContext = { db: dbFor(db, A), accountId: A, userId: null, now: () => NOW, requestId: "r" };
  const filesSvc = new DraftFilesService(
    draftFileStore(new StaticKeyProvider({ 1: randomBytes(32) }), memory()), draftFilesTakenFor("all"),
  );
  const letter = async (): Promise<string> => (await draftsSvc.create(ctx, {
    mailboxId: mb!.id, subject: "later", body: "the words", to: [{ name: null, address: "you@example.com" }],
  })).draft.id;
  /** One whole file of a draft, the way a finished upload leaves it. */
  const file = async (draftId: string, content: Buffer, filename = "plan.pdf") => {
    const id = randomUUID();
    await filesSvc.announce(ctx, draftId, {
      id, filename, contentType: "application/pdf", sizeBytes: content.byteLength, contentSha256: sha(content),
    });
    await filesSvc.putPiece(ctx, draftId, id, { piece: 0, contentBase64: content.toString("base64"), contentSha256: sha(content) });
    return { id, contentSha256: sha(content) };
  };
  return { db, ctx, filesSvc, letter, file };
}

describe("send later on a plain host takes the draft's files", () => {
  it("a plain appointment takes the draft's files' exact bytes after the letter's own, and gives the draft back on cancel", async () => {
    const w = await world();
    const draftId = await w.letter();
    const first = await w.file(draftId, Buffer.from("the first plan"));
    const second = await w.file(draftId, Buffer.from("the second plan"), "notes.pdf");
    const rode = { filename: "here.txt", contentType: "text/plain", content: Buffer.from("the words' picture") };
    // The press names the draft's files the other way round than they were made, to show the
    // appointment carries them in the order named, after the letter's own.
    const { draft } = await schedules.schedule(w.ctx, draftId, iso(AT), {
      files: [rode], draftFiles: w.filesSvc, surfaceMaxTotalBytes: null,
    }, undefined, undefined, { named: [second, first], carried: [] });
    expect(draft).toMatchObject({ status: "scheduled", sendFiles: 3 });
    const rows = await w.db.select().from(scheduledSendFiles)
      .where(eq(scheduledSendFiles.draftId, draftId))
      .orderBy(asc(scheduledSendFiles.fileNo), asc(scheduledSendFiles.seq));
    expect(rows.map(({ filename, contentType }) => [filename, contentType])).toEqual([
      ["here.txt", "text/plain"], ["notes.pdf", "application/pdf"], ["plan.pdf", "application/pdf"],
    ]);
    expect(Buffer.from(rows[0]!.rawB64, "base64")).toEqual(rode.content);
    expect(Buffer.from(rows[1]!.rawB64, "base64")).toEqual(Buffer.from("the second plan"));
    expect(Buffer.from(rows[2]!.rawB64, "base64")).toEqual(Buffer.from("the first plan"));
    const [row] = await w.db.select().from(drafts).where(eq(drafts.id, draftId));
    expect(row!.sendFiles).toBe(3);
    // The draft's own files are untouched by the appointment.
    const kept = await w.db.select().from(draftFiles).where(eq(draftFiles.draftId, draftId));
    expect(kept.map((f) => f.filename).sort()).toEqual(["notes.pdf", "plan.pdf"]);
    expect(kept.every((f) => f.dekEnc !== null)).toBe(true);

    // Cancel: the appointment's rows go; the draft comes back with all its files.
    const back = await schedules.cancel(w.ctx, draftId);
    expect(back.draft.status).toBe("draft");
    expect(await w.db.select().from(scheduledSendFiles)).toHaveLength(0);
    const after = await w.db.select().from(draftFiles).where(eq(draftFiles.draftId, draftId));
    expect(after.map((f) => f.id).sort()).toEqual([first.id, second.id].sort());
    expect(after.every((f) => f.dekEnc !== null)).toBe(true);
  });

  it("a file changed while the bytes were read appoints nothing", async () => {
    const w = await world();
    const draftId = await w.letter();
    const ref = await w.file(draftId, Buffer.from("the plan"));
    // The source takes the file off its draft as the bytes are read — another device, mid-press.
    let consulted = 0;
    const taken: DraftFileSource = {
      async read(file: HeldDraftFile) {
        consulted += 1;
        await w.db.delete(draftFiles)
          .where(and(eq(draftFiles.accountId, w.ctx.accountId), eq(draftFiles.id, file.id)));
        return { filename: file.filename, contentType: file.contentType, content: Buffer.from("the plan") };
      },
    };
    await expect(schedules.schedule(w.ctx, draftId, iso(AT), { draftFiles: taken, surfaceMaxTotalBytes: null },
      undefined, undefined, { named: [ref], carried: [] }))
      .rejects.toMatchObject({ httpStatus: 409, code: "draft_files_changed" });
    expect(consulted, "the bytes were asked for before the appointment was refused").toBe(1);
    const [row] = await w.db.select().from(drafts).where(eq(drafts.id, draftId));
    expect(row).toMatchObject({ status: "draft", sendAt: null });
    expect(await w.db.select().from(scheduledSendFiles)).toHaveLength(0);
  });

  it("a mailbox limit that fell while the bytes were read is the one that counts", async () => {
    const w = await world({ smtpMaxSizeBytes: 1_000_000 });
    const draftId = await w.letter();
    const bytes = Buffer.alloc(200_000, 7);
    const ref = await w.file(draftId, bytes);
    const falling: DraftFileSource = {
      async read(file: HeldDraftFile) {
        await w.db.update(mailboxes).set({ smtpMaxSizeBytes: 200_000 });
        return { filename: file.filename, contentType: file.contentType, content: bytes };
      },
    };
    await expect(schedules.schedule(w.ctx, draftId, iso(AT), { draftFiles: falling, surfaceMaxTotalBytes: null }, undefined, undefined, { named: [ref], carried: [] }))
      .rejects.toMatchObject({ httpStatus: 413 });
    expect(await w.db.select().from(scheduledSendFiles)).toHaveLength(0);
  });

  it("the letter's limit counts both, and no byte is read when it is over", async () => {
    const w = await world({ smtpMaxSizeBytes: 1_000_000 });
    const cap = attachmentBudgetFor(1_000_000);
    const draftId = await w.letter();
    const ref = await w.file(draftId, Buffer.alloc(20, 7));
    let reads = 0;
    const counting: DraftFileSource = {
      async read(file: HeldDraftFile) {
        reads += 1;
        return { filename: file.filename, contentType: file.contentType, content: Buffer.alloc(file.sizeBytes, 7) };
      },
    };
    // The letter's own half fits the limit alone; together with the draft's file it is over.
    const over = { filename: "big.bin", contentType: "application/octet-stream", content: Buffer.alloc(cap - 10, 1) };
    await expect(schedules.schedule(w.ctx, draftId, iso(AT), { files: [over], draftFiles: counting, surfaceMaxTotalBytes: null },
      undefined, undefined, { named: [ref], carried: [] }))
      .rejects.toMatchObject({
        httpStatus: 413, code: "payload_too_large",
        message: `attachments total ${cap + 10} bytes; the limit is ${cap}`,
      });
    expect(reads, "no byte is read when the limit is over").toBe(0);
    const [row] = await w.db.select().from(drafts).where(eq(drafts.id, draftId));
    expect(row).toMatchObject({ status: "draft", sendFiles: 0 });
    expect(await w.db.select().from(scheduledSendFiles)).toHaveLength(0);
    // Under it, both count as one letter and the appointment is made.
    const within = { filename: "big.bin", contentType: "application/octet-stream", content: Buffer.alloc(cap - 40, 2) };
    const { draft } = await schedules.schedule(w.ctx, draftId, iso(AT), { files: [within], draftFiles: counting, surfaceMaxTotalBytes: null },
      undefined, undefined, { named: [ref], carried: [] });
    expect(draft).toMatchObject({ status: "scheduled", sendFiles: 2 });
    expect(reads).toBe(1);
  });

  it("a press that names no file while there is one, and one that names one that is gone, are refused", async () => {
    const w = await world();
    const draftId = await w.letter();
    const ref = await w.file(draftId, Buffer.from("the plan"));
    await expect(schedules.schedule(w.ctx, draftId, iso(AT), { draftFiles: w.filesSvc, surfaceMaxTotalBytes: null },
      undefined, undefined, { named: [], carried: [] }))
      .rejects.toMatchObject({ httpStatus: 409, code: "draft_files_changed" });
    await w.filesSvc.remove(w.ctx, draftId, ref.id);
    await expect(schedules.schedule(w.ctx, draftId, iso(AT), { draftFiles: w.filesSvc, surfaceMaxTotalBytes: null },
      undefined, undefined, { named: [ref], carried: [] }))
      .rejects.toMatchObject({ httpStatus: 409, code: "draft_files_changed" });
    const [row] = await w.db.select().from(drafts).where(eq(drafts.id, draftId));
    expect(row).toMatchObject({ status: "draft", sendAt: null });
    expect(await w.db.select().from(scheduledSendFiles)).toHaveLength(0);
  });

  it("the same press twice answers with the first appointment, also when its files changed since", async () => {
    const w = await world();
    const draftId = await w.letter();
    const ref = await w.file(draftId, Buffer.from("the plan"));
    const press = { draftFiles: w.filesSvc, surfaceMaxTotalBytes: null };
    const first = await schedules.schedule(w.ctx, draftId, iso(AT), press, undefined, "press one", { named: [ref], carried: [] });
    expect(first.draft.status).toBe("scheduled");
    const [keyed] = await w.db.select({ sendKey: drafts.sendKey }).from(drafts).where(eq(drafts.id, draftId));
    // The draft's file changes on another device after the appointment stands.
    await w.db.update(draftFiles).set({ contentSha256: sha(randomBytes(32)) }).where(eq(draftFiles.id, ref.id));
    const second = await schedules.schedule(w.ctx, draftId, iso(AT), press, undefined, "press one", { named: [ref], carried: [] });
    expect(second.draft.status).toBe("scheduled");
    expect(second.draft.sendAt).toBe(iso(AT));
    expect(second.seq).toBe(first.seq);
    const [still] = await w.db.select({ sendKey: drafts.sendKey, sendFiles: drafts.sendFiles }).from(drafts).where(eq(drafts.id, draftId));
    expect(still!.sendKey, "a second appointment would mint a fresh key").toBe(keyed!.sendKey);
    expect(still!.sendFiles).toBe(1);
  });

  it("a host without a store for them refuses", async () => {
    const w = await world();
    const draftId = await w.letter();
    const ref = await w.file(draftId, Buffer.from("the plan"));
    // The press names the draft's files; this host keeps no store to read them from.
    await expect(schedules.schedule(w.ctx, draftId, iso(AT), { surfaceMaxTotalBytes: null },
      undefined, undefined, { named: [ref], carried: [] }))
      .rejects.toMatchObject({ httpStatus: 400, code: "validation_failed", message: "this server keeps no files of drafts" });
    const [row] = await w.db.select().from(drafts).where(eq(drafts.id, draftId));
    expect(row).toMatchObject({ status: "draft", sendAt: null });
    expect(await w.db.select().from(scheduledSendFiles)).toHaveLength(0);
  });
});