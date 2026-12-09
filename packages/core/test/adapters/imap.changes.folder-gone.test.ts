import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { ImapAdapter, IMPORT_BANDWIDTH_BUDGET_BYTES, statesMailboxNonexistent } from "../../src/adapters/imap.js";
import {
  WATCHED_FOLDERS, PASSIVE_FOLDERS_MAX_NO_STATUS, type ImapCursor,
} from "../../src/adapters/imap-types.js";
import { ImapBoundExceeded } from "../../src/adapters/imap-bounds.js";

/**
 * A FOLDER DELETED ELSEWHERE, AND A RESET'S LETTER DELETED MEANWHILE, THROUGH `changesSince`.
 *
 * A remembered folder an answered LIST leaves out is asked by name, and its letters go only on the
 * server's own statement that it does not exist. STATUS here is imapflow's own command module over
 * a tagged NO parsed from a wire line, so the double fails the way the driver does; the two NO
 * texts are the ones Dovecot and GreenMail were measured sending.
 */

const require = createRequire(import.meta.url);
const statusCommand = require("imapflow/lib/commands/status.js") as
  (conn: unknown, path: string, query: unknown) => Promise<unknown>;
const { parser } = require("imapflow/lib/handler/imap-handler.js") as {
  parser: (b: Buffer) => Promise<{ command: string }>;
};

const DOVECOT_NO = "A" + "1 NO Mailbox doesn't exist: Projects (0.001 + 0.000 secs).";
const GREENMAIL_NO = "A" + "1 NO STATUS failed. No such mailbox";

interface Mail { uid: number; id: string }
interface FakeFolder {
  uidValidity: bigint; uidNext: number; modseq: bigint; mails: Mail[];
  flags?: string[];
}
const folder = (mails: Mail[], uidValidity = 100n): FakeFolder => ({
  uidValidity, uidNext: Math.max(0, ...mails.map((m) => m.uid)) + 1, modseq: 60n, mails,
});
const mails = (prefix: string, n: number): Mail[] =>
  Array.from({ length: n }, (_, i) => ({ uid: i + 1, id: `${prefix}-${i + 1}@x` }));

type StatusAnswer = { no: string; listedByName?: boolean } | "hang";

