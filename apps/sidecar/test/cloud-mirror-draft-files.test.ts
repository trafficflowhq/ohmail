import type { DraftDTO, DraftFileDTO, SyncChange, SyncResponse } from "@ohmail/wire";
import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { asc, eq } from "drizzle-orm";
import { draftFiles, drafts, rules } from "@trafficflow/db/mail";
import { dbFor, draftsService } from "@trafficflow/services/mail";
import { openLocalDb, type OpenLocalDb } from "../src/db.js";
import { ensureLocalWorld } from "../src/identity.js";
import { createCloudMirror as makeCloudMirror } from "../src/cloud-mirror.js";
import type { CloudAuth } from "../src/cloud-auth.js";
import { hostedMailbox, mailboxList } from "./fixtures/hosted-mailbox.js";
import { freshDataDir } from "./_datadir.js";
import { tearDown, tracked } from "./_teardown.js";

const mirrors: ReturnType<typeof makeCloudMirror>[] = [];
const createCloudMirror = tracked(makeCloudMirror, mirrors);

/**
 * THE COPY KEEPS THE LIST OF THE FILES THE SERVER HOLDS FOR A DRAFT — the names, the counts and
 * the order, no bytes and no key. The server's draft record states the whole list, so a later
 * record without a file takes the row here with it, and a file id another draft already holds is
 * refused rather than moved. A deleted draft takes its rows; a removed mailbox takes them too.
 * PGlite is production-truth in the sidecar, as in the suite beside this one.
 */

const CLOUD_ACCOUNT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CLOUD_MAILBOX = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const HOSTED = [hostedMailbox(CLOUD_MAILBOX, "me@ohmail.test")];

const opens: OpenLocalDb[] = [];
const dirs: string[] = [];
afterEach(() => tearDown({ stop: [mirrors], close: opens, remove: dirs }));

const iso = (): string => new Date().toISOString();

const change = (
  type: SyncChange["type"], id: string, seq: number, entity: unknown,
  op: SyncChange["op"] = "create",
): SyncChange => ({ type, op, id, seq, updatedAt: iso(), entity });

const page = (changes: SyncChange[], cursor: string): SyncResponse => ({
  changes: { creates: changes, updates: [], moves: [], deletes: [] },
  cursor, hasMore: false, serverTime: iso(),
});

/** One file as the server's record names it. The checksum is the constraint the store checks. */
function fileDTO(id: string, filename: string): DraftFileDTO {
  return {
    id, filename, contentType: "application/pdf", sizeBytes: 2048,
    contentSha256: "a".repeat(64), pieces: 1, received: 1, ready: true,
    keptUntil: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  };
}

function draftDTO(id: string, files?: DraftFileDTO[]): DraftDTO {
  return {
    id, mailboxId: CLOUD_MAILBOX, threadId: null, inReplyToMessageId: null, forwardOfMessageId: null,
    subject: "with a file", body: "words with the attachment", html: null,
    to: [], cc: [], bcc: [], rationale: null, status: "draft",
    sendAt: null, sendError: null, createdAt: iso(), updatedAt: iso(), contentRevision: "r1",
    ...(files ? { files } : {}),
  };
}

/** The fake Cloud API: the mailbox list it refuses to drain without, then the pages it serves. */
function fakeAuth(pages: SyncResponse[]): CloudAuth {
  let s = 0;
  const json = (v: unknown): Response =>
    new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
  const empty = page([], "end");
  return {
    authedFetch: async (path: string) => {
      if (path.startsWith("/mailboxes")) return json(mailboxList(HOSTED));
      if (path.startsWith("/sync/snapshot")) return json({ changes: [], cursor: "snap", window: null, serverTime: iso() });
      if (path.startsWith("/sync")
        && new URLSearchParams(path.split("?")[1] ?? "").get("types") === "rule") {
        return json(empty);
      }
      if (path.startsWith("/sync")) return json(pages[s++] ?? empty);
      if (path.startsWith("/messages/bodies")) return json({ items: [], nextCursor: null });
      return new Response("not found", { status: 404 });
    },
    currentTokens: () => ({ accessToken: "a", refreshToken: "r" }),
  } as unknown as CloudAuth;
}

async function world() {
  const dataDir = await freshDataDir("ohmail-mirror-dfiles-");
  dirs.push(dataDir);
  const opened = await openLocalDb(dataDir);
  opens.push(opened);
  const db = opened.db;
  const local = await ensureLocalWorld(db, { address: "me@ohmail.test", now: new Date() });
  return { db, world: local, cursorPath: join(dataDir, "cloud-cursor.json") };
}

/** The copy's rows for one draft, in the order the list is read back: by `created_at`. */
const copied = (db: Awaited<ReturnType<typeof world>>["db"], draftId: string) =>
  db.select().from(draftFiles).where(eq(draftFiles.draftId, draftId)).orderBy(asc(draftFiles.createdAt));

