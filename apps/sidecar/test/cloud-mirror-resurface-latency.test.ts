import type {
  MailboxDTO,
  MessageDTO,
  MessageStateDTO,
  SnapshotResponse,
  SyncChange,
  SyncResponse,
  ThreadDTO,
} from "@ohmail/wire";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { changeLog, messageStates } from "@trafficflow/db/mail";
import { dbFor, syncService, type ServiceContext } from "@trafficflow/services/mail";
import {
  RESURFACE_FAST_POLLS_PER_HOUR, RESURFACE_WATCH_MS, createResurfaceWatch, resurfaceWatchDelay,
} from "@trafficflow/core/drain-policy";
import { MemoryMirrorStore, ohboxView, type SyncResponse as ClientSyncResponse } from "@ohmail/client-engine";
import { openLocalDb, type OpenLocalDb } from "../src/db.js";
import { ensureLocalWorld, type LocalWorld } from "../src/identity.js";
import { createCloudMirror as makeCloudMirror } from "../src/cloud-mirror.js";
import type { CloudAuth } from "../src/cloud-auth.js";
import { hostedMailbox, mailboxList } from "./fixtures/hosted-mailbox.js";
import { freshDataDir } from "./_datadir.js";
import { idleSession } from "./fixtures/cloud-auth-double.js";
import { tearDown, tracked } from "./_teardown.js";

/**
 * A RESURFACED LETTER REACHES THE DESKTOP WITHIN SECONDS OF THE WEB.
 *
 * The web showed two letters under Resurfaced; the desktop beside it, on the same account, showed
 * none and an Earlier group a few hundred rows short, and showed them only more than a minute later.
 * Both resurfaces had happened days before (the hosted rows say so), so the desktop was not slow to
 * hear a flip: it was a copy opened after days away and catching up. Its resume lands the newest page
 * of mail first and then replays the backlog oldest-first, behind the bodies and the calendar, and a
 * pin on an OLDER letter — the very thing Resurfaced is for — only arrives with that replay. The other
 * half is the open desktop: with no wake stream the mirror spaces its polls out to a minute while
 * nothing changes, so a letter booked for nine came back up to a minute after the web showed it.
 *
 * Asserted through the window's own view: the local feed the window drains, applied to the engine's
 * store and read through the shipped `ohboxView`.
 *
 * Watched RED: without the states-first ask in `freshenStaleResume` the first case reads no
 * Resurfaced row at the body ask nor at the replay ask; without `resurfaceWatchDelay` in the
 * mirror's steady poll the second case lands the flip on the idle ladder, seconds after it.
 */

const CLOUD_ACCOUNT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CLOUD_MAILBOX = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const HOSTED_MAILBOXES: readonly MailboxDTO[] = [hostedMailbox(CLOUD_MAILBOX, "me@ohmail.test")];

const mirrors: ReturnType<typeof makeCloudMirror>[] = [];
const createCloudMirror = tracked(makeCloudMirror, mirrors);
const opens: OpenLocalDb[] = [];
const dirs: string[] = [];
afterEach(() => tearDown({ stop: [mirrors], close: opens, remove: dirs }));

async function standUp(): Promise<{ opened: OpenLocalDb; world: LocalWorld; cursorPath: string }> {
  const dataDir = await freshDataDir("ohmail-resurface-latency-");
  dirs.push(dataDir);
  const opened = await openLocalDb(dataDir);
  opens.push(opened);
  const world = await ensureLocalWorld(opened.db, { address: "me@ohmail.test", now: new Date() });
  return { opened, world, cursorPath: join(dataDir, "cloud-cursor.json") };
}

const iso = (ms: number): string => new Date(ms).toISOString();
const DAY = 24 * 3600_000;
/** A Thursday morning, a few days before the desktop comes back. */
const THURSDAY = Date.UTC(2026, 11, 3, 8, 14);

function change(type: SyncChange["type"], id: string, op: SyncChange["op"], seq: number, entity: unknown): SyncChange {
  return { type, op, id, seq, updatedAt: iso(THURSDAY), entity };
}

function syncPage(changes: SyncChange[], cursor: string, hasMore = false): SyncResponse {
  return {
    changes: {
      creates: changes.filter((c) => c.op === "create"),
      updates: changes.filter((c) => c.op === "update"),
      moves: changes.filter((c) => c.op === "move"),
      deletes: changes.filter((c) => c.op === "delete"),
    },
    cursor,
    hasMore,
    serverTime: iso(Date.now()),
  };
}

const snapshot = (changes: SyncChange[], asOfSeq: number): SnapshotResponse => ({
  asOfSeq, changes, nextCursor: null, window: { days: 90, minRows: 500 },
});