/** The server's folders are `folders`; `listOmits` hides some from LIST; `status` overrides STATUS. */
function makeClient(folders: Record<string, FakeFolder>, opts: {
  listOmits?: string[]; status?: StatusAnswer; withholdHeaderUid?: number; onHang?: () => void;
} = {}) {
  const asked: string[] = [];
  const client = {
    capabilities: new Map<string, boolean>([["CONDSTORE", true], ["MOVE", true], ["UIDPLUS", true]]),
    mailbox: {} as { path: string; uidValidity: bigint; uidNext: number; highestModseq: bigint; exists: number },
    asked,
    _path: "INBOX",
    async list() {
      return Object.entries(folders).filter(([p]) => !(opts.listOmits ?? []).includes(p)).map(([path, f]) => ({
        path, name: path.split("/").pop()!, delimiter: "/", flags: new Set(f.flags ?? []),
      }));
    },
    async status(path: string, query: unknown) {
      asked.push(path);
      if (opts.status === "hang") { opts.onHang?.(); return new Promise(() => undefined); }
      const f = folders[path];
      const answer = opts.status ?? (f ? null : { no: DOVECOT_NO });
      if (answer === null) return { path, messages: f!.mails.length };
      const conn = {
        states: { AUTHENTICATED: 2, SELECTED: 3 }, state: 2, capabilities: new Map(), enabled: new Set(),
        namespace: { delimiter: "/", prefix: "" }, mailbox: false, log: { warn() { /* quiet */ } },
        async exec() {
          const err = Object.assign(new Error("Command failed"), { response: await parser(Buffer.from(answer.no)) });
          throw Object.assign(err, { responseStatus: (err.response as { command: string }).command.toUpperCase() });
        },
        async run() { return answer.listedByName ? [{ path }] : []; },
      };
      return statusCommand(conn, path, query);
    },
    async getMailboxLock(path: string) {
      const f = folders[path];
      if (!f) throw new Error(`no such mailbox ${path}`);
      this._path = path;
      this.mailbox = { path, uidValidity: f.uidValidity, uidNext: f.uidNext, highestModseq: f.modseq, exists: f.mails.length };
      return { path, release() { /* no lock in the fake */ } };
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async *fetch(range: any, query: any, options: any) {
      const f = folders[this._path]!;
      const byUid = (uids: number[]) => f.mails.filter((m) => uids.includes(m.uid));
      if (options?.changedSince !== undefined) return;
      if (query?.headers) {
        for (const m of f.mails) {
          if (m.uid === opts.withholdHeaderUid) continue;
          yield { uid: m.uid, headers: Buffer.from(`Message-ID: <${m.id}>\r\n\r\n`) };
        }
        return;
      }
      if (query?.source) {
        for (const m of byUid(Array.isArray(range) ? range : [])) {
          const source = Buffer.from(`Message-ID: <${m.id}>\r\nFrom: a@example.com\r\nSubject: s\r\n\r\nbody`);
          yield {
            uid: m.uid, flags: new Set<string>(), envelope: { messageId: `<${m.id}>` }, source,
            internalDate: new Date("2026-09-01T10:00:00Z"), size: source.length,
          };
        }
        return;
      }
      if (query?.size) { for (const m of byUid(Array.isArray(range) ? range : [])) yield { uid: m.uid, size: 80 }; return; }
      if (query?.internalDate || query?.envelope) {
        for (const m of byUid(Array.isArray(range) ? range : [])) {
          yield { uid: m.uid, internalDate: new Date("2026-09-01T10:00:00Z"), envelope: { date: new Date("2026-09-01T10:00:00Z") } };
        }
        return;
      }
      // `N:*` by sequence (Sent's newest window), or by UID when the driver is told so; a bounded
      // `N:M` UID window (a windowed sweep) is answered within its bounds.
      const [rawFrom, rawThrough] = String(range).split(":");
      const from = Number(rawFrom) || 1;
      const through = options?.uid && rawThrough !== undefined && rawThrough !== "*" ? Number(rawThrough) : Infinity;
      for (const [i, m] of f.mails.entries()) {
        const at = options?.uid ? m.uid : i + 1;
        if (at >= from && at <= through) yield { uid: m.uid };
      }
    },
  };
  return client;
}

/** What the store remembers: each named folder at its epoch, every letter known. */
function cursorOf(remembered: Record<string, FakeFolder>): ImapCursor {
  const cursor: ImapCursor = { folders: {} };
  for (const [name, f] of Object.entries(remembered)) {
    cursor.folders[name] = {
      uidValidity: String(f.uidValidity), uidNext: f.uidNext, highestModseq: String(f.modseq),
      known: f.mails.map((m) => ({ uid: m.uid, messageId: m.id, seen: true })),
    };
  }
  return cursor;
}

const watched = (): Record<string, FakeFolder> =>
  Object.fromEntries(WATCHED_FOLDERS.map((f) => [f, folder([])]));

async function pass(client: unknown, cursor: ImapCursor, over: { maxBatchMessages?: number; nowMs?: () => number } = {}) {
  const adapter = new ImapAdapter({ host: "x", port: 0, secure: false, auth: { user: "u", pass: "p" } }, { client, ...over });
  await adapter.connect();
  return adapter.changesSince(cursor);
}

const refsIn = (changes: ReadonlyArray<{ locator: { folder: string; ref: string } }>, folderName: string) =>
  changes.filter((c) => c.locator.folder === folderName).map((c) => c.locator.ref).sort();

describe("statesMailboxNonexistent — the server's own words, read from imapflow's error", () => {
  const answer = async (no: string, listedByName = false) => {
    const client = makeClient({}, { status: { no, listedByName } });
    return client.status("Projects", { messages: true }).then(() => false, (e: unknown) => statesMailboxNonexistent(e));
  };
  it("reads the RFC 5530 code, and the two measured texts that carry none", async () => {
    expect(await answer("A" + "1 NO [NONEXISTENT] Unknown Mailbox: Projects (Failure)")).toBe(true);
    expect(await answer(DOVECOT_NO)).toBe(true);
    expect(await answer(GREENMAIL_NO)).toBe(true);
  });
  it("refuses any other code, any other text, and a NO while LIST still names the folder", async () => {
    expect(await answer("A" + "1 NO [NOPERM] Mailbox doesn't exist: Projects")).toBe(false);
    expect(await answer("A" + "1 NO [UNAVAILABLE] Mailbox doesn't exist: Projects")).toBe(false);
    expect(await answer("A" + "1 NO Permission denied")).toBe(false);
    expect(await answer(DOVECOT_NO, true)).toBe(false);
    expect(await answer("A" + "1 BAD Mailbox doesn't exist: Projects")).toBe(false);
    expect(statesMailboxNonexistent(new TypeError("status is not a function"))).toBe(false);
    // The same NO carried by anything but imapflow's NotFound (whose LIST of that name answered
    // empty) is not the statement.
    const inner = Object.assign(new Error("Command failed"), { responseStatus: "NO", response: await parser(Buffer.from(DOVECOT_NO)) });
    expect(statesMailboxNonexistent(Object.assign(new Error("Mailbox doesn't exist: Projects"), { code: "NotFound", response: inner }))).toBe(true);
    expect(statesMailboxNonexistent(Object.assign(new Error("Connection not available"), { code: "NoConnection", response: inner }))).toBe(false);
    expect(statesMailboxNonexistent(null)).toBe(false);
  });
});

describe("changesSince — a remembered folder the LIST no longer names", () => {
  const projects = folder(mails("p", 3), 777n);

  it("the server says it does not exist: each letter is a delete at the remembered epoch", async () => {
    const client = makeClient(watched());
    const batch = await pass(client, cursorOf({ ...watched(), Projects: projects }));
    expect(client.asked).toEqual(["Projects"]);
    expect(batch.foldersGone).toEqual(["Projects"]);
    expect(refsIn(batch.deletes, "Projects")).toEqual(["777:1", "777:2", "777:3"]);
    // Carried at its epoch, so the cycle's epoch guard believes the deletes.
    expect(batch.newCursor.folders.Projects?.uidValidity).toBe("777");
  });

  it("GreenMail's wording licenses it too; a NO for another cause keeps every letter", async () => {
    for (const [no, gone] of [[GREENMAIL_NO, true], ["A" + "1 NO [NOPERM] Permission denied", false], ["A" + "1 NO Try again later", false]] as const) {
      const batch = await pass(makeClient(watched(), { status: { no } }), cursorOf({ ...watched(), Projects: projects }));
      expect(batch.foldersGone ?? [], no).toEqual(gone ? ["Projects"] : []);
      expect(refsIn(batch.deletes, "Projects").length, no).toBe(gone ? 3 : 0);
    }
  });

  it("a LIST that omits a folder STATUS then finds keeps its letters", async () => {
    const client = makeClient({ ...watched(), Projects: projects }, { listOmits: ["Projects"] });
    const batch = await pass(client, cursorOf({ ...watched(), Projects: projects }));
    expect(client.asked).toEqual(["Projects"]);
    expect(batch.foldersGone).toBeUndefined();
    expect(refsIn(batch.deletes, "Projects")).toEqual([]);
  });

  it("a STATUS that never answers fails the pass on its clock, and nothing is reported gone", async () => {
    let now = 1_000_000;
    const client = makeClient(watched(), { status: "hang", onHang: () => { now += 10 * 60_000; } });
    const run = pass(client, cursorOf({ ...watched(), Projects: projects }), { nowMs: () => now });
    await expect(run).rejects.toBeInstanceOf(ImapBoundExceeded);
    expect(client.asked).toEqual(["Projects"]);
  });

  it("a folder the rule excludes, or the ceiling passes over, is LISTED and never asked", async () => {
    // `Projects` is still listed, as a node that cannot be selected: the exclusion rule's class.
    const excluded = makeClient({ ...watched(), Projects: { ...folder([]), flags: ["\\Noselect"] } });
    const a = await pass(excluded, cursorOf({ ...watched(), Projects: projects }));
    expect(excluded.asked).toEqual([]);
    expect(a.foldersGone).toBeUndefined();
    // No LIST-STATUS: the ceiling is 32, and `zz-remembered` sorts past it.
    const own: Record<string, FakeFolder> = {};
    for (let i = 0; i < PASSIVE_FOLDERS_MAX_NO_STATUS; i++) own[`f${String(i).padStart(2, "0")}`] = folder([]);
    const over = makeClient({ ...watched(), ...own, "zz-remembered": folder([]) });
    const b = await pass(over, cursorOf({ ...watched(), "zz-remembered": projects }));
    expect(over.asked).toEqual([]);
    expect(b.foldersGone).toBeUndefined();
  });

  it("a Sent-shaped folder is never asked", async () => {
    const client = makeClient(watched());
    const batch = await pass(client, cursorOf({ ...watched(), "Sent Items": projects }));
    expect(client.asked).toEqual([]);
    expect(batch.foldersGone).toBeUndefined();
  });

  it("an EMPTY remembered folder is asked too, and goes with no delete, epoch or none", async () => {
    // The finding: a folder with no letters was never asked, so it stayed in every folder list.
    const client = makeClient(watched());
    const cursor = cursorOf({ ...watched(), Empty: folder([]) });
    cursor.folders.Unopened = { uidValidity: "0", uidNext: 0, highestModseq: "0", known: [] };
    const batch = await pass(client, cursor);
    expect(client.asked.sort()).toEqual(["Empty", "Unopened"]);
    expect(batch.foldersGone?.slice().sort()).toEqual(["Empty", "Unopened"]);
    expect(refsIn(batch.deletes, "Empty")).toEqual([]);
    // Letters still need their epoch: a folder holding some under none is not asked.
    const blind = makeClient(watched());
    const held = cursorOf({ ...watched() });
    held.folders.Blind = { uidValidity: "0", uidNext: 4, highestModseq: "0", known: [{ uid: 1, messageId: "b@x", seen: true }] };
    expect((await pass(blind, held)).foldersGone).toBeUndefined();
    expect(blind.asked).toEqual([]);
  });

  it("a LIST refresh that errors retires nothing; the same refresh answered does", async () => {
    // LIST-STATUS: the pass refreshes the inventory every time. `connect()`'s own LIST already
    // left the folder out, so only the failed refresh stands between it and a retirement.
    const withStatus = (failRefresh: boolean) => {
      const c = makeClient(watched());
      c.capabilities.set("LIST-STATUS", true);
      const list = c.list.bind(c);
      // Only the refresh carries the STATUS query; `connect()` and the Sent lookup do not.
      c.list = async (opts?: { statusQuery?: unknown }) => {
        if (failRefresh && opts?.statusQuery) throw new Error("LIST failed: the server dropped the command");
        return list();
      };
      return c;
    };
    const failed = withStatus(true);
    const a = await pass(failed, cursorOf({ ...watched(), Empty: folder([]), Projects: projects }));
    expect(failed.asked, "a pass whose LIST errored asked about an absence").toEqual([]);
    expect(a.foldersGone).toBeUndefined();
    expect(refsIn(a.deletes, "Projects")).toEqual([]);
    const answered = withStatus(false);
    const b = await pass(answered, cursorOf({ ...watched(), Empty: folder([]), Projects: projects }));
    expect(b.foldersGone?.slice().sort()).toEqual(["Empty", "Projects"]);
  });

  it("renamed elsewhere: the new folder's letters pair as moves in the same pass", async () => {
    const renamed = folder(mails("p", 3), 901n);
    const batch = await pass(makeClient({ ...watched(), Work: renamed }), cursorOf({ ...watched(), Projects: projects }));
    expect(batch.foldersGone).toEqual(["Projects"]);
    expect(refsIn(batch.moves, "Work")).toEqual(["901:1", "901:2", "901:3"]);
    expect(refsIn(batch.deletes, "Projects")).toEqual([]);
    expect(batch.creates.filter((c) => c.locator.folder === "Work")).toEqual([]);
  });

  it("renamed past the former ceiling: its letters move before the old folder is retired", async () => {
    // Every admitted customer folder is now scanned, including `zz-renamed` on a no-LIST-STATUS
    // server. The old folder may be retired in the same pass because its replacement's creates
    // are present and correlate by Message-ID, so the move/delete contract stays intact.
    const own: Record<string, FakeFolder> = {};
    for (let i = 0; i < PASSIVE_FOLDERS_MAX_NO_STATUS; i++) own[`f${String(i).padStart(2, "0")}`] = folder([]);
    const server = { ...watched(), ...own, "zz-renamed": folder(mails("p", 3), 901n) };
    const client = makeClient(server);
    const batch = await pass(client, cursorOf({ ...watched(), Projects: projects, Empty: folder([]) }));
    expect(refsIn(batch.deletes, "Projects"), "a renamed letter must not be deleted").toEqual([]);
    expect(refsIn(batch.moves, "zz-renamed")).toEqual(["901:1", "901:2", "901:3"]);
    expect(batch.foldersGone?.slice().sort()).toEqual(["Empty", "Projects"]);
    expect(client.asked).toContain("Projects");
    // Once nothing listed goes unread, the same absence is believed again.
    const fewer = makeClient({ ...watched(), "zz-renamed": folder(mails("p", 3), 901n) });
    const next = await pass(fewer, cursorOf({ ...watched(), Projects: projects }));
    expect(next.foldersGone).toEqual(["Projects"]);
  });

  it("not asked while creates are owed, so a big rename cannot read as a delete", async () => {
    const renamed = folder(mails("p", 3), 901n);
    const client = makeClient({ ...watched(), Work: renamed });
    const batch = await pass(client, cursorOf({ ...watched(), Projects: projects }), { maxBatchMessages: 2 });
    expect(batch.hasBacklog).toBe(true);
    expect(client.asked).toEqual([]);
    expect(refsIn(batch.deletes, "Projects")).toEqual([]);
  });
});

describe("changesSince — a UIDVALIDITY reset with a letter deleted meanwhile", () => {
  const before = folder([{ uid: 1, id: "a@x" }, { uid: 2, id: "b@x" }, { uid: 3, id: "c@x" }], 100n);
  const after = folder([{ uid: 1, id: "a@x" }, { uid: 2, id: "b@x" }], 200n);

  it("a remembered Message-ID the whole re-read does not hold is proved gone at its old epoch", async () => {
    const batch = await pass(makeClient({ ...watched(), INBOX: after }), cursorOf({ ...watched(), INBOX: before }));
    expect(refsIn(batch.resetGone ?? [], "INBOX")).toEqual(["100:3"]);
    expect(refsIn(batch.moves, "INBOX")).toEqual(["200:1", "200:2"]);
    expect(refsIn(batch.deletes, "INBOX")).toEqual([]);
  });

  it("a re-read that does not answer for every UID proves nothing", async () => {
    const batch = await pass(makeClient({ ...watched(), INBOX: after }, { withholdHeaderUid: 2 }), cursorOf({ ...watched(), INBOX: before }));
    expect(batch.resetGone).toBeUndefined();
  });

  it("Sent's reset re-reads the whole folder, like every folder's, and the proof reads it too", async () => {
    // Sent once re-read only its newest letters after a reset (the old 2 000 bound, 1 here), so
    // `a@x` stayed behind at the old epoch. The whole folder is the mailbox now: both survivors
    // are re-paired at the new epoch, and only the letter the folder no longer holds is gone.
    const sentBefore = folder([{ uid: 1, id: "a@x" }, { uid: 2, id: "b@x" }, { uid: 3, id: "c@x" }], 100n);
    const sentAfter = folder([{ uid: 1, id: "a@x" }, { uid: 2, id: "b@x" }], 200n);
    const adapter = new ImapAdapter(
      { host: "x", port: 0, secure: false, auth: { user: "u", pass: "p" } },
      { client: makeClient({ ...watched(), Sent: sentAfter }) },
    );
    await adapter.connect();
    const batch = await adapter.changesSince(cursorOf({ ...watched(), Sent: sentBefore }));
    expect(refsIn(batch.resetGone ?? [], "Sent")).toEqual(["100:3"]);
    expect(refsIn(batch.moves, "Sent")).toEqual(["200:1", "200:2"]);
  });

  it("presence errs wide: a remembered Message-ID spelled in another case is still held", async () => {
    const upper = folder([{ uid: 1, id: "A@X" }, { uid: 2, id: "b@x" }, { uid: 3, id: "c@x" }], 100n);
    const batch = await pass(makeClient({ ...watched(), INBOX: after }), cursorOf({ ...watched(), INBOX: upper }));
    expect(refsIn(batch.resetGone ?? [], "INBOX")).toEqual(["100:3"]);
  });

  it("a letter filed elsewhere meanwhile is a move, not a delete", async () => {
    const batch = await pass(
      makeClient({ ...watched(), INBOX: after, Projects: folder([{ uid: 9, id: "c@x" }], 5n) }),
      cursorOf({ ...watched(), INBOX: before }),
    );
    expect(batch.resetGone).toBeUndefined();
    expect(refsIn(batch.moves, "Projects")).toEqual(["5:9"]);
  });
});

describe("changesSince — the pre-0.22 News row after the server rename", () => {
  const LEGACY = "ohmail/Reads";
  const residue = folder(mails("n", 2), 100n);
  const noNews = (): Record<string, FakeFolder> =>
    Object.fromEntries(Object.entries(watched()).filter(([p]) => p !== "ohmail/News"));

  it("asked by its own name, not through the pile resolver: gone, with deletes at its epoch", async () => {
    const client = makeClient({ ...watched(), "ohmail/News": folder(mails("n", 5), 100n) });
    const batch = await pass(client, cursorOf({ ...watched(), "ohmail/News": folder(mails("n", 5), 100n), [LEGACY]: residue }));
    expect(client.asked).toEqual([LEGACY]);
    expect(batch.foldersGone).toEqual([LEGACY]);
    expect(refsIn(batch.deletes, LEGACY)).toEqual(["100:1", "100:2"]);
  });

  it("still where News lives (not renamed yet): listed, never asked, kept", async () => {
    const client = makeClient({ ...noNews(), [LEGACY]: residue });
    const batch = await pass(client, cursorOf({ ...noNews(), [LEGACY]: residue }));
    expect(client.asked).toEqual([]);
    expect(batch.foldersGone).toBeUndefined();
    expect(refsIn(batch.deletes, LEGACY)).toEqual([]);
  });

  it("listed beside News: never asked, kept", async () => {
    const client = makeClient({ ...watched(), [LEGACY]: residue });
    const batch = await pass(client, cursorOf({ ...watched(), [LEGACY]: residue }));
    expect(client.asked).toEqual([]);
    expect(batch.foldersGone).toBeUndefined();
  });

  it("a NO for another cause keeps it; a lost user folder still goes", async () => {
    const kept = await pass(makeClient(watched(), { status: { no: "A" + "1 NO [NOPERM] Permission denied" } }),
      cursorOf({ ...watched(), [LEGACY]: residue }));
    expect(kept.foldersGone ?? []).toEqual([]);
    const client = makeClient(watched());
    const both = await pass(client, cursorOf({ ...watched(), [LEGACY]: residue, Projects: folder(mails("p", 1), 777n) }));
    expect(client.asked.sort()).toEqual(["Projects", LEGACY]);
    expect([...(both.foldersGone ?? [])].sort()).toEqual(["Projects", LEGACY]);
  });
});

describe("changesSince — a connection that closed mid-pass is not a run of empty folders", () => {
  const noConnection = () => Object.assign(new Error("Connection not available"), { code: "NoConnection" });
  const server = () => ({ ...watched(), INBOX: folder(mails("i", 2)), Sent: folder(mails("s", 2)) });

  it("a SELECT the closed connection refuses fails the pass, not reads as a missing folder", async () => {
    const client = Object.assign(makeClient(server()), { usable: true as boolean });
    const lock = client.getMailboxLock.bind(client);
    const failure = noConnection();
    let refusedFolder = "";
    client.getMailboxLock = async (path: string) => {
      // The server closes the link once INBOX is read; every later command is refused.
      if (path !== "INBOX") {
        refusedFolder = path;
        client.usable = false;
        throw failure;
      }
      return lock(path);
    };

    const cursor = cursorOf({ ...watched(), Sent: folder([]) });
    const batch = await pass(client, cursor);
    expect(batch.scanFailure).toBe(failure);
    expect(refusedFolder).not.toBe("");
    expect(batch.incompleteFolders).toEqual([refusedFolder]);
    expect(batch.newCursor.folders[refusedFolder]).toBeUndefined();
    expect(batch.foldersGone ?? []).toEqual([]);
    expect(batch.deletes).toEqual([]);
    expect(refsIn(batch.creates, "INBOX")).toEqual(["100:1", "100:2"]);
  });

  it("a SELECT the closed connection refuses rejects when there is no completed or later folder work", async () => {
    const client = Object.assign(makeClient({ INBOX: folder([]) }), { usable: true as boolean });
    const failure = noConnection();
    client.getMailboxLock = async () => {
      client.usable = false;
      throw failure;
    };
    await expect(pass(client, cursorOf({}))).rejects.toBe(failure);
  });

  it("a LIST refresh refused for a lost connection fails the pass, not keeps the old inventory", async () => {
    const client = makeClient(server());
    client.capabilities.set("LIST-STATUS", true);
    const list = client.list.bind(client);
    client.list = async (opts?: { statusQuery?: unknown }) => {
      if (opts?.statusQuery) throw noConnection();
      return list();
    };
    await expect(pass(client, cursorOf(watched()))).rejects.toMatchObject({ code: "NoConnection" });
  });
});

describe("changesSince — a folder renamed elsewhere while the import allowance is spent", () => {
  it("its letters are not deleted while the new folder's letters wait on the allowance", async () => {
    // The store remembers Projects; the server now holds the same letters as `Renamed`, a folder
    // wider than one window. With the history allowance spent the new folder reads nothing this
    // pass — it still OWES those creates, so the old folder must not read as gone (its letters
    // would be deleted instead of moved).
    const before = folder(mails("p", 8), 5n);
    const after = folder(mails("p", 8), 7n);
    const adapter = new ImapAdapter(
      { host: "x", port: 0, secure: false, auth: { user: "u", pass: "p" } },
      { client: makeClient({ ...watched(), Renamed: after }) },
    );
    await adapter.connect();
    (adapter as unknown as { importBudgetWindow: { startedAt: number; used: number } }).importBudgetWindow =
      { startedAt: Date.now(), used: IMPORT_BANDWIDTH_BUDGET_BYTES };
    const cursor = cursorOf({ ...watched(), Projects: before });
    cursor.knownWindows = { rows: 3, read: async () => ({ rows: [], release: () => undefined }) };
    const batch = await adapter.changesSince(cursor);
    expect(refsIn(batch.creates, "Renamed")).toEqual([]);
    expect(refsIn(batch.deletes, "Projects")).toEqual([]);
    expect(batch.foldersGone ?? []).not.toContain("Projects");
  });
});