describe("the Cloud mirror keeps the list of the server's files of a draft", () => {
  it("keeps the booking revision for an offline cancel without giving the mirror a send key", async () => {
    const { db, world: local, cursorPath } = await world();
    const id = randomUUID();
    const draft = { ...draftDTO(id), status: "scheduled", sendAt: iso(), scheduleRevision: "a".repeat(64) };
    await createCloudMirror({ db, world: local, auth: fakeAuth([page([
      change("draft", id, 1, draft),
    ], "first")]), cursorPath, now: () => new Date() }).pullOnce();
    const read = await draftsService.get({
      db: dbFor(db, local.accountId), accountId: local.accountId, userId: local.userId, now: () => new Date(), requestId: "read",
    }, id);
    expect(read.scheduleRevision === draft.scheduleRevision).toBe(true);
    expect((await db.select().from(drafts).where(eq(drafts.id, id)))[0]!.sendKey).toBeNull();
  });

  it("the list follows the draft's record: added, reordered, removed", async () => {
    const { db, world: local, cursorPath } = await world();
    const draftId = randomUUID();
    const a = randomUUID();
    const b = randomUUID();
    const c = randomUUID();

    await createCloudMirror({ db, world: local, auth: fakeAuth([page([
      change("draft", draftId, 1, draftDTO(draftId, [fileDTO(a, "a.pdf"), fileDTO(b, "b.pdf")])),
    ], "c0")]), cursorPath, now: () => new Date() }).pullOnce();
    expect((await copied(db, draftId)).map((f) => f.filename))
      .toEqual(["a.pdf", "b.pdf"], "the first record's list did not land");

    await createCloudMirror({ db, world: local, auth: fakeAuth([page([
      change("draft", draftId, 2, draftDTO(draftId, [fileDTO(b, "b.pdf"), fileDTO(c, "c.pdf")]), "update"),
    ], "c1")]), cursorPath, now: () => new Date() }).pullOnce();
    expect((await copied(db, draftId)).map((f) => f.filename))
      .toEqual(["b.pdf", "c.pdf"], "the second record did not replace the list, in its order");

    await createCloudMirror({ db, world: local, auth: fakeAuth([page([
      change("draft", draftId, 3, draftDTO(draftId), "update"),
    ], "c2")]), cursorPath, now: () => new Date() }).pullOnce();
    expect(await copied(db, draftId))
      .toHaveLength(0, "a record with no files left rows behind");
  });

  it("a file never moves to another draft", async () => {
    const { db, world: local, cursorPath } = await world();
    const first = randomUUID();
    const second = randomUUID();
    const shared = randomUUID();
    const own = randomUUID();
    const ruleId = randomUUID();

    await createCloudMirror({ db, world: local, auth: fakeAuth([page([
      change("draft", first, 1, draftDTO(first, [fileDTO(shared, "shared.pdf")])),
      change("draft", second, 2, draftDTO(second, [fileDTO(shared, "shared.pdf"), fileDTO(own, "own.pdf")])),
      change("rule", ruleId, 3, {
        id: ruleId, kind: "sender", match: "stranger@nowhere.test", destination: "ohmail/Screened",
        priority: 0, provenance: "promoted", enabled: true, subjectContains: null, bodyContains: null,
        stats: { hits: 1, lastHitAt: iso(), demotions: 0 },
        retro: { requestedAt: null, doneAt: null },
        byOhmail: false, createdAt: iso(), updatedAt: iso(),
      }),
    ], "c0")]), cursorPath, now: () => new Date() }).pullOnce();

    const rows = await db.select().from(draftFiles).where(eq(draftFiles.id, shared));
    expect(rows.map((f) => f.draftId), "the file moved to the second draft that named it")
      .toEqual([first]);
    expect((await db.select().from(draftFiles).where(eq(draftFiles.draftId, second)))
      .map((f) => f.filename)).toEqual(["own.pdf"]);
    // The page was applied, not refused by the refused insert.
    expect(await db.select().from(drafts).where(eq(drafts.id, second)),
      "the page stopped at the file that belongs to another draft").toHaveLength(1);
    expect(await db.select().from(rules).where(eq(rules.id, ruleId))).toHaveLength(1);
  });

  it("after an Undo the file is the new draft's: the old one leaves in the same page, or was read long ago", async () => {
    const { db, world: local, cursorPath } = await world();
    const [first, second, third, file] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const pull = (from: string, ...changes: SyncChange[]) => createCloudMirror({
      db, world: local, auth: fakeAuth([page(changes, from)]), cursorPath, now: () => new Date(),
    }).pullOnce();
    await pull("c0", change("draft", first, 1, draftDTO(first, [fileDTO(file, "plan.pdf")])));
    const undone = [
      { type: "draft", id: first, op: "delete", seq: 2 } as SyncChange,
      change("draft", second, 3, draftDTO(second, [fileDTO(file, "plan.pdf")])),
    ];
    for (const again of ["c1", "c2"]) {
      await pull(again, ...undone);
      expect((await db.select().from(draftFiles).where(eq(draftFiles.id, file))).map((f) => [f.draftId, f.filename, f.dekEnc]))
        .toEqual([[second, "plan.pdf", null]]);
      expect((await db.select({ id: drafts.id }).from(drafts)).map((d) => d.id)).toEqual([second]);
    }
    // The whole account read again: the draft this computer still knows is gone, and nothing says so before the end.
    const [stale, now] = [second, randomUUID()];
    await createCloudMirror({
      db, world: local, auth: fakeAuth([page([change("draft", now, 9, draftDTO(now, [fileDTO(file, "plan.pdf")]))], "again")]),
      cursorPath: `${cursorPath}.again`, now: () => new Date(),
    }).pullOnce();
    expect((await db.select().from(draftFiles).where(eq(draftFiles.id, file))).map((f) => f.draftId)).toEqual([now]);
    expect((await db.select({ id: drafts.id }).from(drafts)).map((d) => d.id)).not.toContain(stale);
    // A file whose bytes lie on this computer: a page that names it changes nothing, and one that deletes its draft ends it.
    const own = async () => (await db.select().from(draftFiles).where(eq(draftFiles.id, file)))[0];
    await db.update(draftFiles).set({ dekEnc: "a key of its own", dekKeyVersion: 1 }).where(eq(draftFiles.id, file));
    await pull("c3", change("draft", now, 14, draftDTO(now, [fileDTO(file, "other.pdf")]), "update"));
    expect(await own()).toMatchObject({ draftId: now, filename: "plan.pdf", dekEnc: "a key of its own" });
    await pull("c4", { type: "draft", id: now, op: "delete", seq: 15 } as SyncChange, change("draft", third, 16, draftDTO(third, [fileDTO(file, "plan.pdf")])));
    expect(await own()).toMatchObject({ draftId: now, filename: "", dekEnc: null });
  });

  it("a deleted draft leaves no row, and a removed mailbox neither", async () => {
    const { db, world: local, cursorPath } = await world();
    const draftId = randomUUID();
    const fileId = randomUUID();

    await createCloudMirror({ db, world: local, auth: fakeAuth([page([
      change("draft", draftId, 1, draftDTO(draftId, [fileDTO(fileId, "gone.pdf")])),
    ], "c0")]), cursorPath, now: () => new Date() }).pullOnce();
    expect(await copied(db, draftId)).toHaveLength(1, "the precondition");

    await createCloudMirror({ db, world: local, auth: fakeAuth([{
      changes: { creates: [], updates: [], moves: [], deletes: [change("draft", draftId, 2, null, "delete")] },
      cursor: "c1", hasMore: false, serverTime: iso(),
    }]), cursorPath, now: () => new Date() }).pullOnce();
    expect(await db.select().from(drafts).where(eq(drafts.id, draftId))).toHaveLength(0);
    expect(await copied(db, draftId), "the deleted draft left its file rows behind").toHaveLength(0);

    // The removal of the mailbox itself: the walk takes the drafts, and their files with them.
    const other = randomUUID();
    await createCloudMirror({ db, world: local, auth: fakeAuth([page([
      change("draft", other, 3, draftDTO(other, [fileDTO(randomUUID(), "stays.pdf")])),
    ], "c1")]), cursorPath, now: () => new Date() }).pullOnce();
    expect(await copied(db, other)).toHaveLength(1, "the precondition");
    await createCloudMirror({ db, world: local, auth: fakeAuth([{
      changes: { creates: [], updates: [], moves: [], deletes: [change("mailbox", CLOUD_MAILBOX, 4, null, "delete")] },
      cursor: "c2", hasMore: false, serverTime: iso(),
    }]), cursorPath, now: () => new Date() }).pullOnce();
    expect(await db.select().from(drafts).where(eq(drafts.mailboxId, CLOUD_MAILBOX)),
      "the mailbox removal kept drafts").toHaveLength(0);
    expect(await db.select().from(draftFiles).where(eq(draftFiles.draftId, other)),
      "the mailbox removal left the draft's file rows behind").toHaveLength(0);
  });

  it("no key is ever written", async () => {
    const { db, world: local, cursorPath } = await world();
    const draftId = randomUUID();
    await createCloudMirror({ db, world: local, auth: fakeAuth([page([
      change("draft", draftId, 1, draftDTO(draftId, [fileDTO(randomUUID(), "sealed.pdf")])),
    ], "c0")]), cursorPath, now: () => new Date() }).pullOnce();
    const rows = await copied(db, draftId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.dekEnc, "the copy wrote a key").toBeNull();
    expect(rows[0]!.dekKeyVersion, "the copy wrote a key version").toBeNull();
  });
});