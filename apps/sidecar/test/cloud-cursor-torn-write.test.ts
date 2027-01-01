import type { MessageDTO, SnapshotResponse, SyncChange, SyncResponse, ThreadDTO } from "@ohmail/wire";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openLocalDb, type OpenLocalDb } from "../src/db.js";
import { ensureLocalWorld, type LocalWorld } from "../src/identity.js";
import { enforceMirrorOwner, MIRROR_OWNER_FILE } from "../src/cloud-engine.js";
import { createCloudMirror as makeCloudMirror } from "../src/cloud-mirror.js";
import type { CloudAuth } from "../src/cloud-auth.js";
import { hostedMailbox, mailboxList } from "./fixtures/hosted-mailbox.js";
import { freshDataDir } from "./_datadir.js";
import { idleSession } from "./fixtures/cloud-auth-double.js";
import { tearDown, tracked } from "./_teardown.js";

/**
 * The cursor file is one the next launch depends on: a write a full disk or a power cut ends half
 * way must leave the last whole position. A file that cannot be read counts as a fresh install,
 * and the whole copy starts over. The record of whose copy it is stands beside it: one that cannot
 * be read names nobody, and the next launch throws the copy and the session away.
 */

/** The path whose next writes the disk refuses half way, in place or staged beside it; how many it met. */
let tornWriteFor: string | null = null;
let tornWrites = 0;

vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  /** A write to a descriptor is a write to its path. */
  const opened = new Map<number, string>();
  const refuse = (): never => {
    throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
  };
  return {
    ...real,
    openSync: ((path: unknown, ...rest: unknown[]) => {
      const fd = (real.openSync as (...a: unknown[]) => number)(path, ...rest);
      opened.set(fd, String(path));
      return fd;
    }) as typeof real.openSync,
    writeFileSync: ((path: unknown, data: unknown, ...rest: unknown[]) => {
      const text = typeof data === "string" ? data : String(data);
      if (tornWriteFor !== null) {
        const target = typeof path === "number" ? opened.get(path) : String(path);
        if (target !== undefined && (target === tornWriteFor || target.startsWith(`${tornWriteFor}.`))) {
          tornWrites += 1;
          (real.writeFileSync as (...a: unknown[]) => unknown)(
            path, text.slice(0, Math.floor(text.length / 2)), ...(rest as []),
          );
          return refuse();
        }
      }
      return (real.writeFileSync as (...a: unknown[]) => unknown)(path, data, ...rest);
    }) as typeof real.writeFileSync,
  };
});

const CLOUD_ACCOUNT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CLOUD_MAILBOX = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const HOSTED_MAILBOXES = [hostedMailbox(CLOUD_MAILBOX, "me@ohmail.test")];

const mirrors: ReturnType<typeof makeCloudMirror>[] = [];
const createCloudMirror = tracked(makeCloudMirror, mirrors);
const opens: OpenLocalDb[] = [];
const dirs: string[] = [];
afterEach(() => tearDown({ stop: [mirrors], close: opens, remove: dirs }));

const iso = (): string => new Date().toISOString();

function change(type: SyncChange["type"], id: string, op: SyncChange["op"], seq: number, entity?: unknown): SyncChange {
  return { type, op, id, seq, updatedAt: iso(), ...(entity !== undefined ? { entity } : {}) };
}

function syncPage(changes: SyncChange[], cursor: string, hasMore: boolean): SyncResponse {
  return {
    changes: {
      creates: changes.filter((c) => c.op === "create"),
      updates: changes.filter((c) => c.op === "update"),
      moves: changes.filter((c) => c.op === "move"),
      deletes: changes.filter((c) => c.op === "delete"),
    },
    cursor,
    hasMore,
    serverTime: iso(),
  };
}

function messageDTO(id: string, threadId: string): MessageDTO {
  return {
    id,
    accountId: CLOUD_ACCOUNT,
    mailboxId: CLOUD_MAILBOX,
    threadId,
    messageIdHeader: `<${id}@sender.test>`,
    subject: "Can we talk?",
    from: { name: null, address: "stranger@nowhere.test" },
    to: [{ name: null, address: "me@ohmail.test" }],
    cc: [],
    arrivedAt: iso(), date: iso(),
    folder: "ohmail/Screener",
    snippet: "we have not met before",
    unread: true,
    lastReadAt: null,
    hasAttachments: false,
    attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null,
    labels: [],
    remoteContent: "none",
    updatedAt: iso(),
  };
}

function threadDTO(id: string): ThreadDTO {
  return {
    id,
    accountId: CLOUD_ACCOUNT,
    subject: "Can we talk?",
    messageIds: [],
    participants: [{ name: null, address: "stranger@nowhere.test" }],
    lastMessageAt: iso(),
    unreadCount: 1,
    muted: false,
    folder: "ohmail/Screener",
    updatedAt: iso(),
  };
}

function snapshotPage(changes: SyncChange[], asOfSeq = 99): SnapshotResponse {
  return {
    asOfSeq,
    changes: changes.map((c) => ({ ...c, op: "create" as const, seq: asOfSeq })),
    nextCursor: null,
    window: { days: 90, minRows: 500 },
  };
}

const jsonRes = (v: unknown): Response =>
  new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });

const sinceOf = (path: string): string | null => new URLSearchParams(path.split("?")[1] ?? "").get("since");

