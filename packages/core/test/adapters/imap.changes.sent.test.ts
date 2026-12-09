import { describe, it, expect } from "vitest";
import { ImapAdapter, parseRef } from "../../src/adapters/imap.js";
import { WATCHED_FOLDERS, type ImapCursor } from "../../src/adapters/imap-types.js";

/**
 * WATCHING THE SENT FOLDER — slice the adapter half.
 *
 * Three properties, and each one is a cost question rather than a correctness question, which
 * is the axis the incident said every guard here had been missing:
 *
 *  1. **Tagging.** Creates out of the resolved Sent folder carry `ownAuthored`; creates out of
 *     every other folder do not. That flag is what turns the whole routing pipeline off for
 *     outbound mail, so a leak into INBOX would silently stop screening the user's inbound mail.
 *  2. **The whole folder.** Sent is read like every other watched folder: every UID it holds is
 *     enumerated and every one the known-set lacks is a create. It used to be bounded to the
 *     newest 2 000 behind a UID watermark; Sent now imports the full folder, so a
 *     mailbox imported under that bound reads its older sent letters on the next pass.
 *  3. **Nothing is fetched twice.** A Sent UID the known-set holds is never a create. `own_copy`
 *     records its instance now (`pipeline.ts`), so a twin of a letter we hold joins the
 *     known-set after one read, exactly as in INBOX.
 *
 * A fake client rather than GreenMail on purpose: these are claims about which IMAP RANGES are
 * issued and how often, and only a recording fake can answer "exactly once across two cycles".
 * The GreenMail half — send → APPEND → ingest → threaded — is
 * `apps/worker/test/sent-ingest.pg.test.ts`.
 */

interface FakeBox { path: string; uidValidity: bigint; uidNext: number; highestModseq: bigint; exists: number; }

interface Options { sent?: boolean; sentUids?: number[]; inboxUids?: number[] }

/**
 * A client with an INBOX and (optionally) a name-matched `Sent` folder. GreenMail does not
 * advertise SPECIAL-USE either, so the name fallback is the path production actually takes on
 * a large share of servers.
 */
