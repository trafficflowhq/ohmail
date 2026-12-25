import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { ImapAdapter, parseRef } from "../../src/adapters/imap.js";
import type { ChangeBatch, FolderSkipPort, ImapCursor } from "../../src/adapters/imap-types.js";

/**
 ═══ A LARGE MAILBOX'S VISIT MAY LEAVE AN UNCHANGED FOLDER CLOSED ═══
 *
 * `folder-skip.ts` carries the argument for the short cut; this file is the part that watches the
 * adapter honour it: a visit whose letters come in windows (`cursor.knownWindows`), on a host that
 * tells a poll from a wake (`startHistorySweep`), on a CONDSTORE server. The fake is the way
 * `imap.provider-history.test.ts` drives `changesSince` — a real `ImapAdapter`, only the socket's
 * other end is ours — with the store's count (`held`) and the server's keys made to agree.
 *
 * Three folders, three letters each, every key the same on the server, in the LIST and in the
 * cursor: the quietest mailbox there is. What moves between the cases is only whether the port is
 * handed over, and whether the visit may leave folders closed.
 */

const QUIET = ["Archive", "Letters", "Travel"] as const;
const UIDS = [1, 2, 3];
const START = 1_800_000_000_000;

/** The host's half of the skip: a clock that stands still, a mode, and every answer it was told. */
function skipPort(mode: "shadow" | "on") {
  const state = { now: START, mode, notes: [] as string[] };
  const port: FolderSkipPort = {
    mode: () => state.mode,
    note: (event) => { state.notes.push(event); },
    now: () => state.now,
    memory: { swept: new Map(), proofs: new Map() },
  };
  return { state, port };
}

function fixture(port?: FolderSkipPort) {
  const clock = { now: START };
  /** Every folder SELECTed on this connection, in order — the observation "opened" means. */
  const selects: string[] = [];
  /** Every folder a FETCH ran in — a folder left closed is never fetched in. */
  const reads: string[] = [];
  const folderUids: Record<string, number[]> = {
    INBOX: UIDS, Archive: UIDS, Letters: UIDS, Travel: UIDS,
  };
  const selected = (path: string) => {
    const uids = folderUids[path] ?? [];
    return {
      path,
      uidValidity: 17n,
      uidNext: uids.length + 1,
      exists: uids.length,
      // An empty folder raises no HIGHESTMODSEQ, and a folder the skip cannot key stays open.
      highestModseq: uids.length > 0 ? 23n : 0n,
    };
  };
  const client = Object.assign(new EventEmitter(), {
    capabilities: new Map([["CONDSTORE", true], ["LIST-STATUS", true]]),
    mailbox: selected("INBOX"),
    async list(opts?: { statusQuery?: Record<string, boolean> }) {
      return ["INBOX", ...QUIET].map((path) => ({
        path,
        name: path,
        delimiter: "/",
        flags: new Set<string>(),
        ...(opts?.statusQuery
          ? { status: { messages: 3, uidNext: 4, uidValidity: 17n, highestModseq: 23n } }
          : {}),
      }));
    },
    async mailboxCreate(path: string) { return { path }; },
    async getMailboxLock(path: string) {
      selects.push(path);
      client.mailbox = selected(path);
      return { release() {} };
    },
    async mailboxOpen(path: string) { client.mailbox = selected(path); },
    async search(query: { uid?: string }) {
      const folder = client.mailbox.path;
      const [start, end] = (query.uid ?? "1:*").split(":");
      return (folderUids[folder] ?? []).filter(
        (uid) => uid >= Number(start) && (end === "*" || uid <= Number(end)),
      );
    },
    async status(path: string) { return { messages: (folderUids[path] ?? []).length }; },
    async fetchOne(value: string, _query: unknown, opts?: { uid?: boolean }) {
      const members = folderUids[client.mailbox.path] ?? [];
      const seq = opts?.uid ? members.indexOf(Number(value)) + 1 : Number(value);
      const uid = members[seq - 1];
      if (uid === undefined) return false;
      return { seq, uid };
    },
    async *fetch(set: string | number[], query: Record<string, unknown>) {
      const folder = client.mailbox.path;
      reads.push(folder);
      const uidSet = Array.isArray(set) ? new Set(set) : null;
      const ranges = typeof set === "string"
        ? set.split(",").map((part) => {
            const [start, end] = part.split(":");
            return [Number(start), end === "*" ? Infinity : Number(end ?? start)];
          })
        : [];
      const uids = (folderUids[folder] ?? []).flatMap((uid, index) => {
        const seq = index + 1;
        return (uidSet ? uidSet.has(uid) : ranges.some(([from, through]) => uid >= from! && uid <= through!))
          ? [{ uid, seq }] : [];
      });
      for (const { uid, seq } of uids) {
        // No flags stand, so the baseline the cursor carries (unread) agrees and nothing is a change.
        yield { uid, seq, ...(query.flags ? { flags: new Set<string>() } : {}) };
      }
    },
    async logout() {},
    close() {},
  });
  const adapter = new ImapAdapter(
    { host: "mail.example.test", port: 993, secure: false, auth: { user: "fixture", pass: "fixture" } },
    {
      client,
      ...(port === undefined ? {} : { folderSkip: port }),
      nowMs: () => clock.now,
    },
  );
  return { adapter, selects, reads };
}