/** A fake Cloud API that RECORDS every path asked, so the resume position is observable. */
function recordingAuth(sync: SyncResponse[], asked: string[]): CloudAuth {
  let s = 0;
  const empty = syncPage([], "end", false);
  return {
    authedFetch: async (path: string) => {
      asked.push(path);
      if (path.startsWith("/mailboxes")) return jsonRes(mailboxList(HOSTED_MAILBOXES));
      if (path.startsWith("/sync/snapshot")) return jsonRes(snapshotPage([]));
      const types = new URLSearchParams(path.split("?")[1] ?? "").get("types");
      if (path.startsWith("/sync") && types === "rule") return jsonRes(syncPage([], "0", false));
      if (path.startsWith("/sync") && types === "message_state") return jsonRes(syncPage([], sinceOf(path) ?? "0", false));
      if (path.startsWith("/sync")) return jsonRes(sync[s++] ?? empty);
      if (path.startsWith("/messages/bodies")) return jsonRes({ items: [], nextCursor: null });
      return new Response("not found", { status: 404 });
    },
    currentTokens: () => ({ accessToken: "a", refreshToken: "r" }),
    sealState: () => ({ sealed: true, reason: null }),
    ...idleSession,
  };
}

describe("the cursor file survives an interrupted write", () => {
  it("a cursor write a full disk ends half way does not send the next launch back to the beginning", async () => {
    const dataDir = await freshDataDir("ohmail-torn-cursor-");
    dirs.push(dataDir);
    const opened = await openLocalDb(dataDir);
    opens.push(opened);
    const world: LocalWorld = await ensureLocalWorld(opened.db, { address: "me@ohmail.test", now: new Date() });
    const db = opened.db;
    const cursorPath = join(dataDir, "cloud-cursor.json");

    // One landed page: the cursor file names its position, and the store holds the row.
    const t1 = randomUUID(); const m1 = randomUUID();
    const page1 = syncPage([
      change("thread", t1, "create", 1, threadDTO(t1)),
      change("message", m1, "create", 2, messageDTO(m1, t1)),
    ], "cursor-A", false);
    await createCloudMirror({ db, world, auth: recordingAuth([page1], []), cursorPath, now: () => new Date() }).pullOnce();
    expect(JSON.parse(readFileSync(cursorPath, "utf8"))).toMatchObject({ sync: "cursor-A" });

    // The disk fills up in the middle of the next write.
    const t2 = randomUUID(); const m2 = randomUUID();
    const page2 = syncPage([
      change("thread", t2, "create", 3, threadDTO(t2)),
      change("message", m2, "create", 4, messageDTO(m2, t2)),
    ], "cursor-B", false);
    tornWriteFor = cursorPath;
    tornWrites = 0;
    await createCloudMirror({ db, world, auth: recordingAuth([page2], []), cursorPath, now: () => new Date() })
      .pullOnce()
      .catch(() => undefined);
    tornWriteFor = null;
    expect(tornWrites, "no write of the cursor was met: this case proves nothing").toBeGreaterThan(0);
    expect(JSON.parse(readFileSync(cursorPath, "utf8"))).toMatchObject({ sync: "cursor-A" });

    const asked: string[] = [];
    await createCloudMirror({ db, world, auth: recordingAuth([], asked), cursorPath, now: () => new Date() }).pullOnce();

    const mixed = asked
      .filter((p) => p.startsWith("/sync") && !p.startsWith("/sync/snapshot"))
      .filter((p) => !["rule", "message_state"].includes(new URLSearchParams(p.split("?")[1] ?? "").get("types") ?? ""));
    const fromZero = mixed.filter((p) => {
      const s = sinceOf(p);
      return s === null || s === "" || s === "0";
    });
    expect(mixed.length, "the next launch asked for nothing").toBeGreaterThan(0);
    expect(fromZero, "the copy starts over").toEqual([]);
  });

  it("a write that would change nothing leaves the file as it is", async () => {
    const dataDir = await freshDataDir("ohmail-same-cursor-");
    dirs.push(dataDir);
    const opened = await openLocalDb(dataDir);
    opens.push(opened);
    const world: LocalWorld = await ensureLocalWorld(opened.db, { address: "me@ohmail.test", now: new Date() });
    const cursorPath = join(dataDir, "cloud-cursor.json");
    const now = new Date();
    const mirror = createCloudMirror({ db: opened.db, world, auth: recordingAuth([], []), cursorPath, now: () => now });
    await mirror.pullOnce();
    await mirror.pullOnce();
    const written = () => statSync(cursorPath, { bigint: true }).ctimeNs;
    const before = written();
    await mirror.pullOnce();
    expect(written(), "a quiet pull wrote the same words again").toBe(before);
  });
});

describe("the record of whose copy it is survives an interrupted write", () => {
  it("a launch a full disk ends leaves the copy, its place and the session to the next one", () => {
    const dir = mkdtempSync(join(realpathSync(tmpdir()), "ohmail-torn-owner-"));
    const kept = ["pgdata", "cloud-cursor.json", "cloud-tokens.seal"].map((name) => join(dir, name));
    const launch = () => enforceMirrorOwner(dir, "me@example.com", "https://api.ohmail.app");
    try {
      mkdirSync(kept[0]!);
      for (const file of kept.slice(1)) writeFileSync(file, "whole");
      // As an older version wrote it, without the account: this launch writes it anew.
      const record = JSON.stringify({ address: "me@example.com", base: "https://api.ohmail.app" });
      writeFileSync(join(dir, MIRROR_OWNER_FILE), record);

      tornWriteFor = join(dir, MIRROR_OWNER_FILE);
      tornWrites = 0;
      expect(launch).toThrow(/no space/);
      tornWriteFor = null;
      expect(tornWrites, "no write of the record was met: this case proves nothing").toBe(1);

      expect(readFileSync(join(dir, MIRROR_OWNER_FILE), "utf8")).toBe(record);
      expect(launch(), "the next launch took the copy for somebody else's").toBe(false);
      expect(kept.filter((file) => !existsSync(file))).toEqual([]);
    } finally {
      tornWriteFor = null;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
