/**
 * A LETTER WITH LARGE FILES FROM THE PHONE, whole: the page's adapter, the bridge and the native door, with a server and
 * a storage that record what they were asked. The files go ahead of the letter to the address the server names, with
 * the ticket's own headers and nothing of the session's; the page never reads that address; the letter names the
 * files and carries none. Only a Cloud mail session has this road.
 */
import { IDBFactory, IDBKeyRange as FakeKeyRange } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MutationRejectedError, OUTBOX_TYPE } from "@ohmail/client-engine";
import type { EngineMutation } from "@ohmail/wire";
import type { ShellSession } from "../src/net/pairing";
import type { KeptRow, ShellConfig, ShellSetting } from "../src/shell/bridge-kinds";
import { BridgeHost } from "../src/shell/bridge-host";
import { Joiner } from "../src/shell/framing";
import { HttpDoor } from "../src/shell/http-door";
import { STAGED_TICKETS_KEPT, STAGED_UPLOAD_MS, StagedUploads } from "../src/shell/staged-uploads";
import type { ServerProfile } from "../src/state/servers";
import { createBridge, type Bridge } from "../web/src/bridge";
import { bridgeFetch, FILES_DEADLINE_MS } from "../web/src/bridge-fetch";
import { createPhoneEngine, phoneAdapter } from "../web/src/engine";
import { KeptIdbStore, type QueueKeeper } from "../web/src/kept-store";
import type { PagePort } from "../web/src/port";

const SCOPE = "p0123456789abcdef0123456789abcdef";
const STORAGE = "https://files.example.org/o";
const MIB = 1024 * 1024;

afterEach(() => vi.useRealTimers());

interface Call { readonly method: string; readonly path: string; readonly headers: Headers; readonly body: unknown }
interface Put { readonly url: string; readonly init: RequestInit }

/** One phone: a session of `flavor`, its server, the storage, and the page on the other side of the bridge. */
function phone(flavor: string, over: { put?: (put: Put) => Promise<Response>; send?: () => Response; ticket?: object; line?: { up: boolean } } = {}) {
  const calls: Call[] = [];
  const puts: Put[] = [];
  const read: string[] = [];
  const minted = new Map<string, string>();
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const lifetime = new AbortController();
  const answer = (call: Call): Response => {
    if (call.path === "/hello") return json({ product: "ohmail", features: {} });
    if (call.path === "/attachments/staging") {
      const key = call.headers.get("idempotency-key")!;
      const id = minted.get(key) ?? `ticket-${minted.size + 1}`;
      minted.set(key, id);
      return json({
        id, uploadUrl: `${STORAGE}/${id}?sig=signed`, uploadMethod: "PUT", uploadHeaders: { "x-storage-kind": "file" },
        expiresAt: "2027-01-01T00:00:00.000Z", ...over.ticket,
      });
    }
    if (call.path.endsWith("/send-attempt")) return json({ found: false });
    if (call.path.endsWith("/send")) return over.send?.() ?? json({ status: "sent", providerMessageId: "<id@x>" });
    if (call.path === "/drafts/d1") return json({ id: "d1", bcc: [], mailboxId: "mb-1", contentRevision: "r1" });
    if (call.path === "/sync") return json({ changes: { creates: [], updates: [], deletes: [], moves: [] }, next: "1", hasMore: false });
    return json({});
  };
  const session: ShellSession = {
    profile: { id: "a", origin: "https://mail.example.test", accountId: "acct-1", apiBase: null, flavor } as unknown as ServerProfile,
    bearer: null, fetch: async () => json({}),
    send: async (path, init) => {
      const call = {
        method: init?.method ?? "GET", path: path.split("?")[0]!, headers: new Headers(init?.headers),
        body: typeof init?.body === "string" ? JSON.parse(init.body) as unknown : init?.body,
      };
      if (over.line?.up === false) throw new TypeError("no line");
      calls.push(call);
      return answer(call);
    },
    ownerKey: "acct-1", standalone: flavor === "standalone", verifyIdentity: async () => ({ kind: "verified" }),
    boundAccount: () => (lifetime.signal.aborted ? null : "acct-1"), lifetime: lifetime.signal, leave: () => lifetime.abort(), oldCopy: null,
  };
  let live: { session: ShellSession; scope: string } | null = { session, scope: SCOPE };
  const door = new HttpDoor({
    live: () => live, ready: () => true,
    upload: async (url, init) => {
      const put = { url, init };
      puts.push(put);
      return over.put?.(put) ?? new Response(null, { status: 200 });
    },
  });
  const toPage = new Set<(text: string) => void>();
  const host = new BridgeHost({
    post: (_epoch, text) => queueMicrotask(() => { read.push(text); toPage.forEach((take) => take(text)); }),
    config: () => null, http: door, act: async () => ({}), openHeld: async () => false, ready: () => {}, place: () => {}, note: () => {},
    oldCopy: { page: async () => ({ refused: "notReady" as const }), done: async () => ({ refused: "notReady" as const }) },
  });
  host.begin("e1");
  /* The native view joins a large message before anything reads it. */
  const joiner = new Joiner("e1");
  const port: PagePort = {
    post: (text) => {
      const frame = JSON.parse(text) as { kind?: string };
      const data = frame.kind === "piece" || frame.kind === "joined" ? joiner.take(frame) : text;
      if (data !== null) host.receive({ epoch: "e1", origin: "https://appassets.androidplatform.net", mainFrame: true, data });
    },
    listen: (take) => (toPage.add(take), () => void toPage.delete(take)),
  };
  const bridge = createBridge(port, "e1");
  return { calls, puts, read, bridge, host, switchAway: () => { live = null; } };
}

