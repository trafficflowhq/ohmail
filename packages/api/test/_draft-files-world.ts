import { createHash, randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect } from "vitest";
import { apiRoutes, createApp, type ApiDeps } from "@trafficflow/api";
import { StaticKeyProvider, type OpenSendAdapter } from "@trafficflow/core";
import { DRAFT_FILE_PIECE_BYTES, draftFiles, mailboxes } from "@trafficflow/db";
import type { AttachmentStagingStorage } from "@trafficflow/db/cloud";
import { DRAFT_FILE_LIMITS, DraftFilesService, draftFilesTakenFor, draftFileStore, keepScheduledFilesSealed, scheduledFileSealer } from "@trafficflow/services";
import { makeDeps, req, seedSession } from "./helpers.js";

/** A server that keeps the files of drafts, the people on it, and the store behind it, for the tests of its doors. */
export const DAY = 24 * 60 * 60 * 1000;
const app = createApp(apiRoutes);
export const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

export async function world(opts: { takes?: string; sendAdapter?: OpenSendAdapter; surfaceMaxTotalBytes?: number; limits?: Partial<typeof DRAFT_FILE_LIMITS>; smtpMaxSizeBytes?: number } = {}) {
  const { db, deps: base, clock } = await makeDeps(new Date(), {}, opts.sendAdapter ? { sendAdapter: opts.sendAdapter } : {});
  const held = new Map<string, Uint8Array>();
  let beforeCount: () => Promise<void> = async () => {};
  let missing: number | null = null;
  const storage: AttachmentStagingStorage = {
    signUpload: async () => { throw new Error("no address is ever handed out"); },
    download: async (path) => held.get(path) ?? Promise.reject(Object.assign(new Error("no answer"), missing === null ? {} : { status: missing })),
    put: async (path, bytes) => { held.set(path, bytes); await beforeCount(); },
    remove: async (paths) => { for (const path of paths) held.delete(path); },
  };
  const keys = new StaticKeyProvider({ 1: randomBytes(32) });
  const files = new DraftFilesService(
    draftFileStore(keys, storage), draftFilesTakenFor(opts.takes ?? "all"), { ...DRAFT_FILE_LIMITS, ...opts.limits },
  );
  const deps = { ...base, services: { ...base.services!, draftFiles: files, scheduledFiles: keepScheduledFilesSealed(keys), ...(opts.surfaceMaxTotalBytes ? { sendSurfaceMaxTotalBytes: opts.surfaceMaxTotalBytes } : {}) } } as ApiDeps;
  const person = async () => {
    const s = await seedSession(db, { now: clock.now(), lastTwofaAt: clock.now(), accessExpiresAt: new Date(clock.now().getTime() + 400 * DAY) });
    const [box] = await db.insert(mailboxes).values({
      accountId: s.accountId, provider: "imap", address: `${randomUUID()}@people.test`, smtpMaxSizeBytes: opts.smtpMaxSizeBytes ?? null,
    }).returning();
    const call = async (method: string, path: string, body?: unknown, d: ApiDeps = deps, headers: Record<string, string> = {}) => {
      const res = await app.handle(req(method, path, { bearer: s.token, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), { ...d, session: null, idempotency: null });
      const text = await res.text();
      return { status: res.status, seq: res.headers.get("x-sync-seq"), body: text ? JSON.parse(text) : null };
    };
    const draft = async (): Promise<string> => (await call("POST", "/drafts", { mailboxId: box!.id, subject: "s", body: "b", to: [] })).body.id;
    const announce = (draftId: string, id: string, bytes: Uint8Array | number, name = "plan.pdf") => call("POST", `/drafts/${draftId}/files`, {
      id, filename: name, contentType: "application/pdf", sizeBytes: typeof bytes === "number" ? bytes : bytes.byteLength,
      contentSha256: typeof bytes === "number" ? "ab".repeat(32) : sha(bytes),
    });
    const piece = (draftId: string, id: string, bytes: Uint8Array, n: number) => {
      const part = bytes.subarray(n * DRAFT_FILE_PIECE_BYTES, (n + 1) * DRAFT_FILE_PIECE_BYTES);
      return call("POST", `/drafts/${draftId}/files/${id}/pieces`, { piece: n, contentBase64: Buffer.from(part).toString("base64"), contentSha256: sha(part) });
    };
    /** A small whole file. */
    const whole = async (draftId: string, bytes: Uint8Array = randomBytes(10)): Promise<string> => {
      const id = randomUUID();
      expect((await announce(draftId, id, bytes)).status).toBe(201);
      expect((await piece(draftId, id, bytes, 0)).body.ready).toBe(true);
      return id;
    };
    const named = async (draftId: string): Promise<string[]> => ((await call("GET", `/drafts/${draftId}`)).body.files ?? []).map((f: { id: string }) => f.id);
    /** The draft's files as a press states them: each one's id and checksum, in the draft's order. */
    const seen = async (draftId: string): Promise<Array<{ id: string; contentSha256: string }>> =>
      ((await call("GET", `/drafts/${draftId}`)).body.files ?? []).map((f: { id: string; contentSha256: string }) => ({ id: f.id, contentSha256: f.contentSha256 }));
    return { ...s, mailboxId: box!.id, call, draft, announce, piece, whole, named, seen };
  };
  const row = async (id: string) => (await db.select().from(draftFiles).where(eq(draftFiles.id, id)))[0]!;
  return { openScheduled: scheduledFileSealer(keys).open,
    /** What the store answers for an object it does not have: a status, or no answer at all. */
    missing: (status: number | null) => { missing = status; }, db, deps, clock, held, storage, person, row, onStored: (f: () => Promise<void>) => { beforeCount = f; } };
}
