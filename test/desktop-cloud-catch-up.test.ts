import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import type { MessageDTO, SyncChange, SyncResponse } from "@ohmail/wire";
import {
  decodeSeqCursor,
  encodeSeqCursor,
  HttpAdapter,
  listSurface,
  MemoryMirrorStore,
  OhmailEngine,
} from "@ohmail/client-engine";
import { deriveMailState, seedGrowth } from "@ohmail/app-logic/mail-state";
import { DESKTOP_WINDOW } from "@ohmail/app-logic/session/store-windows";
import { createCloudSidecar, type CloudSidecar } from "../apps/sidecar/src/cloud-engine.js";
import { freshDataDir } from "../apps/sidecar/test/_datadir.js";
import { pgliteOf } from "../apps/sidecar/test/_store-client.js";
import { hostedMailbox, mailboxList } from "../apps/sidecar/test/fixtures/hosted-mailbox.js";

const account = randomUUID();
const mailbox = randomUUID();
const address = "reader@example.test";
const stamp = (): string => new Date().toISOString();
const reply = (value: unknown, status = 200, headers?: HeadersInit): Response =>
  Response.json(value, { status, headers });

function letter(subject: string): MessageDTO {
  const id = randomUUID();
  return {
    id,
    accountId: account,
    mailboxId: mailbox,
    threadId: null,
    messageIdHeader: `<${id}@example.test>`,
    subject,
    from: { name: null, address: "sender@example.test" },
    to: [{ name: null, address }],
    cc: [],
    arrivedAt: stamp(),
    date: stamp(),
    folder: "INBOX",
    snippet: "A letter",
    unread: true,
    lastReadAt: null,
    hasAttachments: false,
    attachmentCount: 0,
    sensitivity: {
      sensitive: false,
      category: null,
      no_ai: false,
      no_forward: false,
      no_kb: false,
      priority: false,
    },
    triage: null,
    labels: [],
    remoteContent: "none",
    updatedAt: stamp(),
  };
}

function change(entity: MessageDTO, seq: number, op: "create" | "update" = "create"): SyncChange {
  return { type: "message", id: entity.id, entity, seq, op, updatedAt: stamp() };
}

const sidecars: CloudSidecar[] = [];
const dirs: string[] = [];
const releases: (() => void)[] = [];
afterEach(async () => {
  for (const release of releases.splice(0)) release();
  for (const sidecar of sidecars.splice(0)) await sidecar.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function windowOnCopy({ empty = false, pauseHistory = true } = {}) {
  const held = letter("A letter already visible");
  const feed: SyncChange[] = empty ? [] : [change(held, 1), change(letter("Older mail"), 2)];
  const openingSeq = empty ? 0 : 2;
  const reachedHistory = Promise.withResolvers<void>();
  const finishHistory = Promise.withResolvers<void>();
  const finish = () => {
    pauseHistory = false;
    finishHistory.resolve();
  };
  releases.push(finish);
  let written = false;
  const host: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname === "/mailboxes") return reply(mailboxList([hostedMailbox(mailbox, address)]));
    if (url.pathname === "/sync/snapshot") {
      return reply({
        asOfSeq: openingSeq,
        changes: empty ? [] : [change(held, openingSeq)],
        nextCursor: null,
      });
    }
    if (url.pathname === "/sync") {
      const since = decodeSeqCursor(url.searchParams.get("since") ?? "0") ?? 0;
      const rules = url.searchParams.get("types") === "rule";
      const peek = url.searchParams.get("peek") === "1";
      if (!rules && !peek && since === 1 && pauseHistory) {
        reachedHistory.resolve();
        await finishHistory.promise;
      }
      const rows = rules ? [] : feed.filter((item) => item.seq > since).slice(0, since === 0 ? 1 : undefined);
      const current = new Map(feed.map(({ id, entity }) => [id, entity]));
      const liveRows = rows.map((row) => ({ ...row, entity: current.get(row.id) }));
      const head = feed.at(-1)?.seq ?? 0;
      const through = rows.at(-1)?.seq ?? head;
      return reply({
        changes: {
          creates: liveRows.filter((c) => c.op === "create"),
          updates: liveRows.filter((c) => c.op === "update"),
          moves: [],
          deletes: [],
        },
        cursor: encodeSeqCursor(through),
        hasMore: through < head,
        serverTime: stamp(),
      } satisfies SyncResponse);
    }
    if (url.pathname === "/messages/bodies") return reply({ items: [], nextCursor: null });
    if (url.pathname === "/messages" && init?.method === "PATCH") {
      const { unread } = (await new Response(init.body).json()) as { unread: boolean };
      const updated = { ...held, unread };
      const seq = (feed.at(-1)?.seq ?? 0) + 1;
      feed.push(change(updated, seq, "update"));
      written = true;
      return reply({ items: [updated] }, 200, { "x-sync-seq": String(seq) });
    }
    return reply({ error: { code: "not_found", message: "No such route" } }, 404);
  };
  const dir = await freshDataDir("ohmail-window-catch-up-");
  dirs.push(dir);
  const sidecar = await createCloudSidecar({
    dataDir: dir,
    cloudUrl: "https://cloud.test",
    address,
    tokens: { accessToken: "access", refreshToken: "refresh" },
    fetchImpl: host,
    pollIntervalMs: 3_600_000,
  });
  sidecars.push(sidecar);
  const bridge = (path: string, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${sidecar.sessionToken}`);
    return sidecar.handle(new Request(`http://sidecar${path}`, { ...init, headers }));
  };
  const engine = new OhmailEngine({
    adapter: new HttpAdapter({
      baseUrl: "",
      fetch: bridge,
      readWaitFor: async () => {},
      copyEchoLater: true,
    }),
    store: new MemoryMirrorStore(),
    storePolicy: DESKTOP_WINDOW,
  });
  const started = sidecar.start();
  await (pauseHistory ? reachedHistory.promise : started);
  await engine.start();
  return {
    engine,
    bridge,
    held,
    started,
    wasWritten: () => written,
    copiedThrough: async () => (await bridge("/sync?since=0&limit=1")).headers.get("x-ohmail-copy-seq"),
    failPull: () => pgliteOf(sidecar.db).exec("alter table change_log rename to unavailable_feed"),
    restorePull: () => pgliteOf(sidecar.db).exec("alter table unavailable_feed rename to change_log"),
    finish,
    arrive: ({ read = false } = {}) => {
      const fresh = letter("Mail that arrived during catch-up");
      feed.push(change(fresh, (feed.at(-1)?.seq ?? 0) + 1));
      if (read) feed.push(change({ ...fresh, unread: false }, (feed.at(-1)?.seq ?? 0) + 1, "update"));
      return fresh;
    },
  };
}