const file = (name: string, bytes: number, fill = 1) =>
  ({ filename: name, contentType: "image/jpeg", contentBase64: Buffer.alloc(bytes, fill).toString("base64") });
const letter = (attachments: ReturnType<typeof file>[], more: object = {}): EngineMutation => ({
  kind: "mail_send", inReplyTo: null, draftId: "d1", mailboxId: "mb-1", subject: "The garden", body: "Two pictures.",
  to: [{ name: null, address: "peer@fake.test" }], attachments, ...more,
}) as EngineMutation;
const mail = (bridge: Bridge, setting: ShellSetting = "managed") => phoneAdapter({ app: "ohmail", scope: SCOPE, setting }, bridge);
const refusalOf = (sent: Promise<unknown>) =>
  sent.then(() => { throw new Error("the letter went"); }, (error: unknown) => error as MutationRejectedError);

describe("a letter with large files to the Cloud", () => {
  it("sends the files ahead to the address the server names, and the letter names them", async () => {
    const { calls, puts, read, bridge } = phone("managed");
    const photos = [file("one.jpg", 4 * MIB, 1), file("two.jpg", MIB, 2)];
    await mail(bridge).mutate(letter(photos), { idempotencyKey: "k1" });

    expect(puts.map((p) => p.url)).toEqual([`${STORAGE}/ticket-1?sig=signed`, `${STORAGE}/ticket-2?sig=signed`]);
    for (const [i, { init }] of puts.entries()) {
      expect(init).toMatchObject({ method: "PUT", headers: { "x-storage-kind": "file" }, credentials: "omit", redirect: "error" });
      expect(Buffer.from(init.body as Uint8Array).toString("base64") === photos[i]!.contentBase64).toBe(true);
    }
    const sent = calls.filter((c) => c.path === "/drafts/d1/send");
    expect(sent.map((c) => c.body)).toEqual([expect.objectContaining({ stagedAttachmentIds: ["ticket-1", "ticket-2"] })]);
    expect((sent[0]!.body as { attachments?: unknown }).attachments).toBeUndefined();
    expect(calls.map((c) => c.path)).not.toContain("/cloud/staged-upload/ticket-1");
    expect(read.some((text) => text.includes("files.example.org") || text.includes("signed"))).toBe(false);
  });

  it("leaves small files in the letter, as ever", async () => {
    const { calls, puts, bridge } = phone("managed");
    await mail(bridge).mutate(letter([file("small.jpg", MIB)]), { idempotencyKey: "k1" });
    expect(puts).toHaveLength(0);
    expect(calls.filter((c) => c.path === "/attachments/staging")).toHaveLength(0);
    expect((calls.find((c) => c.path === "/drafts/d1/send")!.body as { attachments: unknown[] }).attachments).toHaveLength(1);
  });

  it("does not send the letter when a file could not go up, and the next try uses the same ticket", async () => {
    let away = true;
    const { calls, puts, bridge } = phone("managed", {
      put: async () => { if (away) throw new TypeError("no line"); return new Response(null, { status: 200 }); },
    });
    const adapter = mail(bridge);
    expect(await refusalOf(adapter.mutate(letter([file("one.jpg", 4 * MIB)]), { idempotencyKey: "k1" })))
      .toMatchObject({ code: "staging_unreachable", retryable: true });
    expect(calls.some((c) => c.path === "/drafts/d1/send")).toBe(false);
    away = false;
    await adapter.mutate(letter([file("one.jpg", 4 * MIB)]), { idempotencyKey: "k1" });
    expect(puts.map((p) => p.url)).toEqual([`${STORAGE}/ticket-1?sig=signed`, `${STORAGE}/ticket-1?sig=signed`]);
    expect(calls.filter((c) => c.path === "/drafts/d1/send")).toHaveLength(1);
  });

  it("sends nothing when the person changes the account while a file goes up", async () => {
    let arrive!: () => void;
    const { calls, puts, bridge, switchAway } = phone("managed", {
      put: () => new Promise((resolve) => { arrive = () => resolve(new Response(null, { status: 200 })); }),
    });
    const sending = refusalOf(mail(bridge).mutate(letter([file("one.jpg", 4 * MIB)]), { idempotencyKey: "k1" }));
    await vi.waitFor(() => expect(puts).toHaveLength(1));
    switchAway();
    arrive();
    await sending;
    expect(calls.some((c) => c.path === "/drafts/d1/send")).toBe(false);
  });

  it.each([
    ["a plain address", { uploadUrl: "http://files.example.org/o/1" }],
    ["an address without a name", { uploadUrl: "https://10.0.0.8/o/1" }],
    ["a header that is no text", { uploadHeaders: { "x-storage-kind": 1 } }],
    ["another method", { uploadMethod: "DELETE" }],
    ["an id that is a path", { id: "../sync" }],
  ])("puts nothing at a ticket with %s, and hands the page no address", async (_, ticket) => {
    const { calls, puts, read, bridge } = phone("managed", { ticket });
    const refused = await refusalOf(mail(bridge).mutate(letter([file("one.jpg", 4 * MIB)]), { idempotencyKey: "k1" }));
    expect(refused.code).toBe("staging_failed");
    expect(puts).toHaveLength(0);
    expect(read.some((text) => text.includes("example.org") || text.includes("10.0.0.8"))).toBe(false);
    expect(calls.some((c) => c.path === "/drafts/d1/send")).toBe(false);
  });
});