function makeFakeClient(o: Options = {}) {
  const src = Buffer.from("Message-ID: <s@x>\r\nSubject: s\r\n\r\nbody");
  const sentUids = o.sentUids ?? [];
  const inboxUids = o.inboxUids ?? [];
  /** Every `fetch` this client served: the range, the query and the folder it was on. */
  const calls: Array<{ path: string; range: unknown; query: unknown; options: unknown }> = [];
  /** UIDs whose FULL BODY was pulled, in order — the thing the budget exists to bound. */
  const bodyFetches: Array<{ path: string; uid: number }> = [];
  const lists: number[] = [];

  const box = (path: string, uids: number[]): FakeBox => ({
    path,
    uidValidity: 100n,
    uidNext: uids.length ? Math.max(...uids) + 1 : 1,
    highestModseq: 0n,
    exists: uids.length,
  });

  const client = {
    capabilities: new Map<string, boolean>([["MOVE", true], ["UIDPLUS", true], ["IDLE", true]]),
    mailbox: box("INBOX", inboxUids) as FakeBox,
    calls,
    bodyFetches,
    lists,
    _path: "INBOX",
    async list() {
      lists.push(1);
      const rows = [{ path: "INBOX", name: "INBOX", delimiter: "/", flags: new Set<string>() }];
      if (o.sent !== false) rows.push({ path: "Sent", name: "Sent", delimiter: "/", flags: new Set<string>() });
      return rows;
    },
    async getMailboxLock(path: string) {
      this._path = path;
      this.mailbox = path === "INBOX" ? box("INBOX", inboxUids)
        : path === "Sent" ? box("Sent", sentUids)
        : box(path, []);
      return { path, release() {} };
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async *fetch(range: any, query: any, options: any) {
      const path = this._path;
      calls.push({ path, range, query, options });
      const uids = path === "INBOX" ? inboxUids : path === "Sent" ? sentUids : [];
      if (uids.length === 0) return;

      if (query?.source) {
        for (const uid of range as number[]) {
          bodyFetches.push({ path, uid });
          yield { uid, flags: new Set<string>(), envelope: { messageId: `<u${uid}@x>` }, source: src };
        }
        return;
      }
      if (query?.size) {
        for (const uid of range as number[]) yield { uid, size: src.length };
        return;
      }
      // UID-only enumeration. `options.uid` ⇒ the range is a UID range; otherwise sequence.
      const text = String(range);
      const [rawStart] = text.split(":");
      const start = Number(rawStart);
      const selected = options?.uid
        // A UID range. IMAP reverses a range whose start exceeds its end, so `9999:*` yields
        // the HIGHEST uid — reproduced faithfully, because the adapter's `uid >= from` filter
        // exists precisely for it.
        ? (uids.some((u) => u >= start) ? uids.filter((u) => u >= start) : [Math.max(...uids)])
        // A SEQUENCE range: 1-based position into the folder.
        : uids.slice(Math.max(0, start - 1));
      for (const uid of selected) yield { uid };
    },
  };
  return client;
}

function emptyCursor(): ImapCursor {
  const folders: ImapCursor["folders"] = {};
  for (const f of WATCHED_FOLDERS) folders[f] = { uidValidity: "0", uidNext: 0, highestModseq: "0", known: [] };
  return { folders };
}

function adapterFor(client: unknown) {
  return new ImapAdapter(
    { host: "x", port: 0, secure: false, auth: { user: "u", pass: "p" } },
    { client },
  );
}

describe("ImapAdapter.changesSince — the Sent folder (fake client)", () => {
  it("tags Sent creates ownAuthored and leaves INBOX creates untagged", async () => {
    const fake = makeFakeClient({ inboxUids: [10], sentUids: [40] });
    const adapter = adapterFor(fake);
    await adapter.connect();

    const batch = await adapter.changesSince(emptyCursor());

    const byFolder = new Map(batch.creates.map((c) => [c.locator.folder, c]));
    expect(byFolder.get("INBOX")!.ownAuthored).toBeUndefined();
    // Drop the tagging clause in `changesSince` and this reads `undefined`, which routes the
    // user's own sent mail through the Screener.
    expect(byFolder.get("Sent")!.ownAuthored).toBe(true);
    expect(batch.newCursor.folders["Sent"]).toBeDefined();
  });

  it("a server with no Sent folder behaves exactly as before — no extra folder, no tag", async () => {
    const fake = makeFakeClient({ sent: false, inboxUids: [10] });
    const adapter = adapterFor(fake);
    await adapter.connect();

    const batch = await adapter.changesSince(emptyCursor());

    expect(Object.keys(batch.newCursor.folders).sort()).toEqual([...WATCHED_FOLDERS].sort());
    expect(batch.creates.every((c) => c.ownAuthored === undefined)).toBe(true);
    expect(fake.calls.some((c) => c.path === "Sent")).toBe(false);
  });

  it("the FIRST scan reads the WHOLE Sent folder, not its newest letters", async () => {
    // This replaces the old assertion that a first scan read only the newest N (2 000 in
    // production) by sequence number. That assertion encoded the old policy; the rule now is
    // every sent letter. Mutation: restore the newest-N enumeration and this reads [60, 70, 80].
    const sentUids = [5, 6, 7, 8, 9, 20, 21, 22, 30, 60, 70, 80];
    const fake = makeFakeClient({ sentUids });
    const adapter = adapterFor(fake);
    await adapter.connect();

    const batch = await adapter.changesSince(emptyCursor());

    const sentCreates = batch.creates.filter((c) => c.locator.folder === "Sent").map((c) => parseRef(c.locator.ref).uid);
    expect(sentCreates.sort((a, b) => a - b)).toEqual(sentUids);
    expect(fake.bodyFetches.filter((b) => b.path === "Sent").map((b) => b.uid).sort((a, b) => a - b)).toEqual(sentUids);
  });

  it("a mailbox imported under the old 2 000 bound reads its OLDER sent letters, and only those", async () => {
    // The cursor exactly as the bound left it: the newest letters known, the watermark at the top
    // of the folder, the older letters never read. They are creates now; the known ones are not
    // fetched again. Mutation: put back the create floor at the watermark and this reads [].
    const fake = makeFakeClient({ sentUids: [3, 4, 80, 85, 90] });
    const adapter = adapterFor(fake);
    await adapter.connect();

    const cursor = emptyCursor();
    cursor.folders["Sent"] = {
      uidValidity: "100", uidNext: 91, highestModseq: "0",
      known: [{ uid: 80, messageId: "u80@x" }, { uid: 85, messageId: "u85@x" }, { uid: 90, messageId: "u90@x" }],
    };
    const batch = await adapter.changesSince(cursor);

    expect(batch.creates.filter((c) => c.locator.folder === "Sent").map((c) => parseRef(c.locator.ref).uid).sort((a, b) => a - b))
      .toEqual([3, 4]);
    expect(fake.bodyFetches.filter((b) => b.path === "Sent").map((b) => b.uid).sort((a, b) => a - b)).toEqual([3, 4]);
    expect(batch.deletes.filter((d) => d.locator.folder === "Sent")).toEqual([]);
  });

  it("a Sent folder whose every letter is known fetches no body, cycle after cycle", async () => {
    // The steady state. A Sent UID that produced a row (or an `own_copy` instance) is known, so the
    // known-set diff names no create and no body crosses the wire.
    const fake = makeFakeClient({ sentUids: [80] });
    const adapter = adapterFor(fake);
    await adapter.connect();

    const first = await adapter.changesSince(emptyCursor());
    expect(fake.bodyFetches.filter((b) => b.path === "Sent")).toHaveLength(1);

    const next = emptyCursor();
    const c = first.newCursor.folders["Sent"]!;
    next.folders["Sent"] = { ...c, known: [{ uid: 80, messageId: "u80@x" }] };
    await adapter.changesSince(next);
    await adapter.changesSince(next);

    expect(fake.bodyFetches.filter((b) => b.path === "Sent")).toHaveLength(1);
  });

  it("a held Sent letter still on the server is not reported deleted", async () => {
    const fake = makeFakeClient({ sentUids: [5, 6, 7, 8] });
    const adapter = adapterFor(fake);
    await adapter.connect();

    const cursor = emptyCursor();
    cursor.folders["Sent"] = { uidValidity: "100", uidNext: 0, highestModseq: "0", known: [{ uid: 5, messageId: "u5@x" }] };
    const batch = await adapter.changesSince(cursor);

    expect(batch.deletes.filter((d) => d.locator.folder === "Sent")).toEqual([]);
  });

  it("reports a Sent message deleted on the server, wherever its UID sits", async () => {
    // A reply deleted from Sent in another mail app stayed in History and Search. The whole folder
    // is enumerated, so an absent known UID is an expunge.
    const fake = makeFakeClient({ sentUids: [90] });
    const adapter = adapterFor(fake);
    await adapter.connect();

    const cursor = emptyCursor();
    cursor.folders["Sent"] = { uidValidity: "100", uidNext: 91, highestModseq: "0", known: [{ uid: 80, messageId: "u80@x" }] };
    const batch = await adapter.changesSince(cursor);

    expect(batch.deletes.filter((d) => d.locator.folder === "Sent").map((d) => d.locator.ref)).toEqual(["100:80"]);
  });

  it("positive control: an INBOX message deleted on the server is reported, as before", async () => {
    const fake = makeFakeClient({ inboxUids: [11], sentUids: [90] });
    const adapter = adapterFor(fake);
    await adapter.connect();

    const cursor = emptyCursor();
    cursor.folders["INBOX"] = { uidValidity: "100", uidNext: 12, highestModseq: "0", known: [{ uid: 10, messageId: "u10@x" }, { uid: 11, messageId: "u11@x" }] };
    const batch = await adapter.changesSince(cursor);

    expect(batch.deletes.filter((d) => d.locator.folder === "INBOX").map((d) => d.locator.ref)).toEqual(["100:10"]);
  });

  it("resolves the Sent path once and does not LIST per cycle", async () => {
    const fake = makeFakeClient({ sentUids: [80] });
    const adapter = adapterFor(fake);
    await adapter.connect();
    const afterConnect = fake.lists.length;

    await adapter.changesSince(emptyCursor());
    await adapter.changesSince(emptyCursor());

    // One resolution for the whole adapter lifetime, made by connect's own LIST: Sent's name is
    // decided there now (`folder-roles.ts`), so no cycle LISTs at all. A per-cycle LIST is one
    // more command on every connection in the fleet, every poll, for an answer that does not change.
    expect(fake.lists.length).toBe(afterConnect);
  });

  it("re-asks for a Sent folder that does not exist yet, so a mailbox can grow one", async () => {
    const fake = makeFakeClient({ sent: false, inboxUids: [10] });
    const adapter = adapterFor(fake);
    await adapter.connect();
    const afterConnect = fake.lists.length;

    await adapter.changesSince(emptyCursor());
    await adapter.changesSince(emptyCursor());

    // A NEGATIVE answer is not memoised: caching it would mean a mailbox whose Sent folder
    // appears later is unwatched until the worker restarts.
    expect(fake.lists.length).toBe(afterConnect + 2);
  });
});
