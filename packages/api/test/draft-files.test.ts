import { DRAFT_FILES_NEVER_MAX } from "../../services/src/draft-files-service.js";
import { randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { ApiDeps } from "@trafficflow/api";
import { localRoutes } from "@trafficflow/api/local";
import { DRAFT_FILE_KEEP_MS, DRAFT_FILE_PIECE_BYTES, draftFilePiecePath, draftFiles, drafts, type LedgerTx } from "@trafficflow/db";
import { DRAFT_FILE_GRACE_MS, sweepDraftFiles } from "@trafficflow/db/cloud";
import { dialect } from "@trafficflow/db/dialect";
import { attachmentBudgetFor, draftFilesTakenFor, SEND_UNMEASURED_MESSAGE_BYTES } from "@trafficflow/services";
import { sweepMailboxData } from "../../services/src/mailbox-erasure.js";
import { DAY, sha, world } from "./_draft-files-world.js";

/** THE FILES OF A DRAFT, THROUGH THE DOORS: put there by one device, read by another, gone with their draft. */
describe("a file attached on one device", () => {
  it("is announced, comes in pieces in their order, and is read whole on the next, while the letter's own version stands still", async () => {
    const w = await world();
    const p = await w.person();
    const draftId = await p.draft();
    const before = (await p.call("GET", `/drafts/${draftId}`)).body;
    const [id, bytes] = [randomUUID(), randomBytes(DRAFT_FILE_PIECE_BYTES + 5)];

    const first = await p.announce(draftId, id, bytes);
    expect(first).toMatchObject({ status: 201, seq: expect.any(String), body: { pieceBytes: DRAFT_FILE_PIECE_BYTES, file: { pieces: 2, received: 0, ready: false } } });
    expect(await p.piece(draftId, id, bytes, 1)).toMatchObject({ status: 409, body: { error: { code: "draft_file_piece_early", details: { received: 0 } } } });
    const cut = await p.call("POST", `/drafts/${draftId}/files/${id}/pieces`, { piece: 0, contentBase64: "AAAA", contentSha256: sha(Buffer.from("AAAA", "base64")) });
    expect(cut.status).toBe(400);
    expect(await p.piece(draftId, id, bytes, 0)).toMatchObject({ status: 200, seq: null, body: { received: 1 } });
    // The answer was lost: the piece again, and the same announce, both say what is there.
    expect(await p.piece(draftId, id, bytes, 0)).toMatchObject({ status: 200, body: { received: 1 } });
    expect(await p.announce(draftId, id, bytes)).toMatchObject({ status: 200, seq: null, body: { file: { received: 1 } } });
    expect((await p.call("GET", `/drafts/${draftId}/files/${id}?piece=0`)).status).toBe(409);
    // However a device writes the id, the piece lies where the clean-up will look for it.
    expect(await p.piece(draftId, id.toUpperCase(), bytes, 1)).toMatchObject({ status: 200, seq: expect.any(String), body: { received: 2, ready: true } });
    expect([...w.held.keys()]).toEqual([0, 1].map((n) => draftFilePiecePath(p.accountId, id, n)));

    const after = (await p.call("GET", `/drafts/${draftId}`)).body;
    expect(after.files).toEqual([expect.objectContaining({ id, filename: "plan.pdf", ready: true, contentSha256: sha(bytes) })]);
    expect([after.contentRevision, after.updatedAt]).toEqual([before.contentRevision, before.updatedAt]);
    // Both roads to a device: the changes since, and the account from the start.
    for (const road of ["/sync", "/sync/snapshot"]) {
      const page = (await p.call("GET", road)).body;
      const rows = (Array.isArray(page.changes) ? page.changes : Object.values(page.changes).flat()) as { id: string; entity?: { files?: unknown } }[];
      const last = rows.filter((c) => c.id === draftId).at(-1);
      expect(last?.entity?.files, road).toEqual(after.files);
    }
    const read = await Promise.all([0, 1].map((n) => p.call("GET", `/drafts/${draftId}/files/${id}?piece=${n}`)));
    expect(Buffer.concat(read.map((r) => Buffer.from(r.body.contentBase64, "base64"))).equals(bytes)).toBe(true);

    expect(await p.call("DELETE", `/drafts/${draftId}/files/${id}`)).toMatchObject({ status: 204, seq: expect.any(String) });
    expect(await p.call("DELETE", `/drafts/${draftId}/files/${id}`)).toMatchObject({ status: 204, seq: null });
    expect(await p.named(draftId)).toEqual([]);
    expect(await p.announce(draftId, id, bytes)).toMatchObject({ status: 409, body: { error: { code: "draft_file_gone" } } });
    expect(await p.call("GET", `/drafts/${draftId}/files/${id}?piece=0`)).toMatchObject({ status: 409 });
  });

  it("answers another account, and another draft of the same account, as if there were no such file", async () => {
    const w = await world();
    const [mine, theirs] = [await w.person(), await w.person()];
    const [draftId, other, foreign] = [await mine.draft(), await mine.draft(), await theirs.draft()];
    const bytes = randomBytes(10);
    const id = await mine.whole(draftId, bytes);
    // On a draft of one's own an unknown id is ended for one's own account, as every id nobody knows: that says nothing about anybody's file.
    for (const [who, at, off] of [[theirs, draftId, 404], [theirs, foreign, 204], [mine, other, 404]] as const) {
      const answers = [
        await who.piece(at, id, bytes, 0), await who.call("GET", `/drafts/${at}/files/${id}?piece=0`), await who.call("DELETE", `/drafts/${at}/files/${id}`),
      ];
      expect(answers.map((r) => r.status), at).toEqual([404, 404, off]);
    }
    expect((await theirs.announce(draftId, randomUUID(), bytes)).status).toBe(404);
    expect((await mine.announce(other, id, bytes)).status).toBe(409);
    expect(await mine.named(draftId)).toEqual([id]);
    expect((await mine.call("GET", `/drafts/${draftId}/files/${id}?piece=0`)).status).toBe(200);
  });

  it("may not change while its letter is under way or has an appointment", async () => {
    const w = await world();
    const p = await w.person();
    const draftId = await p.draft();
    const [id, bytes] = [await p.whole(draftId), randomBytes(10)];
    for (const state of [{ status: "sending", sendKey: null }, { status: "scheduled", sendKey: "k" }, { status: "draft", sendKey: "k" }]) {
      await w.db.update(drafts).set(state).where(eq(drafts.id, draftId));
      expect((await p.announce(draftId, randomUUID(), bytes)).status, state.status).toBe(409);
      expect((await p.call("DELETE", `/drafts/${draftId}/files/${id}`)).status, state.status).toBe(409);
      expect((await p.call("GET", `/drafts/${draftId}/files/${id}?piece=0`)).status, state.status).toBe(200);
    }
  });
});

describe("the switch and the limits", () => {
  it("takes files of the accounts it names, says one 404 to the rest, and keeps none on a device's own engine", async () => {
    const w = await world({ takes: randomUUID() });
    const p = await w.person();
    const draftId = await p.draft();
    expect(await p.announce(draftId, randomUUID(), 1)).toMatchObject({ status: 404, body: { error: { code: "draft_files_off" } } });
    const none = { ...w.deps, services: { ...w.deps.services!, draftFiles: undefined } } as ApiDeps;
    expect(await p.call("GET", `/drafts/${draftId}/files/${randomUUID()}?piece=0`, undefined, none)).toMatchObject({ status: 404 });
    expect(localRoutes.filter((r) => /^\/drafts\/:id\/files/.test(r.pattern))).toEqual([]);
    expect(draftFilesTakenFor("")(p.accountId)).toBe(false);
    expect(draftFilesTakenFor(` ${p.accountId.toUpperCase()} ,`)(p.accountId)).toBe(true);
    expect(draftFilesTakenFor("closed")(p.accountId)).toBe(false);
    for (const wrong of ["everybody", `closed,${p.accountId}`]) expect(() => draftFilesTakenFor(wrong)).toThrow("OHMAIL_DRAFT_FILES");
  });

  it("holds a letter to what its mailbox takes, and an account to what it keeps and to what it drops", async () => {
    const letter = attachmentBudgetFor(SEND_UNMEASURED_MESSAGE_BYTES);
    const w = await world({ limits: { accountBytes: letter + 100, endedBytes: letter + 150 } });
    const p = await w.person();
    const [one, two] = [await p.draft(), await p.draft()];
    const big = randomUUID();
    expect((await p.announce(one, big, letter)).status).toBe(201);
    expect((await p.announce(one, randomUUID(), 1)).status).toBe(413);
    expect(await p.announce(two, randomUUID(), 101)).toMatchObject({ status: 409, body: { error: { code: "draft_files_full" } } });
    expect((await p.announce(two, randomUUID(), 100)).status).toBe(201);
    // Removed, its room is free at once; what it wrote still counts until the clean-up has taken it.
    await p.call("DELETE", `/drafts/${one}/files/${big}`);
    expect((await p.announce(one, randomUUID(), 151)).status).toBe(409);
    expect((await p.announce(one, randomUUID(), 150)).status).toBe(201);
  });
});

describe("the end of the files of a draft", () => {
  it("a save keeps them for their full time again, and a discard ends them", async () => {
    const w = await world();
    const p = await w.person();
    const draftId = await p.draft();
    const id = await p.whole(draftId);
    const first = (await w.row(id)).expiresAt.getTime();
    w.clock.advance(DAY / 2);
    await p.call("PUT", `/drafts/${draftId}`, { subject: "half a day later" });
    expect((await w.row(id)).expiresAt.getTime(), "less than a day is not written").toBe(first);
    w.clock.advance(3 * DAY);
    await p.call("PUT", `/drafts/${draftId}`, { subject: "days later" });
    expect((await w.row(id)).expiresAt.getTime()).toBe(w.clock.now().getTime() + DRAFT_FILE_KEEP_MS);
    expect((await p.call("DELETE", `/drafts/${draftId}`)).status).toBe(204);
    expect(await w.row(id)).toMatchObject({ dekEnc: null, filename: "", expiresAt: w.clock.now() });
  });

  it.each(["erased", "removed"])("a piece stored while its file was %s is counted nowhere, and its bytes go with the next clean-up", async (how) => {
    const w = await world();
    const p = await w.person();
    const draftId = await p.draft();
    const [id, bytes] = [randomUUID(), randomBytes(10)];
    await p.announce(draftId, id, bytes);
    w.onStored(async () => {
      if (how === "removed") await p.call("DELETE", `/drafts/${draftId}/files/${id}`);
      else {
        await w.db.transaction((tx) => sweepMailboxData(tx as unknown as LedgerTx, dialect(tx), { accountId: p.accountId, mailboxId: p.mailboxId, now: w.clock.now() }) as never);
      }
    });
    expect((await p.piece(draftId, id, bytes, 0)).status).toBe(how === "removed" ? 409 : 404);
    expect(w.held.size).toBe(1);
    expect(await w.row(id)).toMatchObject({ received: 0, dekEnc: null, readyAt: null });
    await sweepDraftFiles(w.db as never, w.storage, new Date(w.clock.now().getTime() + DRAFT_FILE_GRACE_MS));
    expect([w.held.size, (await w.db.select().from(draftFiles).where(and(eq(draftFiles.accountId, p.accountId)))).length]).toEqual([0, 0]);
  });

  it("one taken off before its announce arrives stays off: the late announce finds it ended, and nothing of it is left", async () => {
    const w = await world();
    const p = await w.person();
    const [draftId, other, id] = [await p.draft(), await p.draft(), randomUUID()];
    expect((await p.call("DELETE", `/drafts/${draftId}/files/${id}`)).status).toBe(204);
    expect(await p.announce(draftId, id, randomBytes(10))).toMatchObject({ status: 409, body: { error: { code: "draft_file_gone" } } });
    expect(await p.named(draftId)).toEqual([]);
    // It ends that id for this account alone, and for no file that is there.
    const stays = await p.whole(draftId);
    expect((await p.call("DELETE", `/drafts/${other}/files/${stays}`)).status).toBe(404);
    expect(await p.named(draftId)).toEqual([stays]);
    const stranger = await w.person();
    expect((await stranger.announce(await stranger.draft(), id, randomBytes(10))).status).toBe(201);
    expect((await stranger.call("DELETE", `/drafts/${draftId}/files/${randomUUID()}`)).status).toBe(404);
  });

  it("such removals are few and cost the store nothing; where no file is taken there are none", async () => {
    const w = await world();
    const p = await w.person();
    const draftId = await p.draft();
    const stays = await p.whole(draftId);
    const asked: string[][] = [];
    const storage = { remove: async (paths: readonly string[]) => void asked.push([...paths]) };
    for (let i = 0; i < DRAFT_FILES_NEVER_MAX; i += 1) expect((await p.call("DELETE", `/drafts/${draftId}/files/${randomUUID()}`)).status).toBe(204);
    expect(await p.call("DELETE", `/drafts/${draftId}/files/${randomUUID()}`)).toMatchObject({ status: 409, body: { error: { code: "draft_files_full" } } });
    // The living file is taken off all the same, and the next clean-up makes room.
    expect((await p.call("DELETE", `/drafts/${draftId}/files/${stays}`)).status).toBe(204);
    w.clock.advance(20 * 60 * 1000);
    await sweepDraftFiles(w.db as never, storage, w.clock.now());
    expect(asked).toHaveLength(1);
    expect((await p.call("DELETE", `/drafts/${draftId}/files/${randomUUID()}`)).status).toBe(204);

    const off = await world({ takes: "" });
    const other = await off.person();
    expect((await other.call("DELETE", `/drafts/${await other.draft()}/files/${randomUUID()}`)).status).toBe(404);
  });
});

describe("the files of a discarded draft wait for its Undo", () => {
  const MINUTE = 60_000;
  /** The digest a device sends: of the ids it saw on the letter, whole or not. */
  const saw = (ids: readonly string[]): string => sha(Buffer.from(JSON.stringify([...ids].sort())));
  type Person = Awaited<ReturnType<Awaited<ReturnType<typeof world>>["person"]>>;
  const revision = async (p: Person, draftId: string): Promise<string> => (await p.call("GET", `/drafts/${draftId}`)).body.contentRevision;
  const discard = async (p: Person, draftId: string, ids: readonly string[]) =>
    p.call("DELETE", `/drafts/${draftId}/conditional?ifContentRevision=${await revision(p, draftId)}&undoFiles=${saw(ids)}`);
  const again = (p: Person, filesOf: string, more: object = {}) =>
    p.call("POST", "/drafts", { mailboxId: p.mailboxId, subject: "s", body: "b", to: [], filesOf, ...more });

  it("Undo gives the new letter the whole files with their ids and bytes; one that was not whole ends with the discard", async () => {
    const w = await world();
    const p = await w.person();
    const draftId = await p.draft();
    const [bytes, half] = [randomBytes(10), randomUUID()];
    const [one, two] = [await p.whole(draftId, bytes), await p.whole(draftId)];
    await p.announce(draftId, half, 10);
    const paths = [...w.held.keys()].sort();
    expect((await discard(p, draftId, [one, two, half])).status).toBe(204);
    for (const id of [one, two]) {
      expect(await w.row(id)).toMatchObject({ filename: "plan.pdf", dekEnc: expect.any(String), expiresAt: new Date(w.clock.now().getTime() + 15 * MINUTE) });
    }
    expect(await w.row(half)).toMatchObject({ filename: "", dekEnc: null, expiresAt: w.clock.now() });
    expect((await p.call("GET", `/drafts/${draftId}/files/${one}?piece=0`)).status, "nobody reads it meanwhile").toBe(404);

    w.clock.advance(14 * MINUTE);
    const back = await again(p, draftId);
    expect(back.status).toBe(201);
    expect(back.body.id).not.toBe(draftId);
    expect(back.body.files.map((f: { id: string }) => f.id).sort()).toEqual([one, two].sort());
    expect(await p.named(back.body.id)).toHaveLength(2);
    expect((await w.row(one)).expiresAt.getTime()).toBe(w.clock.now().getTime() + DRAFT_FILE_KEEP_MS);
    expect([...w.held.keys()].sort()).toEqual(paths);
    const read = await p.call("GET", `/drafts/${back.body.id}/files/${one}?piece=0`);
    expect(Buffer.from(read.body.contentBase64, "base64").equals(bytes)).toBe(true);
    await sweepDraftFiles(w.db as never, w.storage, new Date(w.clock.now().getTime() + 30 * MINUTE));
    expect(await p.named(back.body.id), "the clean-up knows them as living").toHaveLength(2);
  });

  it("gives nothing of a draft that stands, of another account, of one given back already, or after fifteen minutes", async () => {
    const w = await world();
    const [p, stranger] = [await w.person(), await w.person()];
    const [stands, gone, late] = [await p.draft(), await p.draft(), await p.draft()];
    const [living, waiting, tooLate] = [await p.whole(stands), await p.whole(gone), await p.whole(late)];
    await discard(p, gone, [waiting]);
    const none = async (who: Person, from: string) => {
      const made = await again(who, from);
      expect([made.status, made.body.files ?? []]).toEqual([201, []]);
    };
    await none(p, stands);
    await none(stranger, gone);
    expect(await p.named(stands)).toEqual([living]);
    expect((await again(p, gone)).body.files).toHaveLength(1);
    await none(p, gone);
    await discard(p, late, [tooLate]);
    w.clock.advance(15 * MINUTE);
    await none(p, late);
    await sweepDraftFiles(w.db as never, w.storage, w.clock.now());
    expect([...w.held.keys()].filter((path) => path.includes(tooLate))).toEqual([]);
  });

  it("a file that joined or was exchanged since the press keeps the letter; one that became whole does not", async () => {
    const w = await world();
    const p = await w.person();
    const draftId = await p.draft();
    const [one, bytes, coming] = [await p.whole(draftId), randomBytes(10), randomUUID()];
    await p.announce(draftId, coming, bytes);
    const seen = [one, coming];
    const other = await p.whole(draftId);
    expect(await discard(p, draftId, seen)).toMatchObject({ status: 409, body: { error: { code: "draft_changed" } } });
    await p.call("DELETE", `/drafts/${draftId}/files/${other}`);
    await p.call("DELETE", `/drafts/${draftId}/files/${one}`);
    const twin = await p.whole(draftId);
    expect((await discard(p, draftId, seen)).status, "the same name is not the same file").toBe(409);
    expect((await p.named(draftId)).sort()).toEqual([coming, twin].sort());
    expect((await p.piece(draftId, coming, bytes, 0)).body.ready).toBe(true);
    expect((await discard(p, draftId, [twin, coming])).status).toBe(204);
    expect((await discardAgain(p, draftId)).status, "asked again it is gone already").toBe(204);
    expect((await again(p, draftId)).body.files).toHaveLength(2);
  });
  const discardAgain = (p: Person, draftId: string) =>
    p.call("DELETE", `/drafts/${draftId}/conditional?ifContentRevision=${"a".repeat(64)}&undoFiles=${saw([])}`);

  it("a lost answer to Undo is given again: the same letter with the same files", async () => {
    const w = await world();
    const p = await w.person();
    const draftId = await p.draft();
    const id = await p.whole(draftId);
    await discard(p, draftId, [id]);
    const key = { "Idempotency-Key": randomUUID() };
    const body = { mailboxId: p.mailboxId, subject: "s", body: "b", to: [], filesOf: draftId };
    const first = await p.call("POST", "/drafts", body, w.deps, key);
    const second = await p.call("POST", "/drafts", body, w.deps, key);
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.body).toEqual(first.body);
    expect(second.body.files).toEqual([expect.objectContaining({ id })]);
    expect((await p.call("POST", "/drafts", { ...body, filesOf: randomUUID() }, w.deps, key)).status).toBe(409);
  });

  it("a discard that does not ask, and an account whose files are switched off, end them at once as before", async () => {
    const w = await world();
    const p = await w.person();
    const plain = await p.draft();
    const id = await p.whole(plain);
    await p.call("DELETE", `/drafts/${plain}/conditional?ifContentRevision=${await revision(p, plain)}`);
    expect(await w.row(id)).toMatchObject({ dekEnc: null, filename: "", expiresAt: w.clock.now() });
    expect((await again(p, plain)).body.files ?? []).toEqual([]);

    const draftId = await p.draft();
    const kept = await p.whole(draftId);
    const off = { ...w.deps, services: { ...w.deps.services!, draftFiles: Object.assign(Object.create(w.deps.services!.draftFiles!), { takesFiles: () => false }) } } as ApiDeps;
    expect((await p.call("DELETE", `/drafts/${draftId}/conditional?ifContentRevision=${await revision(p, draftId)}&undoFiles=${saw([])}`, undefined, off)).status).toBe(204);
    expect(await w.row(kept)).toMatchObject({ dekEnc: null, filename: "", expiresAt: w.clock.now() });
    expect((await p.call("DELETE", `/drafts/${plain}/conditional?ifUpdatedAt=${w.clock.now().toISOString()}&undoFiles=${saw([])}`)).status, "it stands beside the revision").toBe(400);
  });

  it("a removed mailbox: the file of a standing draft and the one that waits for an Undo both end, no Undo brings one back, and the clean-up takes their bytes", async () => {
    const w = await world();
    const p = await w.person();
    const [stands, thrown] = [await p.draft(), await p.draft()];
    const [kept, waits] = [await p.whole(stands), await p.whole(thrown)];
    expect((await discard(p, thrown, [waits])).status).toBe(204);
    expect([w.held.size, (await w.row(waits)).dekEnc !== null]).toEqual([2, true]);
    // The mailbox's data goes page by page: its drafts first, then the files that wait and name no mailbox any more.
    for (let page = 0; page < 6; page += 1) {
      await w.db.transaction((tx) => sweepMailboxData(tx as unknown as LedgerTx, dialect(tx), { accountId: p.accountId, mailboxId: p.mailboxId, now: w.clock.now() }) as never);
    }
    for (const id of [kept, waits]) expect(await w.row(id)).toMatchObject({ dekEnc: null, dekKeyVersion: null, filename: "" });
    expect((await p.call("GET", `/drafts/${stands}/files/${kept}?piece=0`)).body.error.code).toBe("draft_file_gone");
    expect((await again(p, thrown)).body.files).toBeUndefined();
    await sweepDraftFiles(w.db as never, w.storage, new Date(w.clock.now().getTime() + DRAFT_FILE_GRACE_MS));
    expect([w.held.size, (await w.db.select().from(draftFiles).where(eq(draftFiles.accountId, p.accountId))).length]).toEqual([0, 0]);
  });
});
