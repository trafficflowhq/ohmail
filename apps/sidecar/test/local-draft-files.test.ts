import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { mkdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { DraftFileAnswer, DraftFileDTO, DraftFilePieceDTO } from "@ohmail/wire";
import type { OutboundMessage } from "@trafficflow/core";
import type { ChangeBatch, ImapCapabilities, ImapConfig, MailboxAdapter } from "@trafficflow/core/adapters/imap";
import type { LeaseIo } from "@trafficflow/core/adapters/organizer-lease";
import { DRAFT_FILE_PIECE_BYTES, draftFiles, drafts } from "@trafficflow/db";
import { DRAFT_FILES_DIR, draftFilesHere } from "../src/draft-files-here.js";
import { createSidecar, type Sidecar } from "../src/engine.js";
import { deleteMailboxRows } from "../src/local-mirror.js";
import { PGLITE_STANDUP_BUDGET_MS } from "./pglite-budget.js";
import { freshDataDir } from "./_datadir.js";

vi.setConfig({ testTimeout: PGLITE_STANDUP_BUDGET_MS });

/** THE FILES OF A DRAFT ON A COMPUTER WITH AN ENGINE OF ITS OWN: the service of a server, over a folder beside the store. */
const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const lease: LeaseIo = {
  async ensureMetaFolder() {},
  async listClaims() { return []; },
  async appendClaim() {},
  async removeClaims() {},
  uidValidity: () => 1,
};
const quiet = (sent: OutboundMessage[]) => (_cfg: ImapConfig) => ({
  leaseIo: () => lease,
  async connect() {},
  async close() {},
  async capabilities(): Promise<ImapCapabilities> {
    return { move: true, uidplus: true, condstore: true, qresync: false, idle: true, specialUse: true, sentFolder: null };
  },
  async ensureFolders() {},
  async changesSince(): Promise<ChangeBatch> {
    return { creates: [], moves: [], flagChanges: [], deletes: [], newCursor: { folders: {} } };
  },
  async move(l: unknown) { return l; },
  async setFlags() {},
  async scanSentRecipients() { return []; },
  async watch() { return async () => {}; },
  async send(message: OutboundMessage, options?: { beforeRelease?: () => Promise<void> }) {
    await options?.beforeRelease?.();
    sent.push(message);
    return { providerMessageId: message.messageId!, sentLocator: null };
  },
  async fetchPart() { throw new Error("this mailbox cannot fetchPart"); },
}) as unknown as MailboxAdapter & { leaseIo(): LeaseIo };

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

async function computer(o: { files?: boolean; key?: boolean; dataDir?: string; closed?: boolean } = {}) {
  const dataDir = o.dataDir ?? await freshDataDir("ohmail-draft-files-");
  const clock = { at: Date.now() };
  const sent: OutboundMessage[] = [];
  const here = draftFilesHere(dataDir, o.closed !== true);
  const sidecar: Sidecar = await createSidecar({
    dataDir,
    imap: { host: "imap.invalid", port: 993, secure: true, auth: { user: "writer@people.test", pass: "pw" } },
    address: "writer@people.test", pollIntervalMs: 60 * 60 * 1000, leaseStaleAfterMs: 60_000, adapterFactory: quiet(sent), log: () => {},
    now: () => new Date(clock.at),
    ...(o.key === false ? {} : { keks: { 1: KEK } }),
    ...(o.files === false ? {} : { draftFiles: here }),
  } as Parameters<typeof createSidecar>[0]);
  const stop = async () => { await sidecar.stop(); };
  cleanups.push(async () => { await stop().catch(() => undefined); rmSync(dataDir, { recursive: true, force: true }); });
  const call = async <T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const res = await sidecar.handle(new Request(`http://sidecar${path}`, {
      method,
      headers: { authorization: `Bearer ${sidecar.sessionToken}`, "idempotency-key": randomUUID(), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
    const text = await res.text();
    return { status: res.status, body: (text === "" ? null : JSON.parse(text)) as T };
  };
  const mailboxId = sidecar.world.mailboxId;
  const draft = async (): Promise<string> => (await sidecar.db.insert(drafts).values({
    accountId: sidecar.world.accountId, mailboxId, subject: "plans", body: "words",
  } as never).returning({ id: drafts.id }))[0]!.id;
  /** One whole file, handed over as an app does. */
  const give = async (draftId: string, bytes: Uint8Array): Promise<DraftFileDTO> => {
    const id = randomUUID();
    const told = await call<DraftFileAnswer>("POST", `/drafts/${draftId}/files`, {
      id, filename: "plan.pdf", contentType: "application/pdf", sizeBytes: bytes.byteLength, contentSha256: sha(bytes),
    });
    expect(told.status).toBe(201);
    let file = told.body.file;
    for (let piece = 0; piece < file.pieces; piece += 1) {
      const part = bytes.subarray(piece * told.body.pieceBytes, (piece + 1) * told.body.pieceBytes);
      const taken = await call<DraftFileDTO>("POST", `/drafts/${draftId}/files/${id}/pieces`, {
        piece, contentBase64: Buffer.from(part).toString("base64"), contentSha256: sha(part),
      });
      expect(taken.status).toBe(200);
      file = taken.body;
    }
    return file;
  };
  const folder = join(dataDir, DRAFT_FILES_DIR);
  const onDisk = (): string[] => (existsSync(folder) ? readdirSync(folder, { recursive: true, encoding: "utf8" }) : [])
    .map((name) => join(folder, name)).filter((path) => statSync(path).isFile());
  /** Two of the hourly clean-ups, the second beyond the time a piece may still be on its way. */
  const cleaned = async () => {
    for (let i = 0; i < 2; i += 1) {
      clock.at += 60 * 60 * 1000;
      await here.sweep(sidecar.db as never, new Date(clock.at), (err) => { throw err; });
    }
  };
  return { sidecar, sent, dataDir, call, draft, give, onDisk, cleaned, mailboxId, stop };
}
const KEK = randomBytes(32);

describe("this computer keeps the files of its drafts", () => {
  it("a file comes back the same after a restart, and only sealed bytes lie on the disk", async () => {
    const c = await computer();
    expect((await c.call<{ features: { draftFiles?: boolean } }>("GET", "/hello")).body.features.draftFiles).toBe(true);
    const words = Buffer.from("the plan for the house ".repeat(60_000));
    const draftId = await c.draft();
    const file = await c.give(draftId, words);
    expect([file.ready, file.pieces > 1, c.onDisk().length]).toEqual([true, true, file.pieces]);
    for (const path of c.onDisk()) expect(readFileSync(path).includes("the plan for")).toBe(false);
    await c.stop();

    const again = await computer({ dataDir: c.dataDir });
    const parts: Buffer[] = [];
    for (let piece = 0; piece < file.pieces; piece += 1) {
      const got = await again.call<DraftFilePieceDTO>("GET", `/drafts/${draftId}/files/${file.id}?piece=${piece}`);
      parts.push(Buffer.from(got.body.contentBase64, "base64"));
    }
    expect(sha(Buffer.concat(parts))).toBe(sha(words));
  });

  it("they end with the file, with the draft and with nothing else", async () => {
    const c = await computer();
    const [kept, thrown] = [await c.draft(), await c.draft()];
    const [stays, taken] = [await c.give(kept, randomBytes(30)), await c.give(kept, randomBytes(30))];
    await c.give(thrown, randomBytes(30));
    expect(c.onDisk()).toHaveLength(3);
    expect((await c.call("DELETE", `/drafts/${kept}/files/${taken.id}`)).status).toBe(204);
    expect((await c.call("DELETE", `/drafts/${thrown}`)).status).toBeLessThan(300);
    await c.cleaned();
    expect(c.onDisk().map((path) => path.includes(stays.id))).toEqual([true]);
    expect((await c.sidecar.db.select({ id: draftFiles.id }).from(draftFiles)).map((r) => r.id)).toEqual([stays.id]);
  });

  it("a removed mailbox: an unsent letter keeps its file, a sent one leaves no byte behind", async () => {
    const c = await computer();
    const [unsent, sent] = [await c.draft(), await c.draft()];
    const [stays] = [await c.give(unsent, randomBytes(30)), await c.give(sent, randomBytes(30))];
    await c.sidecar.db.update(drafts).set({ status: "sent" } as never).where(eq(drafts.id, sent));
    await deleteMailboxRows(c.sidecar.db as never, c.mailboxId, { unsentDrafts: "keep" });
    await c.cleaned();
    expect(c.onDisk().map((path) => path.includes(stays.id))).toEqual([true]);
  });

  it("a file that waits for the Undo of a discarded letter is there after a restart, and ends with a removed mailbox", async () => {
    const c = await computer();
    const [draftId, bytes] = [await c.draft(), randomBytes(DRAFT_FILE_PIECE_BYTES + 30)];
    const file = await c.give(draftId, bytes);
    const discard = async (id: string, fileId: string) => {
      const { contentRevision } = (await c.call<{ contentRevision: string }>("GET", `/drafts/${id}`)).body;
      const saw = sha(Buffer.from(JSON.stringify([fileId])));
      return (await c.call("DELETE", `/drafts/${id}/conditional?ifContentRevision=${contentRevision}&undoFiles=${saw}`)).status;
    };
    expect(await discard(draftId, file.id)).toBe(204);
    const paths = c.onDisk();
    expect(paths).toHaveLength(2);
    await c.stop();

    const later = await computer({ dataDir: c.dataDir });
    const back = await later.call<{ id: string; files?: { id: string }[] }>("POST", "/drafts", { mailboxId: later.mailboxId, subject: "s", body: "b", to: [], filesOf: draftId });
    expect(back.body.files?.map((f) => f.id)).toEqual([file.id]);
    expect(later.onDisk()).toEqual(paths);

    const [unsent, waits] = [await later.draft(), await later.draft()];
    const [stays, goes] = [await later.give(unsent, randomBytes(30)), await later.give(waits, randomBytes(30))];
    const { contentRevision } = (await later.call<{ contentRevision: string }>("GET", `/drafts/${waits}`)).body;
    await later.call("DELETE", `/drafts/${waits}/conditional?ifContentRevision=${contentRevision}&undoFiles=${sha(Buffer.from(JSON.stringify([goes.id])))}`);
    await deleteMailboxRows(later.sidecar.db as never, later.mailboxId, { unsentDrafts: "keep" });
    const [row] = await later.sidecar.db.select().from(draftFiles).where(eq(draftFiles.id, goes.id));
    expect(row).toMatchObject({ filename: "", dekEnc: null });
    await later.cleaned();
    expect(later.onDisk().some((path) => path.includes(goes.id))).toBe(false);
    expect(later.onDisk().some((path) => path.includes(stays.id))).toBe(true);
  });

  it("closed: no new file is taken, and what is here is still named, read, taken off and cleaned up", async () => {
    const c = await computer();
    const draftId = await c.draft();
    const bytes = randomBytes(30);
    const [stays, goes] = [await c.give(draftId, bytes), await c.give(draftId, randomBytes(30))];
    await c.stop();

    const closed = await computer({ dataDir: c.dataDir, closed: true });
    expect((await closed.call<{ features: { draftFiles?: boolean } }>("GET", "/hello")).body.features.draftFiles).toBe(true);
    const told = await closed.call<{ error: { code: string } }>("POST", `/drafts/${draftId}/files`, {
      id: randomUUID(), filename: "a", contentType: "text/plain", sizeBytes: 3, contentSha256: sha(randomBytes(3)),
    });
    expect([told.status, told.body.error.code]).toEqual([404, "draft_files_off"]);
    expect((await closed.call<{ files?: { id: string }[] }>("GET", `/drafts/${draftId}`)).body.files?.map((f) => f.id).sort()).toEqual([stays.id, goes.id].sort());
    expect((await closed.call<DraftFilePieceDTO>("GET", `/drafts/${draftId}/files/${stays.id}?piece=0`)).status).toBe(200);
    expect((await closed.call("DELETE", `/drafts/${draftId}/files/${goes.id}`)).status).toBe(204);
    await closed.cleaned();
    expect(closed.onDisk().map((path) => path.includes(stays.id))).toEqual([true]);

    await closed.stop();
    const again = await computer({ dataDir: c.dataDir, closed: true });
    const back = await again.call<{ files: DraftFileDTO[] }>("GET", `/drafts/${draftId}`);
    expect(back.body.files.map(file => file.id)).toEqual([stays.id]);
    expect((await again.call("PUT", `/drafts/${draftId}`, { to: [{ name: null, address: "you@people.test" }] })).status).toBe(200);
    const { id, contentSha256 } = back.body.files[0]!;
    expect(await again.call("POST", `/drafts/${draftId}/send`, {
      ifContentRevision: { files: [{ id, contentSha256 }] },
    })).toMatchObject({ status: 200, body: { status: "sent" } });
    expect(again.sent.map(message => message.attachments?.map(file => [file.filename, sha(file.content)]))).toEqual([[["plan.pdf", sha(bytes)]]]);
  });

  it.each([
    ["not turned on", { files: false }],
    ["with no key that outlives the launch", { key: false }],
  ])("%s: nothing is offered and nothing is taken", async (_when, o) => {
    const c = await computer(o);
    expect((await c.call<{ features: { draftFiles?: boolean } }>("GET", "/hello")).body.features.draftFiles).toBeUndefined();
    const draftId = await c.draft();
    const bytes = randomBytes(3);
    const told = await c.call("POST", `/drafts/${draftId}/files`, {
      id: randomUUID(), filename: "a", contentType: "text/plain", sizeBytes: 3, contentSha256: sha(bytes),
    });
    expect([told.status, c.onDisk()]).toEqual([404, []]);
  });
});

describe("pieces no row knows any more", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;

  /** The folder one file's pieces lie in. */
  const fileDir = (c: Awaited<ReturnType<typeof computer>>, id: string): string =>
    join(c.dataDir, DRAFT_FILES_DIR, "kept", c.sidecar.world.accountId, id);

  /** One clean-up at a chosen moment, collecting what it could not do. */
  const sweep = async (c: Awaited<ReturnType<typeof computer>>, at: number): Promise<{ count: number; errors: unknown[] }> => {
    const errors: unknown[] = [];
    const count = await draftFilesHere(c.dataDir).sweep(c.sidecar.db as never, new Date(at), (err) => { errors.push(err); });
    return { count, errors };
  };

  it("pieces whose row is gone go after a day, not before", async () => {
    const c = await computer();
    const file = await c.give(await c.draft(), randomBytes(30));
    await c.sidecar.db.delete(draftFiles).where(eq(draftFiles.id, file.id));
    const at = Date.now();
    await utimes(fileDir(c, file.id), new Date(at), new Date(at));
    const before = await sweep(c, at + 23 * 60 * 60 * 1000);
    expect([before.count, before.errors, c.onDisk()]).toEqual([0, [], [expect.any(String)]]);
    const after = await sweep(c, at + 25 * 60 * 60 * 1000);
    expect([after.count, after.errors]).toEqual([1, []]);
    expect(c.onDisk()).toEqual([]);
    expect(existsSync(fileDir(c, file.id))).toBe(false);
    expect(existsSync(join(c.dataDir, DRAFT_FILES_DIR, "kept", c.sidecar.world.accountId))).toBe(false);
  });

  it("a file that has a row stays, however old its folder is", async () => {
    const c = await computer();
    const file = await c.give(await c.draft(), randomBytes(30));
    await utimes(fileDir(c, file.id), new Date(Date.now() - 3 * DAY_MS), new Date(Date.now() - 3 * DAY_MS));
    const swept = await sweep(c, Date.now());
    expect(swept.count).toBe(0);
    expect(c.onDisk()).toHaveLength(1);
  });

  it("names that are not ours are left alone", async () => {
    const c = await computer();
    const file = await c.give(await c.draft(), randomBytes(30));
    await c.sidecar.db.delete(draftFiles).where(eq(draftFiles.id, file.id));
    const root = join(c.dataDir, DRAFT_FILES_DIR);
    const notes = join(root, "kept", "notes");
    await mkdir(notes, { recursive: true });
    await writeFile(join(notes, "a.txt"), "not a file folder");
    await writeFile(join(root, "kept", c.sidecar.world.accountId, "readme.txt"), "not a piece");
    const at = Date.now() - 3 * DAY_MS;
    await utimes(fileDir(c, file.id), new Date(at), new Date(at));
    await utimes(notes, new Date(at), new Date(at));
    const swept = await sweep(c, Date.now());
    expect([swept.count, swept.errors]).toEqual([1, []]);
    expect(readFileSync(join(notes, "a.txt"), "utf8")).toBe("not a file folder");
    expect(readFileSync(join(root, "kept", c.sidecar.world.accountId, "readme.txt"), "utf8")).toBe("not a piece");
    expect(c.onDisk().map((path) => path.endsWith(".txt")).sort()).toEqual([true, true]);
  });

  it("one that cannot be removed is told and the others go", async () => {
    const c = await computer();
    const draftId = await c.draft();
    const [one, two] = [await c.give(draftId, randomBytes(30)), await c.give(draftId, randomBytes(30))];
    for (const file of [one, two]) await c.sidecar.db.delete(draftFiles).where(eq(draftFiles.id, file.id));
    const at = Date.now() - 3 * DAY_MS;
    // A folder stands where a piece should be, so that piece cannot be unlinked.
    const blocked = join(fileDir(c, one.id), "0");
    rmSync(blocked);
    mkdirSync(blocked);
    await utimes(fileDir(c, one.id), new Date(at), new Date(at));
    await utimes(fileDir(c, two.id), new Date(at), new Date(at));
    const swept = await sweep(c, Date.now());
    expect(swept.errors).toHaveLength(1);
    expect(swept.count).toBe(1);
    expect(existsSync(blocked)).toBe(true);
    expect(existsSync(fileDir(c, two.id))).toBe(false);
  });
});