/** Three folders whose sweep finished: every key agrees with what the server will state. */
function seededCursor(): ImapCursor {
  const folders: ImapCursor["folders"] = {};
  for (const folder of ["INBOX", ...QUIET]) {
    folders[folder] = {
      uidValidity: "17", uidNext: 4, highestModseq: "23", scanNextUid: 0,
      known: UIDS.map((uid) => ({ uid, messageId: `m${uid}@x`, seen: false })),
    };
  }
  return {
    folders,
    knownWindows: {
      rows: 512,
      read: async (_folder, _epoch, from, through) => ({
        rows: UIDS.filter((uid) => uid >= from && uid <= through)
          .map((uid) => ({ uid, messageId: `m${uid}@x`, seen: false })),
        release() {},
      }),
      // The store's own count, asked last: it agrees with the server's for every folder.
      held: async () => UIDS.length,
    },
  };
}

/** The host's merge of a batch into the next cursor — the way `imap.provider-history.test.ts` does it. */
function apply(cursor: ImapCursor, batch: ChangeBatch): ImapCursor {
  return {
    ...cursor,
    budgetStop: batch.budgetStop,
    folders: Object.fromEntries(
      Object.entries({ ...cursor.folders, ...batch.newCursor.folders }).map(([folder, state]) => [
        folder,
        {
          ...state,
          known: [
            ...(cursor.folders[folder]?.known ?? []),
            ...batch.creates
              .filter((change) => change.locator.folder === folder)
              .map((change) => ({
                uid: parseRef(change.locator.ref).uid,
                messageId: null,
                seen: change.seen,
              })),
          ],
        },
      ]),
    ),
  };
}

const POLL = { messages: 200, startHistorySweep: true };

describe("a large mailbox's visit may leave an unchanged folder closed", () => {
  it("with no port every folder is opened, as before", async () => {
    const { adapter, selects } = fixture();
    await adapter.connect();
    const cursor = seededCursor();
    const first = await adapter.changesSince(cursor, POLL);
    for (const folder of ["INBOX", ...QUIET]) expect(selects).toContain(folder);
    selects.length = 0;
    const second = await adapter.changesSince(apply(cursor, first), POLL);
    for (const folder of ["INBOX", ...QUIET]) expect(selects).toContain(folder);
    // Nothing was left closed on any word but the pass's own: notSeen stays at today's count.
    expect(first.notSeen).toBe(0);
    expect(second.notSeen).toBe(0);
    await adapter.close();
  });

  it("with the port on, a folder whose keys and count agree stays closed on the next pass, and the pass says that it did not see it", async () => {
    const { state, port } = skipPort("on");
    const { adapter, selects, reads } = fixture(port);
    await adapter.connect();
    const cursor = seededCursor();
    const first = await adapter.changesSince(cursor, POLL);
    // The first poll reads every folder: the sweep begins under the answer each folder got.
    for (const folder of ["INBOX", ...QUIET]) expect(selects).toContain(folder);
    selects.length = 0;
    reads.length = 0;
    state.notes.length = 0;
    const second = await adapter.changesSince(apply(cursor, first), POLL);
    // Nothing was read in them, and the two the LIST judged were not even opened.
    for (const folder of ["INBOX", ...QUIET]) expect(reads).not.toContain(folder);
    expect(selects).not.toContain("Archive");
    expect(selects).not.toContain("Letters");
    expect(state.notes).toContain("skipped");
    // The pass says it did not see them, and their cursors keep every key they were judged by.
    expect(second.notSeen!).toBeGreaterThanOrEqual(1);
    expect(second.newCursor.folders.Archive).toMatchObject({
      uidValidity: "17", uidNext: 4, highestModseq: "23",
    });
    await adapter.close();
  });

  it("a pass that looks again for a missing letter opens every folder", async () => {
    const { state, port } = skipPort("on");
    const { adapter, selects } = fixture(port);
    await adapter.connect();
    await adapter.changesSince(seededCursor(), {
      messages: 200, startHistorySweep: false, lookAgain: new Map([["Archive", [2]]]),
    });
    for (const folder of ["INBOX", ...QUIET]) expect(selects).toContain(folder);
    // The skip was never consulted: a letter may lie in any of them, and only the server may say.
    expect(state.notes).toEqual([]);
    await adapter.close();
  });

  it("in shadow every folder is opened, and the port is told which would have stayed closed", async () => {
    const { state, port } = skipPort("shadow");
    const { adapter, selects, reads } = fixture(port);
    await adapter.connect();
    await adapter.changesSince(seededCursor(), POLL);
    for (const folder of ["INBOX", ...QUIET]) {
      expect(selects).toContain(folder);
      expect(reads).toContain(folder);
    }
    // INBOX and the three customer folders: each was told it would have stayed closed.
    expect(state.notes.filter((note) => note === "same")).toHaveLength(4);
    await adapter.close();
  });
});