it(
  "shows a new arrival in the desktop window while history is still being copied",
  { timeout: 45_000 },
  async () => {
    const window = await windowOnCopy();
    expect(window.engine.read().get("message", window.held.id)).toBeDefined();
    const fresh = window.arrive();
    const begins = performance.now();
    let shown = false;
    while (!shown && performance.now() - begins < 2500) {
      await window.engine.syncOnce();
      shown = window.engine.read().get("message", fresh.id) !== undefined;
      if (!shown) await sleep(80);
    }
    expect(shown, "the replay is still held").toBe(true);
    expect(window.engine.copyCatchingUp()).toBe(true);
    expect(await window.copiedThrough()).toBe("1");
    window.finish();
    await window.started;
    await window.engine.syncOnce();
    expect(
      window.engine
        .read()
        .list<MessageDTO>("message")
        .filter((m) => m.id === fresh.id),
    ).toHaveLength(1);
    expect(window.engine.copyCatchingUp()).toBe(false);
  },
);

it(
  "shows a new arrival already read on another device while history is held",
  { timeout: 45_000 },
  async () => {
    const window = await windowOnCopy();
    const fresh = window.arrive({ read: true });

    await vi.waitFor(
      async () => {
        await window.engine.syncOnce();
        expect(window.engine.read().get<MessageDTO>("message", fresh.id)?.unread).toBe(false);
      },
      { timeout: 2500, interval: 80 },
    );
    expect(await window.copiedThrough()).toBe("1");

    window.finish();
    await window.started;
    await window.engine.syncOnce();
    expect(
      window.engine
        .read()
        .list<MessageDTO>("message")
        .filter((m) => m.id === fresh.id),
    ).toEqual([expect.objectContaining({ unread: false })]);
  },
);

it("keeps an empty desktop list withheld when its pull fails", async () => {
  const window = await windowOnCopy({ empty: true, pauseHistory: false });
  const input = {
    sync: { bootstrapping: false, failures: 0, terminal: false, refused: false, ownerLost: false },
    failureStreak: 2,
    mailboxes: null,
    mirrored: 0,
    pulled: 0,
    growth: seedGrowth(0),
    now: Date.now(),
    demo: false,
    scope: null,
    desktopWindow: true,
    freshness: await (await window.bridge("/mirror/freshness")).json(),
    engineFreshness: window.engine.freshness(),
  };
  const count = window.engine.read().list("message").length;
  expect(listSurface({ ...deriveMailState(input), count })).toBe("empty");

  await window.failPull();
  await expect(window.engine.syncOnce()).rejects.toThrow();
  await expect(window.engine.syncOnce()).rejects.toThrow();
  const state = deriveMailState({ ...input, sync: { ...input.sync, failures: 2 } });
  expect(state).toMatchObject({ key: "quiet", quietPull: true });
  expect(listSurface({ settled: state.settled, pending: state.owed, count })).toBe("skeleton");
  expect(listSurface({ settled: state.settled, pending: state.owed, count: 1 })).toBe("content");
  await window.restorePull();
  await window.engine.syncOnce();
  expect(listSurface({ ...deriveMailState(input), count })).toBe("empty");
});

it("confirms a read in the desktop window before its echo reaches the copy", async () => {
  const window = await windowOnCopy();
  const began = performance.now();
  const result = window.engine.mutate({ kind: "mark_seen", messageIds: [window.held.id], unread: false });
  expect(window.engine.read().get<MessageDTO>("message", window.held.id)?.unread).toBe(false);
  const early = await Promise.race([result, sleep(750, null)]);
  expect(window.wasWritten()).toBe(true);
  expect(early?.status, `window acknowledgement after ${Math.round(performance.now() - began)} ms`).toBe(
    "confirmed",
  );
  await window.engine.syncOnce();
  expect(window.engine.read().get<MessageDTO>("message", window.held.id)?.unread).toBe(false);
  window.finish();
  await window.started;
  await window.engine.syncOnce();
  expect(window.engine.read().get<MessageDTO>("message", window.held.id)?.unread).toBe(false);
});

it("does not restore an earlier read when the copy echoes a later unread", async () => {
  const window = await windowOnCopy();
  const { engine, held } = window;
  const read = (unread: boolean) => engine.mutate({ kind: "mark_seen", messageIds: [held.id], unread });
  expect((await read(false)).status).toBe("confirmed");
  expect((await read(true)).status).toBe("confirmed");
  expect(engine.read().get<MessageDTO>("message", held.id)?.unread).toBe(true);
  window.finish();
  await window.started;
  await engine.syncOnce();
  expect(engine.read().get<MessageDTO>("message", held.id)?.unread).toBe(true);
});