function threadDTO(id: string, at: number): ThreadDTO {
  return {
    id, accountId: CLOUD_ACCOUNT, subject: "Abrechnung", messageIds: [],
    participants: [{ name: "Caro", address: "caro@nowhere.test" }],
    lastMessageAt: iso(at), unreadCount: 0, muted: false, folder: "INBOX", updatedAt: iso(at),
  };
}

function messageDTO(id: string, threadId: string, at: number, triage: MessageStateDTO | null = null): MessageDTO {
  return {
    id, accountId: CLOUD_ACCOUNT, mailboxId: CLOUD_MAILBOX, threadId,
    messageIdHeader: `<${id}@sender.test>`, subject: "Abrechnung",
    from: { name: "Caro", address: "caro@nowhere.test" }, to: [{ name: null, address: "me@ohmail.test" }], cc: [],
    arrivedAt: iso(at), date: iso(at), folder: "INBOX", snippet: "anbei", unread: false, lastReadAt: iso(at),
    hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage, labels: [], remoteContent: "none", updatedAt: iso(at),
  };
}

const json = (v: unknown): Response =>
  new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });

const ctxFor = (opened: OpenLocalDb, world: LocalWorld): ServiceContext => ({
  db: dbFor(opened.db, world.accountId), accountId: world.accountId, userId: world.userId, sessionId: null,
  now: () => new Date(), requestId: "", ip: "", userAgent: undefined, origin: undefined,
});

/** What the window shows under Resurfaced right now: the local feed, applied, read by the shipped selector. */
async function windowResurfaced(opened: OpenLocalDb, world: LocalWorld): Promise<string[]> {
  const local = await syncService.getChanges(ctxFor(opened, world), { since: "0" });
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyResponse(local as unknown as ClientSyncResponse);
  return ohboxView(store).resurfaced.map((m) => m.id);
}

async function localState(opened: OpenLocalDb, messageId: string): Promise<string | null> {
  const [row] = await opened.db.select().from(messageStates).where(eq(messageStates.messageId, messageId));
  return row?.state ?? null;
}