describe("a letter with large files that waits for a line", () => {
  /** Native's file of waiting letters: it stays when the app and the page's own copy are gone. */
  function keeper() {
    const rows = new Map<string, KeptRow>();
    const kept: QueueKeeper = {
      rows: async () => [...rows.values()],
      write: async (puts, deletes) => {
        for (const [type, id] of deletes) rows.delete(`${type}:${id}`);
        for (const row of puts) rows.set(`${row.type}:${row.id}`, row);
        return true;
      },
    };
    return { kept, waiting: () => [...rows.values()].filter((row) => row.type === OUTBOX_TYPE) };
  }
  /** The app, opened: a new page over a new, empty copy, the same waiting letters and the given line. */
  async function opened(kept: QueueKeeper, up: boolean) {
    (globalThis as { IDBKeyRange?: unknown }).IDBKeyRange ??= FakeKeyRange;
    const line = { up };
    const server = phone("managed", { line });
    const store = new KeptIdbStore({ owner: SCOPE, factory: new IDBFactory() }, kept);
    const config = { app: "ohmail", scope: SCOPE, accountId: "acct-1", setting: "managed" } as ShellConfig;
    const { engine } = createPhoneEngine(config, server.bridge, store);
    await engine.start().catch(() => undefined);
    return { ...server, engine, end: () => { engine.dispose(); store.close(); } };
  }

  it("is kept with its files when the app is closed, and goes once, under the same key, when it is opened again", async () => {
    const { kept, waiting } = keeper();
    const photos = [file("one.jpg", 5 * MIB, 1), file("two.jpg", 5 * MIB, 2), file("three.jpg", 2 * MIB, 3)];
    const before = await opened(kept, false);
    expect((await before.engine.mutate(letter(photos))).status).toBe("queued");
    expect(before.puts).toHaveLength(0);
    before.end();
    expect(waiting()).toHaveLength(1);
    const { key } = (JSON.parse(waiting()[0]!.json) as { entity: { key: string } }).entity;

    const after = await opened(kept, true);
    await vi.waitFor(async () => {
      await after.engine.flushPending().catch(() => undefined);
      expect(waiting()).toHaveLength(0);
    }, { timeout: 20_000 });
    for (let i = 0; i < 3; i += 1) await after.engine.flushPending().catch(() => undefined);
    const sent = after.calls.filter((c) => c.path === "/drafts/d1/send");
    expect(sent.map((c) => [c.headers.get("idempotency-key"), (c.body as { stagedAttachmentIds?: string[] }).stagedAttachmentIds]))
      .toEqual([[key, ["ticket-1", "ticket-2", "ticket-3"]]]);
    expect(after.puts.map((p) => (p.init.body as Uint8Array).byteLength)).toEqual([5 * MIB, 5 * MIB, 2 * MIB]);
    after.end();
  }, 40_000);
});

describe("the road of a large file", () => {
  it.each(["selfhost", "desktop-host", "standalone"])("is not there for a session of kind %s", async (flavor) => {
    const { calls, puts, bridge } = phone(flavor);
    const page = bridgeFetch(bridge, SCOPE);
    expect((await page("/attachments/staging", { method: "POST", body: "{}" })).status).toBe(403);
    expect((await page("/cloud/staged-upload/ticket-1", { method: "PUT", body: new Uint8Array(3) })).status).toBe(403);
    expect([calls.length, puts.length]).toEqual([0, 0]);
  });

  it("takes a PUT for a ticket native holds and nothing else", async () => {
    const { calls, puts, bridge } = phone("managed");
    const page = bridgeFetch(bridge, SCOPE);
    const unknown = await page("/cloud/staged-upload/ticket-9", { method: "PUT", body: new Uint8Array(3) });
    expect([unknown.status, await unknown.json()]).toEqual([503, { error: { code: "staging_ticket_unknown" } }]);
    for (const [method, path] of [["GET", "/cloud/staged-upload/t"], ["POST", "/cloud/staged-upload/t"], ["PUT", "/cloud/staged-upload/a/b"],
      ["PUT", "/cloud/staged-upload/t?x=1"], ["PUT", "/cloud/other/t"]] as const) {
      expect((await page(path, { method, ...(method === "GET" ? {} : { body: "x" }) })).status, `${method} ${path}`).toBe(403);
    }
    expect([calls.length, puts.length]).toEqual([0, 0]);
  });

  it("ends with the page that asked, and by itself when the time is up", async () => {
    vi.useFakeTimers();
    const seen: AbortSignal[] = [];
    const uploads = new StagedUploads((_url, init) => new Promise((_, reject) => {
      seen.push(init.signal!);
      init.signal!.addEventListener("abort", () => reject(new Error("aborted")));
    }));
    const { id } = JSON.parse(uploads.keep(JSON.stringify({ id: "t", uploadUrl: `${STORAGE}/t` }))) as { id: string };
    const page = new AbortController();
    const cancelled = uploads.put(id, "x", page.signal);
    page.abort();
    expect(await cancelled).toMatchObject({ status: 503 });
    const slow = uploads.put(id, "x", new AbortController().signal);
    await vi.advanceTimersByTimeAsync(STAGED_UPLOAD_MS - 1);
    expect(seen.map((s) => s.aborted)).toEqual([true, false]);
    await vi.advanceTimersByTimeAsync(1);
    expect(await slow).toMatchObject({ status: 503, headers: expect.arrayContaining([["retry-after", "5"]]) });
  });

  it("keeps a bounded number of tickets, the newest, and lets one go once its file is up", async () => {
    const urls: string[] = [];
    const uploads = new StagedUploads(async (url) => { urls.push(url); return new Response(null, { status: 204 }); });
    for (let i = 0; i <= STAGED_TICKETS_KEPT; i += 1) uploads.keep(JSON.stringify({ id: `t${i}`, uploadUrl: `${STORAGE}/t${i}` }));
    const signal = new AbortController().signal;
    expect((await uploads.put("t0", "x", signal)).status).toBe(503);
    expect((await uploads.put("t1", "x", signal)).status).toBe(200);
    expect((await uploads.put("t1", "x", signal)).status).toBe(503);
    expect(urls).toEqual([`${STORAGE}/t1`]);
  });

  it("gives a request with files the time an upload may take, and any other the usual one", async () => {
    const asked: ({ deadlineMs?: number } | undefined)[] = [];
    const bridge = {
      request: async (_kind: string, _ask: object, opts?: { deadlineMs?: number }) => { asked.push(opts); return { status: 204, headers: [], body: null }; },
    } as unknown as Bridge;
    const page = bridgeFetch(bridge, SCOPE);
    await page("/drafts/d1/send", { method: "POST", body: JSON.stringify({ subject: "short" }) });
    await page("/drafts/d1/send", { method: "POST", body: JSON.stringify({ attachments: [file("a.jpg", MIB)] }) });
    await page("/cloud/staged-upload/t", { method: "PUT", body: new Uint8Array(MIB) });
    expect(asked.map((o) => o?.deadlineMs)).toEqual([undefined, FILES_DEADLINE_MS, FILES_DEADLINE_MS]);
    expect(FILES_DEADLINE_MS).toBeGreaterThan(STAGED_UPLOAD_MS);
  });
});