describe("a resurfaced letter reaches the desktop within seconds of the web", () => {
  it("a copy opened days later shows a letter resurfaced meanwhile before the bodies and the backlog replay", async () => {
    const { opened, world, cursorPath } = await standUp();
    let clock = THURSDAY;
    const now = (): Date => new Date(clock);

    // An older letter this desktop already holds, read, standing in the Ohbox.
    const thread = randomUUID();
    const letter = randomUUID();
    const stateRow = randomUUID();
    // Newer mail that arrived while the desktop was closed: the resume's first page.
    const newThread = randomUUID();
    const newer = randomUUID();
    const resurfaced: MessageStateDTO = {
      messageId: letter, state: "resurfaced", bubbleUpAt: null,
      setAt: iso(THURSDAY + 9 * 3600_000), updatedAt: iso(THURSDAY + 9 * 3600_000),
    };

    let relaunched = false;
    const seen: { at: string; resurfaced: string[] }[] = [];
    const statePeeks: (string | null)[] = [];
    const auth: CloudAuth = {
      authedFetch: async (path: string) => {
        const q = new URLSearchParams(path.split("?")[1] ?? "");
        if (path.startsWith("/mailboxes")) return json(mailboxList(HOSTED_MAILBOXES));
        if (path.startsWith("/sync/snapshot")) {
          return json(relaunched
            ? snapshot([
              change("thread", newThread, "create", 4_800, threadDTO(newThread, clock - 3600_000)),
              change("message", newer, "create", 4_800, messageDTO(newer, newThread, clock - 3600_000)),
            ], 4_800)
            : snapshot([], 2));
        }
        if (path.startsWith("/messages/bodies")) {
          if (relaunched) seen.push({ at: "bodies", resurfaced: await windowResurfaced(opened, world) });
          return json({ items: [], nextCursor: null });
        }
        if (!path.startsWith("/sync")) return new Response("not found", { status: 404 });
        const types = q.get("types");
        const since = q.get("since") ?? "0";
        if (types === "rule") return json(syncPage([], since));
        // The states alone from the copy's cursor: what the hosted feed answers to `types=message_state`.
        if (types === "message_state") {
          statePeeks.push(q.get("peek"));
          return json(since === "c2"
            ? syncPage([change("message_state", stateRow, "update", 3_100, resurfaced)], "c3100")
            : syncPage([], since));
        }
        if (since === "0") {
          return json(syncPage([
            change("thread", thread, "create", 1, threadDTO(thread, THURSDAY)),
            change("message", letter, "create", 2, messageDTO(letter, thread, THURSDAY)),
          ], "c2"));
        }
        if (since === "c2") {
          // The backlog replay, oldest first: the pin rides in it, as it does on the hosted feed.
          seen.push({ at: "replay", resurfaced: await windowResurfaced(opened, world) });
          return json(syncPage([
            change("message_state", stateRow, "update", 3_100, resurfaced),
            change("message", letter, "update", 3_101, messageDTO(letter, thread, THURSDAY, resurfaced)),
            change("thread", newThread, "create", 4_799, threadDTO(newThread, clock - 3600_000)),
            change("message", newer, "create", 4_800, messageDTO(newer, newThread, clock - 3600_000)),
          ], "c4800"));
        }
        return json(syncPage([], since));
      },
      currentTokens: () => ({ accessToken: "a", refreshToken: "r" }),
      sealState: () => ({ sealed: true, reason: null }),
      ...idleSession,
    };

    // Thursday: the desktop takes in the letter and closes.
    await createCloudMirror({ db: opened.db, world, auth, cursorPath, now }).pullOnce();
    expect(await windowResurfaced(opened, world)).toEqual([]);

    // Monday: it opens again. The letter was resurfaced on another device meanwhile.
    clock = THURSDAY + 4 * DAY;
    relaunched = true;
    await createCloudMirror({ db: opened.db, world, auth, cursorPath, now }).pullOnce();

    const atReplay = seen.find((s) => s.at === "replay");
    expect(atReplay, "the resume never asked for its backlog").toBeDefined();
    expect(atReplay!.resurfaced, "the resurfaced letter waited for the oldest-first replay").toEqual([letter]);
    for (const s of seen.filter((x) => x.at === "bodies")) {
      expect(s.resurfaced, "the resurfaced letter waited behind the newest page's bodies").toEqual([letter]);
    }
    // And the copy converges as before: the replay still lands, and the letter stays pinned.
    expect(await localState(opened, letter)).toBe("resurfaced");
    expect(await windowResurfaced(opened, world)).toEqual([letter]);
    // ONCE: the replay carries the same state at the same seq, and the copy the states-first ask
    // already landed is skipped there — one write, one local change for the window to read.
    const stateChanges = await opened.db.select().from(changeLog).where(eq(changeLog.entityId, stateRow));
    expect(stateChanges, "the hosted state was applied twice, once per pass").toHaveLength(1);
    // A side read, said as one, so the hosted feed never takes it for this device having caught up.
    expect(statePeeks, "the states-first ask did not say it was a peek").toEqual(["1"]);
  });

  /**
   * THE EARLY STATE IS FORGOTTEN WHEN THE REPLAY TAKES ITS LETTER AWAY. The states-first ask lands
   * the state (10004); the replay then deletes the letter on one page (the state goes with it) and
   * restores it on the next, carrying the same state at 10004. Skipping that copy because it had
   * landed early left the restored letter with no state. Watched RED without the forget.
   */
  it("a letter deleted and restored across replay pages keeps the state that landed early", async () => {
    const { opened, world, cursorPath } = await standUp();
    let clock = THURSDAY;
    const now = (): Date => new Date(clock);
    const thread = randomUUID();
    const letter = randomUUID();
    const stateRow = randomUUID();
    const back: MessageStateDTO = {
      messageId: letter, state: "resurfaced", bubbleUpAt: null,
      setAt: iso(THURSDAY + 3600_000), updatedAt: iso(THURSDAY + 3600_000),
    };
    let relaunched = false;
    const auth: CloudAuth = {
      authedFetch: async (path: string) => {
        const q = new URLSearchParams(path.split("?")[1] ?? "");
        if (path.startsWith("/mailboxes")) return json(mailboxList(HOSTED_MAILBOXES));
        if (path.startsWith("/sync/snapshot")) return json(snapshot([], relaunched ? 10_004 : 2));
        if (path.startsWith("/messages/bodies")) return json({ items: [], nextCursor: null });
        const types = q.get("types");
        const since = q.get("since") ?? "0";
        if (types === "rule") return json(syncPage([], since));
        if (types === "message_state") {
          return json(since === "c2"
            ? syncPage([change("message_state", stateRow, "update", 10_004, back)], "c10004")
            : syncPage([], since));
        }
        if (since === "0") {
          return json(syncPage([
            change("thread", thread, "create", 1, threadDTO(thread, THURSDAY)),
            change("message", letter, "create", 2, messageDTO(letter, thread, THURSDAY)),
          ], "c2"));
        }
        if (since === "c2") {
          return json(syncPage([{ type: "message", op: "delete", id: letter, seq: 10_002, updatedAt: iso(clock) }], "c10002", true));
        }
        if (since === "c10002") {
          return json(syncPage([
            change("message", letter, "create", 10_003, messageDTO(letter, thread, THURSDAY, back)),
            change("message_state", stateRow, "update", 10_004, back),
          ], "c10004"));
        }
        return json(syncPage([], since));
      },
      currentTokens: () => ({ accessToken: "a", refreshToken: "r" }),
      sealState: () => ({ sealed: true, reason: null }),
      ...idleSession,
    };
    await createCloudMirror({ db: opened.db, world, auth, cursorPath, now }).pullOnce();
    clock = THURSDAY + 4 * DAY;
    relaunched = true;
    await createCloudMirror({ db: opened.db, world, auth, cursorPath, now }).pullOnce();
    expect(await localState(opened, letter), "the restored letter lost the state that had landed early").toBe("resurfaced");
    expect(await windowResurfaced(opened, world)).toEqual([letter]);
  });

  /**
   * A LATER FROM THE EARLY ASK HOLDS THE PULL. A 429 or 503 with `Retry-After` on the states-first
   * ask used to be swallowed: the replay went ahead at once and the next poll came on the ladder,
   * inside the time the server asked for. Watched RED without the rethrow.
   */
  it("a Retry-After on the states-first ask holds the replay and the next poll until the asked time", async () => {
    for (const status of [429, 503]) {
      const { opened, world, cursorPath } = await standUp();
      let clock = Date.now() - 4 * DAY;
      const now = (): Date => new Date(clock);
      const thread = randomUUID();
      const letter = randomUUID();
      let relaunched = false;
      const replays: number[] = [];
      const auth: CloudAuth = {
        authedFetch: async (path: string) => {
          const q = new URLSearchParams(path.split("?")[1] ?? "");
          if (path.startsWith("/mailboxes")) return json(mailboxList(HOSTED_MAILBOXES));
          if (path.startsWith("/sync/snapshot")) return json(snapshot([], 2));
          if (path.startsWith("/messages/bodies")) return json({ items: [], nextCursor: null });
          const types = q.get("types");
          const since = q.get("since") ?? "0";
          if (types === "rule") return json(syncPage([], since));
          if (types === "message_state" && relaunched) {
            return new Response("later", { status, headers: { "retry-after": "120" } });
          }
          if (since === "0") {
            return json(syncPage([
              change("thread", thread, "create", 1, threadDTO(thread, THURSDAY)),
              change("message", letter, "create", 2, messageDTO(letter, thread, THURSDAY)),
            ], "c2"));
          }
          if (relaunched) replays.push(Date.now());
          return json(syncPage([], since));
        },
        currentTokens: () => ({ accessToken: "a", refreshToken: "r" }),
        sealState: () => ({ sealed: true, reason: null }),
        ...idleSession,
      };
      await createCloudMirror({ db: opened.db, world, auth, cursorPath, now }).pullOnce();
      clock = Date.now();
      relaunched = true;
      const mirror = createCloudMirror({ db: opened.db, world, auth, cursorPath, now, idlePollLadderMs: [200, 400, 800, 1_600] });
      await mirror.start();
      await new Promise((r) => setTimeout(r, 2_000));
      expect(replays, `a ${status} on the early ask was followed by a pull inside its Retry-After`).toEqual([]);
    }
  });

  it("an erased account met by the states-first ask stops the mirror there, before the replay", async () => {
    const { opened, world, cursorPath } = await standUp();
    let clock = THURSDAY;
    const now = (): Date => new Date(clock);
    const thread = randomUUID();
    const letter = randomUUID();
    let relaunched = false;
    const replays: string[] = [];
    const auth: CloudAuth = {
      authedFetch: async (path: string) => {
        const q = new URLSearchParams(path.split("?")[1] ?? "");
        if (path.startsWith("/mailboxes")) return json(mailboxList(HOSTED_MAILBOXES));
        if (path.startsWith("/sync/snapshot")) return json(snapshot([], 2));
        if (path.startsWith("/messages/bodies")) return json({ items: [], nextCursor: null });
        const types = q.get("types");
        const since = q.get("since") ?? "0";
        if (types === "rule") return json(syncPage([], since));
        if (types === "message_state" && relaunched) {
          return new Response(JSON.stringify({ error: { code: "account_erased", message: "gone" } }), {
            status: 410, headers: { "content-type": "application/json" },
          });
        }
        if (since === "0") {
          return json(syncPage([
            change("thread", thread, "create", 1, threadDTO(thread, THURSDAY)),
            change("message", letter, "create", 2, messageDTO(letter, thread, THURSDAY)),
          ], "c2"));
        }
        replays.push(since);
        return json(syncPage([], since));
      },
      currentTokens: () => ({ accessToken: "a", refreshToken: "r" }),
      sealState: () => ({ sealed: true, reason: null }),
      ...idleSession,
    };
    await createCloudMirror({ db: opened.db, world, auth, cursorPath, now }).pullOnce();
    clock = THURSDAY + 4 * DAY;
    relaunched = true;
    const mirror = createCloudMirror({ db: opened.db, world, auth, cursorPath, now });
    await mirror.pullOnce();
    expect(mirror.accountErased(), "the erasure was swallowed by the states-first ask").toBe(true);
    expect(replays, "the mirror went on to replay an erased account").toEqual([]);
  });

  it("an open desktop picks up a booked letter's flip within one short poll, not on the idle ladder", async () => {
    const { opened, world, cursorPath } = await standUp();
    // The idle ladder, scaled down: quick steps after the first pull, then a long rest.
    const ladder = [200, 400, 800, 6_000] as const;
    const start = Date.now();
    const due = start + 3_000;
    // The organizer flips a little after the booked time, as the hosted pass does.
    const flipAt = due + 200;

    const thread = randomUUID();
    const letter = randomUUID();
    const stateRow = randomUUID();
    const booked: MessageStateDTO = {
      messageId: letter, state: "bubbled_up", bubbleUpAt: iso(due), setAt: iso(start), updatedAt: iso(start),
    };
    const back: MessageStateDTO = {
      messageId: letter, state: "resurfaced", bubbleUpAt: null, setAt: iso(flipAt), updatedAt: iso(flipAt),
    };
    let flipped = false;
    const auth: CloudAuth = {
      authedFetch: async (path: string) => {
        const q = new URLSearchParams(path.split("?")[1] ?? "");
        if (path.startsWith("/mailboxes")) return json(mailboxList(HOSTED_MAILBOXES));
        if (path.startsWith("/sync/snapshot")) return json(snapshot([], 3));
        if (path.startsWith("/messages/bodies")) return json({ items: [], nextCursor: null });
        if (!path.startsWith("/sync")) return new Response("not found", { status: 404 });
        const types = q.get("types");
        const since = q.get("since") ?? "0";
        if (types === "rule" || types === "message_state") return json(syncPage([], since));
        if (since === "0") {
          return json(syncPage([
            change("thread", thread, "create", 1, threadDTO(thread, start)),
            change("message", letter, "create", 2, messageDTO(letter, thread, start, booked)),
            change("message_state", stateRow, "update", 3, booked),
          ], "c3"));
        }
        if (since === "c3" && Date.now() >= flipAt) {
          flipped = true;
          return json(syncPage([
            change("message_state", stateRow, "update", 4, back),
            change("message", letter, "update", 5, messageDTO(letter, thread, start, back)),
          ], "c5"));
        }
        return json(syncPage([], since));
      },
      currentTokens: () => ({ accessToken: "a", refreshToken: "r" }),
      sealState: () => ({ sealed: true, reason: null }),
      ...idleSession,
    };

    const mirror = createCloudMirror({ db: opened.db, world, auth, cursorPath, idlePollLadderMs: ladder });
    await mirror.start();
    expect(await localState(opened, letter)).toBe("bubbled_up");

    let landedAt: number | null = null;
    while (Date.now() < start + 12_000) {
      if (await localState(opened, letter) === "resurfaced") { landedAt = Date.now(); break; }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(flipped, "the mirror never asked after the flip").toBe(true);
    expect(landedAt, "the flip never landed").not.toBeNull();
    // On the ladder the next ask after the flip is the long rest's, seconds later; armed for the
    // booked time it is one short step.
    expect(landedAt! - flipAt, "the flip landed on the idle ladder rather than at the booked time").toBeLessThan(2_000);
    expect(await windowResurfaced(opened, world)).toEqual([letter]);
  });

  it("the booked poll: armed for the time, short steps until the flip, nothing changed without a booking", () => {
    const step = 8_000;
    const now = Date.UTC(2026, 11, 7, 8, 59, 30);
    const nine = Date.UTC(2026, 11, 7, 9, 0);
    // No booking: the ladder's own delay.
    expect(resurfaceWatchDelay(60_000, [], now, step)).toBe(60_000);
    // Booked for thirty seconds from now: the poll is armed for it, never later than the ladder.
    expect(resurfaceWatchDelay(60_000, [nine], now, step)).toBe(30_000);
    expect(resurfaceWatchDelay(16_000, [nine], now, step)).toBe(16_000);
    // Past the time and not flipped yet (the copy opened just after it, or the organizer is late):
    // the short step, until the watch ends.
    expect(resurfaceWatchDelay(60_000, [nine], nine + 1_000, step)).toBe(step);
    expect(resurfaceWatchDelay(60_000, [nine], nine + RESURFACE_WATCH_MS, step)).toBe(step);
    expect(resurfaceWatchDelay(60_000, [nine], nine + RESURFACE_WATCH_MS + 1, step)).toBe(60_000);
    // A booking next week does not shorten today's poll.
    expect(resurfaceWatchDelay(60_000, [nine + 7 * DAY], now, step)).toBe(60_000);
  });

  /**
   * THE HOUR'S BUDGET, ACROSS BOOKINGS — an idle hour, no flip ever landing, no request time, a copy
   * already resting at a minute. No booking is its sixty polls; one booking adds its watch; twenty
   * bookings at once share one watch; twenty spread three minutes apart (which kept the short cadence
   * going all hour, 453 polls) stay inside the same bound. Watched RED with the budget removed.
   */
  it("an idle hour: bookings bring polls forward within one budget, however they are spread", () => {
    const hour = 60 * 60_000;
    const roundsIn = (booked: number[]): number => {
      const watch = createResurfaceWatch();
      let at = 0;
      let rounds = 0;
      while (at < hour) {
        at += watch.delay(60_000, booked, at, 8_000);
        rounds += 1;
      }
      return rounds;
    };
    const bound = 60 + RESURFACE_FAST_POLLS_PER_HOUR;
    expect(roundsIn([])).toBe(60);
    expect(roundsIn([60_000])).toBeLessThanOrEqual(bound);
    expect(roundsIn([90_000])).toBeLessThanOrEqual(bound);
    expect(roundsIn(Array.from({ length: 20 }, () => 60_000))).toBeLessThanOrEqual(bound);
    expect(roundsIn(Array.from({ length: 20 }, (_, i) => 60_000 + i * 180_000)), "staggered bookings kept the short cadence all hour")
      .toBeLessThanOrEqual(bound);
    // The budget does not starve a single booking: its time and its first steps are still brought forward.
    expect(roundsIn([60_000])).toBeGreaterThan(60);
  });
});

/**
 * A copy resumed four days later against a fake Cloud whose answers a case sets: the early states ask
 * is `early`, every other `/sync` ask is `replay`; both are recorded with the cursor they name.
 */
async function resumed(overrides: Partial<Parameters<typeof makeCloudMirror>[0]> = {}): Promise<{
  opened: OpenLocalDb; letter: string; thread: string; mirror: ReturnType<typeof makeCloudMirror>;
  requests: string[]; respond: (fn: (kind: string, since: string) => Promise<Response>) => void;
}> {
  const { opened, world, cursorPath } = await standUp();
  const letter = randomUUID();
  const thread = randomUUID();
  let boot = true;
  const requests: string[] = [];
  let answer: (kind: string, since: string) => Promise<Response> = async (_kind, since) => json(syncPage([], since));
  const auth: CloudAuth = {
    authedFetch: async (path: string) => {
      const q = new URLSearchParams(path.split("?")[1] ?? "");
      const kind = q.get("types") === "message_state" ? "early" : "replay";
      const since = q.get("since") ?? "0";
      if (path.startsWith("/mailboxes")) { if (!boot) requests.push("mailboxes"); return json(mailboxList(HOSTED_MAILBOXES)); }
      if (path.startsWith("/sync/snapshot")) { if (!boot) requests.push("snapshot"); return json(snapshot([], 3103)); }
      if (path.startsWith("/messages/bodies")) return json({ items: [], nextCursor: null });
      if (q.get("types") === "rule") return json(syncPage([], since));
      if (boot && since === "0") {
        return json(syncPage([
          change("thread", thread, "create", 1, threadDTO(thread, THURSDAY)),
          change("message", letter, "create", 2, messageDTO(letter, thread, THURSDAY)),
        ], "c2"));
      }
      if (!boot) requests.push(`${kind}:${since}`);
      return answer(kind, since);
    },
    currentTokens: () => ({ accessToken: "a", refreshToken: "r" }),
    sealState: () => ({ sealed: true, reason: null }),
    ...idleSession,
  };
  const config = { db: opened.db, world, auth, cursorPath };
  await createCloudMirror({ ...config, now: () => new Date(THURSDAY) }).pullOnce();
  boot = false;
  const mirror = createCloudMirror({ ...config, now: () => new Date(THURSDAY + 4 * DAY), pollIntervalMs: 10, ...overrides });
  return { opened, letter, thread, mirror, requests, respond: (fn) => { answer = fn; } };
}

describe("the early states read against a replay page that deletes and restores the letter", () => {
  /**
   * A DELETION THE SAME PAGE UNDOES IS NO DELETION. A page carrying the letter's delete and its
   * restore applies no delete (a delete loses to a later change in its page), so the state the early
   * read landed still stands, and its guard must too: forgotten on the raw delete, an older state on
   * the same page overwrote it and the window was told the state twice over. Watched RED with the
   * forget keyed on the raw delete rather than on the delete that applies.
   */
  it("keeps the early state when a restore on the same page cancels the delete", async () => {
    const { opened, letter, thread, mirror, respond } = await resumed();
    const id = randomUUID();
    const at = iso(THURSDAY);
    const flip = (seq: number, state: MessageStateDTO["state"]): SyncChange =>
      change("message_state", id, "update", seq, { messageId: letter, state, bubbleUpAt: null, setAt: at, updatedAt: at });
    const observations: (string | null)[] = [];
    respond(async (kind, since) => {
      if (kind === "early") return json(syncPage([flip(3100, "resurfaced")], "c3100"));
      if (since === "c2") {
        return json(syncPage([
          { type: "message", op: "delete", id: letter, seq: 3, updatedAt: at },
          change("message", letter, "create", 4, messageDTO(letter, thread, THURSDAY)),
          flip(5, "reply_later"),
        ], "c5", true));
      }
      if (since === "c5") {
        observations.push(await localState(opened, letter));
        return json(syncPage([flip(3100, "resurfaced")], "c3100"));
      }
      return json(syncPage([], since));
    });
    await mirror.pullOnce();
    expect(observations, "an older state on the restore's page overwrote the early one").toEqual(["resurfaced"]);
    expect(await opened.db.select().from(changeLog).where(eq(changeLog.entityId, id))).toHaveLength(1);
  });

  it("tells the window each hosted state once when the delete and the restore share a page", async () => {
    const { opened, letter, thread, mirror, respond } = await resumed();
    const id = randomUUID();
    const at = iso(THURSDAY);
    const state: MessageStateDTO = { messageId: letter, state: "resurfaced", bubbleUpAt: null, setAt: at, updatedAt: at };
    const flip = (seq: number): SyncChange => change("message_state", id, "update", seq, state);
    respond(async (kind, since) => {
      if (kind === "early") return json(syncPage([flip(5), flip(6)], "c6"));
      if (since === "c2") {
        return json(syncPage([
          { type: "message", op: "delete", id: letter, seq: 3, updatedAt: at },
          change("message", letter, "create", 4, messageDTO(letter, thread, THURSDAY)),
          flip(5), flip(6),
        ], "c6"));
      }
      return json(syncPage([], since));
    });
    await mirror.pullOnce();
    expect(await localState(opened, letter)).toBe("resurfaced");
    expect(await opened.db.select().from(changeLog).where(eq(changeLog.entityId, id)), "the window was told the state again")
      .toHaveLength(2);
  });
});

describe("a Retry-After met by the early states read holds every pull", () => {
  const expectReplayAtDeadline = async (replays: number[], refusedAt: number): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 1_300 - (performance.now() - refusedAt)));
    expect(replays, "one replay should start at the Retry-After deadline").toHaveLength(1);
    expect(replays[0]! - refusedAt).toBeGreaterThanOrEqual(900);
    expect(replays[0]! - refusedAt).toBeLessThanOrEqual(1_300);
  };

  it.each([
    { status: 429, activity: false },
    { status: 503, activity: false },
    { status: 429, activity: true },
    { status: 503, activity: true },
  ])("a $status defers a wake to the deadline (window activity: $activity)", async ({ status, activity }) => {
    const { mirror, requests, respond } = await resumed(activity
      ? { pollIntervalMs: undefined, idlePollLadderMs: [800, 60_000] }
      : { pollIntervalMs: 2_500 });
    let refusedAt = 0;
    const replays: number[] = [];
    respond(async (kind, since) => {
      if (kind === "early" && refusedAt === 0) {
        refusedAt = performance.now();
        return new Response(null, { status, headers: { "retry-after": "1" } });
      }
      if (kind === "replay") replays.push(performance.now());
      return json(syncPage([], since));
    });
    await expect(mirror.pullOnce()).rejects.toThrow();
    const before = [...requests];

    // Deliver the first timer callback just before its monotonic deadline, as timer rounding can.
    const setTimer = globalThis.setTimeout;
    const earlyTimer = vi.spyOn(globalThis, "setTimeout").mockImplementationOnce(
      (callback, delay, ...args) => setTimer(callback, Math.max(0, (delay ?? 0) - 30), ...args),
    );
    try {
      mirror.kick();
      expect(earlyTimer).toHaveBeenCalledOnce();
    } finally {
      earlyTimer.mockRestore();
    }

    if (activity) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      mirror.personSeen();
    }
    expect(requests).toEqual(before);
    await expectReplayAtDeadline(replays, refusedAt);
  });

  it.each([429, 503])("a fresh wake after a %s hold supersedes a late deferred timer", async (status) => {
    const { mirror, requests, respond } = await resumed({ pollIntervalMs: 10_000 });
    let refused = false;
    respond(async (kind, since) => {
      if (kind === "early" && !refused) {
        refused = true;
        return new Response(null, { status, headers: { "retry-after": "1" } });
      }
      return json(syncPage([], since));
    });
    await expect(mirror.pullOnce()).rejects.toThrow();
    const before = requests.length;
    const setTimer = globalThis.setTimeout;
    let deliverLate: (() => void) | undefined;
    const delivery = vi.spyOn(globalThis, "setTimeout").mockImplementationOnce((callback, delay) => {
      deliverLate = () => callback();
      return setTimer(callback, (delay ?? 0) + 60_000);
    });
    try {
      mirror.kick();
      expect(delivery).toHaveBeenCalledOnce();
    } finally {
      delivery.mockRestore();
    }

    await new Promise<void>((resolve) => setTimeout(resolve, 1_070));
    expect(requests).toHaveLength(before);
    mirror.kick();
    await vi.waitFor(() => {
      expect(requests.slice(before)).toContain("replay:c2");
      expect(mirror.draining()).toBe(false);
    });
    deliverLate!();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(requests.slice(before).filter((request) => request === "mailboxes")).toHaveLength(1);
    expect(mirror.draining()).toBe(false);
  });

  it("coalesces wakes queued during an echo and replays once at its Retry-After deadline", async () => {
    let clock = THURSDAY;
    const { mirror, requests, respond } = await resumed({ pollIntervalMs: 60_000, now: () => new Date(clock) });
    await mirror.start();
    clock += 4 * DAY;
    const before = requests.length;
    const replays: number[] = [];
    let refusedAt = 0;
    let queuedDuringPull = false;
    respond(async (kind, since) => {
      if (kind === "early" && refusedAt === 0) {
        refusedAt = performance.now();
        const response = new Response(null, { status: 429, headers: { "retry-after": "1" } });
        const readHeader = response.headers.get.bind(response.headers);
        response.headers.get = (name) => {
          if (name === "retry-after") queueMicrotask(() => {
            queuedDuringPull = mirror.draining();
            mirror.kick();
            mirror.kick();
          });
          return readHeader(name);
        };
        return response;
      }
      if (kind === "replay") replays.push(performance.now());
      return json(syncPage([], since));
    });

    expect(await mirror.awaitCloudSeq(999_999n, 350)).toBe(false);
    expect(queuedDuringPull).toBe(true);
    expect(requests.slice(before)).toEqual(["mailboxes", "early:c2"]);
    await expectReplayAtDeadline(replays, refusedAt);
  });

  /**
   * EVERY DOOR INTO A PULL WAITS: the schedule, a direct `pullOnce` (an echo, the start) and a wake
   * kick (the live stream's door). A kick inside the window is postponed to the deadline, never
   * dropped. Watched RED with `pullOnce` and `kick` not consulting the deadline.
   */
  it.each([429, 503])("after an early %s a direct pull and a wake kick ask nothing until the deadline", async (status) => {
    const { mirror, requests, respond } = await resumed();
    respond(async (kind, since) => kind === "early"
      ? new Response(null, { status, headers: { "retry-after": "120" } })
      : json(syncPage([], since)));
    await mirror.start();
    const initial = [...requests];
    expect(initial).toEqual(["snapshot", "mailboxes", "early:c2"]);
    await mirror.pullOnce().catch(() => undefined);
    expect(requests, "a direct pull started inside the Retry-After").toEqual(initial);
    mirror.kick();
    await new Promise((r) => setTimeout(r, 750));
    expect(requests, "a wake kick started a pull inside the Retry-After").toEqual(initial);
  });

  it("a kick inside the window is postponed to the deadline, not dropped", async () => {
    const { mirror, requests, respond } = await resumed();
    let refusals = 0;
    respond(async (kind, since) => {
      if (kind === "early" && refusals === 0) {
        refusals += 1;
        return new Response(null, { status: 429, headers: { "retry-after": "1" } });
      }
      return json(syncPage([], since));
    });
    const startedAt = performance.now();
    await mirror.start().catch(() => undefined);
    const initial = requests.length;
    mirror.kick();
    await new Promise((r) => setTimeout(r, 300));
    expect(requests.length, "the kick ran inside the window").toBe(initial);
    let resumedAt: number | null = null;
    while (performance.now() < startedAt + 5_000) {
      if (requests.length > initial) { resumedAt = performance.now(); break; }
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(resumedAt, "the postponed kick never ran").not.toBeNull();
    expect(resumedAt! - startedAt, "the postponed pull ran before the deadline").toBeGreaterThanOrEqual(900);
  });
});
