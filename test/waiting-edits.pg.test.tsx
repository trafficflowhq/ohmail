import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StaticKeyProvider } from "@trafficflow/core";
import { DraftFilesService, draftFilesTakenFor, draftFileStore } from "@trafficflow/services";
import { createWindowOutbox } from "../apps/sidecar/src/window-outbox.js";
import { WindowOutboxStore } from "../apps/desktop/src/window-outbox-store.js";
import { sha } from "../packages/api/test/_draft-files-world.js";
import { JSDOM } from "jsdom";
import type { EngineDraft, EngineMutation } from "@ohmail/wire";
import { IDBFactory } from "fake-indexeddb";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { useState, useSyncExternalStore } from "react";
import { act, renderHook } from "@testing-library/react/pure";
import { drafts } from "@trafficflow/db";
import { makeOwnedDb, type OwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { MIGRATED_DB_SETUP_BUDGET_MS, PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { apiRoutes, createApp, type ApiDeps } from "@trafficflow/api";
import { HttpAdapter, IndexedDbMirrorStore, OhmailEngine, OUTBOX_TYPE, type FetchLike } from "@ohmail/client-engine";
import { makeDeps, seedMailbox, seedMessage, seedSession } from "../packages/api/test/helpers.js";
import { eq } from "../packages/services/test/helpers.js";
import { phaseFor } from "@ohmail/app-logic/writing/mail-send";
import { sendLine } from "@ohmail/app-logic/writing/send-line";
import { AUTOSAVE_DELAY_MS } from "@ohmail/app-logic/writing/compose-autosave";
import { resetComposerForTest } from "@ohmail/app-logic/writing/compose";
import { useShellCompose, type ShellComposeInput } from "@ohmail/app-logic/writing/shell-compose";
import { COMPOSER_WORDS } from "../packages/app/src/mail/ground/writing-words.js";

const none = () => undefined;
function mountEditor(engine: OhmailEngine, scope: string, mailboxId: string, toast: ShellComposeInput["toast"]) {
  const subscribe = (notify: () => void) => engine.subscribe(notify);
  const readVersion = () => engine.read().version();
  const mailboxes = engine.read().list<ShellComposeInput["mailboxes"][number]>("mailbox");
  return renderHook(() => {
    useSyncExternalStore(subscribe, readVersion);
    const [view, go] = useState("drafts");
    const [replyTo, setReplyTo] = useState<string | null>(null);
    const reader = engine.read();
    const editor = useShellCompose({
      engine, reader, presented: reader, scope, route: { view }, go, replyTo, setReplyTo,
      openWithReply: (m) => setReplyTo(m.id), showLetter: none, drafts: reader.list<EngineDraft>("draft"),
      facts: null, mailboxes, ownAddresses: mailboxes.map((m) => m.address), fallbackMailboxId: mailboxId,
      consent: { signatures: {}, signaturesHtml: {}, signaturesKnown: true },
      t: (key) => key, words: COMPOSER_WORDS, toast, toastWithUndo: none,
      fr: null, setFr: none, setFrDone: none, setFrValues: none,
      mutateAndReport: async (m) => (await engine.mutate(m)).status === "confirmed",
      mailtoDraft: null, onMailtoDraftSeeded: undefined, draftReplyWire: "none",
    });
    return { editor, replyTo };
  });
}

async function until(ready: () => boolean) {
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(ready()).toBe(true);
  }, { timeout: 5000 });
}

const app = createApp(apiRoutes);
let owned: OwnedDb;
const newest = "The latest edit";

function desktopStore(scope: string, dataDir: string, released: boolean) {
  const door = createWindowOutbox({
    dataDir, owner: { address: null, base: "http://localhost" }, scope: () => scope,
    authorized: async () => true, log: none,
  });
  return {
    store: new WindowOutboxStore({
      scope, write: async (url, init) => {
        const request = new Request(new URL(url, "http://localhost"), init as RequestInit);
        if (released && request.method === "POST") {
          const { puts, deletes } = await request.clone().json();
          if ([...puts, ...deletes].some(({ type }) => !["outbox_entry", "outbox_abandoned"].includes(type)))
            return new Response(null, { status: 400 });
        }
        return door.handle(request);
      },
    }),
    async rows() {
      const response = await door.handle(new Request("http://localhost/local/window/outbox?scope=" + scope));
      return (await response.json()).rows;
    },
    clear: () => door.discard(),
  };
}

async function attach(adapter: HttpAdapter, draft: string) {
  const bytes = randomBytes(12);
  const id = randomUUID();
  const contentSha256 = sha(bytes);
  await adapter.draftFiles.announce(draft, {
    id, filename: "note.txt", contentType: "text/plain", sizeBytes: bytes.length, contentSha256,
  });
  await adapter.draftFiles.piece(draft, id, { piece: 0, contentBase64: bytes.toString("base64"), contentSha256 });
  return { id, bytes };
}

async function writing(action: string) {
  const delivered: string[] = [];
  let scheduled = 0;
  const { db, deps, clock } = await makeDeps(new Date(), {}, {
    db: owned.db,
    sendAdapter: async () => ({
      async send(m) { delivered.push(m.text ?? ""); return { providerMessageId: m.messageId ?? randomUUID() }; },
      async messageInSent() { return false; }, async close() {},
    }),
  });
  const { accountId, token } = await seedSession(db, { now: clock.now(), accessExpiresAt: new Date(clock.now().getTime() + 3 * 86400000) });
  const mailboxId = await seedMailbox(db, { accountId, folders: [{ folder: "INBOX" }] });
  const parent = action.includes("reply")
    ? await seedMessage(db, { accountId, mailboxId, folder: "INBOX", date: clock.now(), arrivedAt: clock.now() })
    : null;
  const files = action.includes("file");
  if (files) {
    vi.stubEnv("OHMAIL_DRAFT_FILES", "all");
    const pieces = new Map<string, Uint8Array>();
    const storage = draftFileStore(new StaticKeyProvider({ 1: randomBytes(32) }), {
      signUpload: async () => { throw new Error("unexpected upload"); },
      download: async (path) => pieces.get(path)!,
      put: async (path, bytes) => { pieces.set(path, bytes); },
      remove: async (paths) => { for (const path of paths) pieces.delete(path); },
    });
    deps.services = { ...deps.services!, draftFiles: new DraftFilesService(storage, draftFilesTakenFor(process.env.OHMAIL_DRAFT_FILES)) };
  }
  const desktop = action.includes("desktop");
  const dataDir = desktop ? await mkdtemp(join(tmpdir(), "outbox-")) : null;
  const factory = new IDBFactory();
  const answers: number[] = [];
  let offline = false;
  let skew = 0;
  const receipts: string[] = [];
  let hold: (() => Promise<void>) | undefined;
  let releaseLookup!: () => void;
  const lookup = new Promise<void>((resolve) => { releaseLookup = resolve; });
  const fetch: FetchLike = async (url, init) => {
    if (offline && init?.method !== "GET") throw new TypeError("fetch failed");
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    headers.set("authorization", `Bearer ${token}`);
    const asking = String(url).includes("undoCreate=");
    if (action.includes("hang") && asking) {
      receipts.push("waiting");
      await lookup;
    }
    if (action.includes("legacy") && asking) url = String(url).split("?")[0]!;
    const response = await app.handle(new Request(url, { ...init, headers }), {
      ...(deps as ApiDeps), session: null, idempotency: null,
    });
    if (asking) {
      const { undoCreate } = await response.clone().json();
      receipts.push(undoCreate === undefined ? "unsupported" : undoCreate === null ? "missing" : "found");
    }
    if (init?.method === "POST" && String(url).endsWith("/schedule") && response.ok) scheduled++;
    if (init?.method === "PUT" && hold && response.ok) await hold();
    if (init?.method === "DELETE" || init?.method === "PUT") answers.push(response.status);
    if (action.includes("unstamped") && response.headers.get("content-type")?.includes("application/json")) {
      const body = JSON.stringify(await response.json(), (name, value) => name === "savedBy" ? undefined : value);
      return new Response(body, response);
    }
    return response;
  };
  const engines = new Set<OhmailEngine>();
  let disk: ReturnType<typeof desktopStore> | null = null;
  async function start(reopen = false) {
    disk = dataDir ? desktopStore(accountId, dataDir, action.includes("released")) : null;
    const store = disk?.store ?? new IndexedDbMirrorStore({ owner: accountId, factory });
    const adapter = new HttpAdapter({ baseUrl: "http://localhost", fetch });
    const engine = new OhmailEngine({
      store, adapter, now: () => new Date(clock.now().getTime() + skew), outboxAutoReplay: desktop && reopen,
      ...(action.includes("hang") ? { outboxReplayDeadlineMs: 500, outboxHoldCeilingMs: 900 } : {}),
    });
    engines.add(engine);
    if (reopen) await engine.start();
    else await engine.syncOnce();
    return { engine, adapter };
  }
  function close(engine: OhmailEngine) {
    engines.delete(engine);
    engine.dispose();
    (engine.store as IndexedDbMirrorStore | WindowOutboxStore).close();
  }
  const { engine, adapter } = await start();
  const other = new HttpAdapter({ baseUrl: "http://localhost", fetch });
  const letter: Extract<EngineMutation, { kind: "draft_save" }> = {
    kind: "draft_save", draftId: null, mailboxId, subject: "Plans", body: "Original",
    to: [{ name: null, address: "sender@example.com" }], cc: [], bcc: [],
    ...(parent ? { inReplyToMessageId: parent.id } : {}),
  };
  const made = await engine.mutate(letter);
  const id = made.entityId!;
  const file = files ? await attach(adapter, id) : null;
  const edit = { ...letter, draftId: id, ifContentRevision: made.revision! };
  const row = (e: OhmailEngine) => e.read().get<EngineDraft>("draft", id)!;
  async function delay(body: string, next: string) {
    let release!: () => void, arrived!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const sent = new Promise<void>((resolve) => { arrived = resolve; });
    hold = async () => { arrived(); await held; };
    offline = false;
    const flush = engine.flushPending();
    await sent;
    offline = true;
    const newer = engine.mutate({ ...edit, body: next });
    release();
    await flush;
    expect((await newer).status).toBe("queued");
    hold = undefined;
    await engine.syncOnce();
    expect(engine.confirmedDraft(id)?.body).toBe(body);
  }
  return {
    engine, other, edit, id, file, row, delay, letter, delivered, answers, accountId, mailboxId, parent, clock, receipts,
    offset(hours: number) { skew = hours * 3600000; },
    diskRows: () => disk!.rows(), scheduled: () => scheduled,
    connect: () => { offline = false; }, disconnect: () => { offline = true; },
    loseAnswers(on: boolean) { hold = on ? async () => { throw new TypeError("fetch failed"); } : undefined; },
    rows: async () => (await db.select().from(drafts)).filter((row) => row.accountId === accountId),
    async waiting(fields: { html?: string; to?: { address: string; name: string }[] } = {}) {
      clock.advance(1000);
      const lost = action.includes("lost");
      if (action.includes("never left")) {
        offline = true;
        expect((await engine.mutate({ ...edit, body: "Never left" })).status).toBe("queued");
      }
      offline = !lost;
      if (lost) hold = async () => { throw new TypeError("fetch failed"); };
      const earlier = action.includes("rich")
        ? { ...edit, mailboxId: undefined, body: "Earlier", html: '<p class="extra">Earlier</p>' }
        : { ...edit, body: "Earlier", ...fields };
      expect((await engine.mutate(earlier)).status).toBe("queued");
      if (lost) {
        hold = undefined;
        offline = true;
        clock.advance(1000);
        if (action.includes("repeated")) {
          for (const body of ["Next", "Earlier", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight"])
            expect((await engine.mutate({ ...edit, body })).status).toBe("queued");
        }
        const body = action.includes("typed back") ? letter.body : newest;
        expect((await engine.mutate({ ...edit, body, html: null })).status).toBe("queued");
        if (action.includes("before sync")) {
          if (action.includes("expired")) clock.advance(2 * 86400000);
          offline = false;
          answers.length = 0;
          return { engine, adapter };
        }
        await engine.syncOnce();
      } else await delay("Earlier", newest);
      const expected = action.includes("signature") ? "Earlier\nBest" : action.includes("code") ? "    Earlier" : "Earlier";
      expect(engine.confirmedDraft(id)?.body).toBe(expected);
      if (action.includes("slow")) {
        clock.advance(26 * 3600000);
        skew = -4 * 3600000;
      }
      if (action.includes("upgrade")) {
        const [entry] = engine.store.entries<{ edits: string[] } & Record<string, unknown>>(OUTBOX_TYPE);
        const { id, key, mutation, edits, at, n, v } = entry!.entity;
        expect(edits.length).toBeGreaterThan(0);
        await engine.store.commitLocal([{ type: OUTBOX_TYPE, id: entry!.id, entity: { id, key, mutation, edits, at, n, v } }], []);
      }
      if (action.includes("expired")) clock.advance(2 * 86400000);
      if (action.includes("other")) {
        offline = false;
        const write = (body: string, html?: string) => other.mutate({
          ...edit, body, html, ifContentRevision: engine.confirmedDraft(id)!.contentRevision,
        }, { idempotencyKey: randomUUID() });
        if (action.includes("back")) {
          await write("Intervening");
          await engine.syncOnce();
          await write("Earlier");
        } else if (action.includes("format")) await write("Earlier", "<p><strong>Earlier</strong></p>");
        else {
          const [before] = await db.select().from(drafts).where(eq(drafts.id, id));
          await write(action.includes("same") ? newest : "Another edit");
          // A server that does not know the column leaves it as it was.
          if (action.includes("released server")) await db.update(drafts).set({ savedBy: before!.savedBy }).where(eq(drafts.id, id));
        }
        await engine.syncOnce();
      }
      if (action.includes("live")) {
        offline = false;
        return { engine, adapter };
      }
      if (!action.includes("window")) close(engine);
      const restored = await start(true);
      offline = false;
      answers.length = 0;
      return restored;
    },
    async reopen(engine: OhmailEngine) {
      close(engine);
      return (await start(true)).engine;
    },
    async finish() {
      for (const e of engines) close(e);
      releaseLookup();
      await disk?.clear();
      if (dataDir) await rmdir(dataDir);
    },
  };
}

describe.skipIf(!(await realPgAvailable()))("edits after an unanswered save", () => {
  beforeAll(async () => {
    const dom = new JSDOM("", { url: "https://mail.example.invalid", pretendToBeVisual: true });
    vi.stubGlobal("window", dom.window);
    for (const name of ["document", "navigator", "localStorage", "sessionStorage", "Element", "HTMLElement",
      "Node", "StorageEvent", "MutationObserver", "requestAnimationFrame", "cancelAnimationFrame"] as const)
      vi.stubGlobal(name, dom.window[name]);
    await runMigrations(PG_TEST_URL);
    owned = makeOwnedDb(PG_TEST_URL);
  }, MIGRATED_DB_SETUP_BUDGET_MS);
  afterAll(async () => { await owned?.close(); window.close(); vi.unstubAllGlobals(); });

  afterEach(async () => {
    vi.unstubAllEnvs(); resetComposerForTest();
    window.localStorage.clear();
  });

  it("keeps both versions after a lost answer and another edit", async () => {
    const w = await writing("lost other");
    try {
      const { engine } = await w.waiting();
      const shown = w.row(engine);
      const base = { draftId: w.id, ifContentRevision: shown.contentRevision };
      const discard = await engine.mutate({ kind: "draft_discard", ...base });
      expect(discard.error?.code).toBe("draft_changed");
      const send = await engine.mutate({
        kind: "mail_send", ...base, inReplyTo: null, mailboxId: w.mailboxId, subject: w.edit.subject,
        body: newest, to: w.edit.to,
      });
      expect(send.status).toBe("rolled_back");
      expect(w.delivered).toEqual([]);
      w.clock.advance(60000);
      await engine.flushPending();
      const rows = await w.rows();
      expect(rows).toHaveLength(2);
      expect(rows.find((row) => row.id === w.id)?.body).toBe("Another edit");
      expect(rows.find((row) => row.id !== w.id)?.body).toBe(newest);
      const line = sendLine(phaseFor(send), false);
      expect(line?.key).toBe("statusDraftChanged");
    } finally { await w.finish(); }
  });

  it.each(["live", "other same", "other back", "delayed other back", "delayed other back live", "typed back", "rich", "other rich format"])(
    "uses the writer of the synced version even when words match (%s)", async (scenario) => {
      const w = await writing((scenario.startsWith("delayed") ? "" : "lost legacy ") + scenario);
      try {
        const { engine } = await w.waiting();
        const shown = w.row(engine);
        const saved = engine.confirmedDraft(w.id)!;
        const different = scenario.includes("other");
        expect(shown.contentRevision).toBe(different ? w.edit.ifContentRevision : saved.contentRevision);
        if (scenario === "delayed other back live") {
          const result = await engine.mutate({
            kind: "mail_send", draftId: w.id, ifContentRevision: shown.contentRevision, inReplyTo: null,
            mailboxId: w.mailboxId, subject: w.edit.subject, body: newest, to: w.edit.to,
          });
          expect(result.error?.code).toBe("draft_changed");
          expect(w.delivered).toEqual([]);
        }
        w.clock.advance(60000);
        await engine.flushPending();
        const rows = await w.rows();
        expect(rows).toHaveLength(different && !scenario.includes("same") ? 2 : 1);
        if (scenario.includes("other back")) expect(rows.find((row) => row.id === w.id)?.body).toBe("Earlier");
        if (scenario === "typed back") expect(rows.find((row) => row.id === w.id)?.body).toBe(w.letter.body);
        if (scenario.includes("format")) expect(rows.find((row) => row.id === w.id)?.html).toContain("<strong>");
        expect(rows.some((row) => row.body === shown.body)).toBe(true);
      } finally { await w.finish(); }
    },
  );

  it.each(["send", "discard", "replay", "expired replay", "receipt send", "receipt replay"])("handles a lost save before sync on %s", async (action) => {
    const w = await writing("lost before sync " + (action.includes("expired") ? "expired" : action.includes("receipt") ? "" : "legacy"));
    try {
      const { engine } = await w.waiting();
      const base = { draftId: w.id, ifContentRevision: w.row(engine).contentRevision };
      if (!action.includes("replay")) {
        const result = await engine.mutate(action === "discard" ? { kind: "draft_discard", ...base } : {
          kind: "mail_send", ...base, inReplyTo: null, mailboxId: w.mailboxId,
          subject: w.edit.subject, body: newest, to: w.edit.to,
        });
        expect(result.status).toBe(action === "receipt send" ? "confirmed" : "rolled_back");
      }
      await engine.flushPending();
      const rows = await w.rows();
      if (action.startsWith("receipt")) {
        expect(rows).toMatchObject([{ id: w.id, body: newest, status: action.endsWith("send") ? "sent" : "draft" }]);
      } else {
        expect(rows).toHaveLength(2);
        expect(rows).toContainEqual(expect.objectContaining({ id: w.id, body: "Earlier", status: "draft" }));
        expect(rows).toContainEqual(expect.objectContaining({ body: newest, status: "draft" }));
      }
      expect(w.delivered).toEqual(action === "receipt send" ? [newest] : []);
    } finally { await w.finish(); }
  });

  it("sends once when a second save lost its answer after the last sync", async () => {
    const w = await writing("lost live");
    try {
      const { engine } = await w.waiting();
      w.loseAnswers(true);
      expect((await engine.mutate({ ...w.edit, body: "Arrived too" })).status).toBe("queued");
      w.loseAnswers(false);
      expect((await w.rows())[0]!.body).toBe("Arrived too");
      w.disconnect();
      expect((await engine.mutate({ ...w.edit, body: "Final" })).status).toBe("queued");
      w.connect();
      const send = await engine.mutate({
        kind: "mail_send", draftId: w.id, ifContentRevision: w.row(engine).contentRevision, inReplyTo: null,
        mailboxId: w.mailboxId, subject: w.edit.subject, body: "Final", to: w.edit.to,
      });
      expect(send.status).toBe("confirmed");
      w.clock.advance(60000);
      await engine.flushPending();
      expect(w.delivered).toEqual(["Final"]);
      expect(await w.rows()).toMatchObject([{ id: w.id, body: "Final", status: "sent" }]);
    } finally { await w.finish(); }
  });

  it.each(["send", "save"])("one writer whose third save lost its answer too still has one letter, on %s", async (end) => {
    const w = await writing("lost live");
    try {
      // The first lost save is synced; the second and the third arrive after it, and their answers are lost as well.
      const { engine } = await w.waiting();
      w.loseAnswers(true);
      expect((await engine.mutate({ ...w.edit, body: "Arrived second" })).status).toBe("queued");
      expect((await engine.mutate({ ...w.edit, body: "Arrived third" })).status).toBe("queued");
      w.loseAnswers(false);
      expect(await w.rows()).toMatchObject([{ id: w.id, body: "Arrived third" }]);
      if (end === "save") {
        expect((await engine.mutate({ ...w.edit, body: "Final" })).status).toBe("confirmed");
        expect(await w.rows()).toMatchObject([{ id: w.id, body: "Final", status: "draft" }]);
        expect(engine.abandoned()).toEqual([]);
        return;
      }
      w.disconnect();
      expect((await engine.mutate({ ...w.edit, body: "Final" })).status).toBe("queued");
      w.connect();
      const send = await engine.mutate({
        kind: "mail_send", draftId: w.id, ifContentRevision: w.row(engine).contentRevision, inReplyTo: null,
        mailboxId: w.mailboxId, subject: w.edit.subject, body: "Final", to: w.edit.to,
      });
      expect(send.status).toBe("confirmed");
      w.clock.advance(60000);
      await engine.flushPending();
      expect(w.delivered).toEqual(["Final"]);
      expect(await w.rows()).toMatchObject([{ id: w.id, body: "Final", status: "sent" }]);
    } finally { await w.finish(); }
  });

  it("one writer whose earlier lost saves were settled by their receipt is not taken for another", async () => {
    const w = await writing("live");
    try {
      const { engine } = w;
      const lost = async (body: string) => {
        w.clock.advance(1000);
        w.loseAnswers(true);
        expect((await engine.mutate({ ...w.edit, body })).status).toBe("queued");
        w.loseAnswers(false);
      };
      await lost("One");
      await lost("Two");
      // The receipt settles them, and the queue is empty: the letter that knew their keys is gone.
      w.clock.advance(60000);
      await engine.flushPending();
      expect(engine.pendingMutations()).toEqual([]);
      await lost("Three");
      await lost("Four");
      expect(await w.rows()).toMatchObject([{ id: w.id, body: "Four" }]);
      expect((await engine.mutate({ ...w.edit, body: "Final" })).status).toBe("confirmed");
      expect(await w.rows()).toMatchObject([{ id: w.id, body: "Final", status: "draft" }]);
      expect(engine.abandoned()).toEqual([]);
    } finally { await w.finish(); }
  });

  it("a save answered late is this device's own after a restart too", async () => {
    const w = await writing("live");
    try {
      w.disconnect();
      expect((await w.engine.mutate({ ...w.edit, body: "Written without a line" })).status).toBe("queued");
      w.connect();
      w.clock.advance(60000);
      await w.engine.flushPending();
      await w.engine.syncOnce();
      const engine = await w.reopen(w.engine);
      // The editor still states the version from before the save.
      expect((await engine.mutate({ ...w.edit, body: newest })).status).toBe("confirmed");
      expect(engine.abandoned()).toHaveLength(0);
      expect(await w.rows()).toMatchObject([{ id: w.id, body: newest }]);
    } finally { await w.finish(); }
  });

  it("an answered save of this window is its own although its key is settled", async () => {
    const w = await writing("live");
    try {
      const saved = await w.engine.mutate({ ...w.edit, body: "Answered" });
      expect(saved.status).toBe("confirmed");
      await w.engine.syncOnce();
      w.disconnect();
      expect((await w.engine.mutate({ ...w.edit, body: newest })).status).toBe("queued");
      expect(w.row(w.engine).contentRevision).toBe(saved.revision);
      w.connect();
      w.clock.advance(60000);
      await w.engine.flushPending();
      expect(await w.rows()).toMatchObject([{ id: w.id, body: newest }]);
    } finally { await w.finish(); }
  });

  it.each(["same order", "reverse order", "fast clock"])("honours a refused send after sync, %s", async (scenario) => {
    const w = await writing("offline");
    try {
      const to = [...w.edit.to, { name: null, address: "team@example.com" }];
      w.disconnect();
      expect((await w.engine.mutate({ ...w.edit, body: "Earlier", to })).status).toBe("queued");
      expect((await w.engine.mutate({ ...w.edit, body: newest })).status).toBe("queued");
      w.connect();
      const other = await w.other.mutate({ ...w.edit, body: "Intervening" }, { idempotencyKey: randomUUID() });
      if (scenario === "reverse order") to.reverse();
      await w.other.mutate({ ...w.edit, ifContentRevision: other.revision!, body: "Earlier", to }, { idempotencyKey: randomUUID() });
      if (scenario === "fast clock") {
        w.clock.advance(22 * 3600000);
        w.offset(4);
      }
      const send = await w.engine.mutate({
        kind: "mail_send", draftId: w.id, ifContentRevision: w.edit.ifContentRevision, inReplyTo: null,
        mailboxId: w.mailboxId, subject: w.edit.subject, body: newest, to: w.edit.to,
      });
      expect(send.error?.code).toBe("draft_changed");
      expect(w.receipts).toEqual(["missing"]);
      await w.engine.syncOnce();
      expect(w.row(w.engine).contentRevision).toBe(w.edit.ifContentRevision);
      await w.engine.flushPending();
      const rows = await w.rows();
      expect(rows).toHaveLength(2);
      expect(rows.find((row) => row.id === w.id)).toMatchObject({ body: "Earlier", to });
      expect(rows.find((row) => row.id !== w.id)).toMatchObject({ body: newest, to: w.edit.to });
      expect(w.delivered).toEqual([]);
    } finally { await w.finish(); }
  });

  it.each(["send", "later", "discard", "autosave", "replay"])("keeps receipt handling without savedBy on %s", async (action) => {
    const w = await writing("lost unstamped");
    try {
      const { engine } = await w.waiting();
      const shown = w.row(engine);
      expect(shown.savedBy).toBeUndefined();
      expect(shown.contentRevision).toBe(engine.confirmedDraft(w.id)!.contentRevision);
      expect(shown.contentRevision).not.toBe(w.edit.ifContentRevision);
      const base = { draftId: w.id, ifContentRevision: shown.contentRevision };
      if (action === "replay") await engine.flushPending();
      else {
        const result = await engine.mutate(action === "discard" ? { kind: "draft_discard", ...base }
          : action === "autosave" ? { ...w.edit, ...base, body: "Another save" } : {
            kind: "mail_send", ...base, inReplyTo: null, mailboxId: w.mailboxId,
            subject: w.edit.subject, body: newest, to: w.edit.to,
            ...(action === "later" ? { sendAt: new Date(Date.now() + 86400000).toISOString() } : {}),
          });
        expect(result.status).toBe("confirmed");
      }
      const status = action === "send" ? "sent" : action === "later" ? "scheduled" : "draft";
      expect(await w.rows()).toMatchObject(action === "discard" ? [] : [
        { id: w.id, body: action === "autosave" ? "Another save" : newest, status },
      ]);
      expect(w.receipts).toEqual(["send", "later", "replay"].includes(action) ? ["found"] : []);
      expect(w.delivered).toEqual(action === "send" ? [newest] : []);
    } finally { await w.finish(); }
  });

  it("leaves the desktop outbox empty after creating offline, replaying and discarding", async () => {
    const w = await writing("desktop");
    try {
      await w.engine.store.commitLocal(Array.from({ length: 20_000 }, (_, index) => ({
        type: "draft_create_receipt", id: String(index), entity: { id: String(index), revision: "saved" },
      })), []);
      expect(await w.diskRows()).toHaveLength(0);
      w.disconnect();
      const created = await w.engine.mutate({ ...w.letter, body: newest });
      expect(created.status).toBe("queued");
      expect(await w.diskRows()).toHaveLength(1);
      w.connect();
      w.clock.advance(60000);
      await w.engine.flushPending();
      const made = w.engine.createdDraftOf(created.key)!;
      const result = await w.engine.mutate({
        kind: "draft_discard", draftId: made.id, ifContentRevision: made.revision!,
      });
      expect(result.status).toBe("confirmed");
      expect((await w.rows()).some((row) => row.id === made.id)).toBe(false);
      expect(await w.diskRows()).toHaveLength(0);
    } finally { await w.finish(); }
  });

  it("shows the last confirmed base under three successive edits", async () => {
    const w = await writing("chain");
    try {
      w.disconnect();
      expect((await w.engine.mutate({ ...w.edit, body: "First" })).status).toBe("queued");
      expect(w.row(w.engine).contentRevision).toBe(w.edit.ifContentRevision);
      for (const [before, after] of [["First", "Second"], ["Second", newest]] as const) {
        w.clock.advance(1000);
        await w.delay(before, after);
        expect(w.row(w.engine)).toMatchObject({
          body: after, contentRevision: w.engine.confirmedDraft(w.id)!.contentRevision,
        });
      }
    } finally { await w.finish(); }
  });

  it.each([
    "lost table send", "lost signature send", "lost code send", "lost quoted send", "lost upgrade window send",
    "lost slow send", "lost repeated send", "lost never left repeated send",
    "discard", "discard lost", "window discard", "window discard lost", "discard reply lost",
    "released desktop send", "released desktop later", "lost expired send", "lost expired later",
    "lost legacy send", "lost legacy later", "discard lost expired", "discard lost legacy",
    "lost legacy autosave", "discard lost file hang", "discard file and undo", "list discard lost", "desktop send", "desktop later",
  ])("%s uses the version this writer left", async (action) => {
    const w = await writing(action);
    let mounted: ReturnType<typeof mountEditor> | undefined;
    let undo: (() => void) | undefined;
    try {
      const html = action.includes("table") ? "<table><tr><td>Earlier</td></tr></table>"
        : action.includes("signature") ? '<p>Earlier</p><div><span style="color:red">Best</span></div>'
        : action.includes("code") ? '<pre data-ohmail-code="1">Earlier</pre>' : undefined;
      const quoted = action.includes("quoted") ? { ...w.edit.to[0]!, name: '"Support, Team"' } : undefined;
      const { engine, adapter } = await w.waiting(quoted ? { to: [quoted] } : html ? { html } : {});
      const saved = engine.confirmedDraft(w.id)!;
      if (html) expect(saved.html).not.toBe(html);
      if (quoted) expect(saved.to[0]!.name).not.toBe(quoted.name);
      const shown = w.row(engine);
      expect(shown.body).toBe(newest);
      expect(shown.contentRevision).toBe(saved.contentRevision);
      const view = mountEditor(engine, w.accountId, w.mailboxId, (_, opt) => { if (opt?.undo) undo = opt.onAction; });
      mounted = view;
      const now = () => view.result.current.editor;
      await act(async () => now().openDraft(shown));
      await until(() => w.parent ? view.result.current.replyTo === w.parent.id : now().compose.body === newest);
      if (w.file) expect(now().compose.attachments).toHaveLength(1);
      const later = action.includes("later");
      const appointment = later ? new Date(Date.now() + 7 * 86400000).toISOString() : undefined;
      await act(async () => {
        if (action.includes("autosave")) now().onComposeFields({ ...now().compose, body: "Written again" });
        else if (action.includes("list")) await now().discardDraftRow(w.id, shown, true);
        else if (w.parent) now().discardReply();
        else if (action.includes("discard")) now().discardCompose();
        else now().sendCompose(appointment);
      });
      const settled = async () => {
        w.clock.advance(60000);
        await act(async () => {
          await engine.flushPending();
          await new Promise((resolve) => setTimeout(resolve, AUTOSAVE_DELAY_MS + 200));
          await engine.flushPending();
        });
      };
      if (action.includes("hang")) {
        await until(() => !!undo && !now().compose.body);
        await act(async () => undo!());
        await until(() => now().compose.body === newest);
        await settled();
        expect(now().compose.body).toBe(newest);
        expect(now().compose.attachments).toHaveLength(1);
        expect(w.receipts).toEqual([]);
        expect(await w.rows()).toMatchObject([{ body: newest, status: "draft" }]);
        return;
      }
      await until(() => w.answers.length > 0);
      if (!action.includes("discard")) await settled();
      expect(w.answers).not.toContain(409);
      if (action.includes("autosave")) {
        expect(await w.rows()).toMatchObject([{ id: w.id, body: "Written again", status: "draft" }]);
      } else if (action.includes("discard")) {
        expect(w.answers).toEqual([204]);
        await until(() => !engine.confirmedDraft(w.id));
        w.clock.advance(60000);
        await act(async () => engine.flushPending());
        expect(await w.rows()).toHaveLength(0);
        expect(engine.abandoned()).toHaveLength(0);
        if (w.file) {
          expect(undo).toBeDefined();
          await act(async () => undo!());
          await until(() => now().compose.body === newest);
          await vi.waitFor(async () => expect(await w.rows()).toHaveLength(1), { timeout: 5000 });
          const [restored] = await w.rows();
          expect(restored!.body).toBe(newest);
          expect(restored!.id).not.toBe(w.id);
          const piece = await adapter.draftFiles.read(restored!.id, w.file.id, 0);
          expect(Buffer.from(piece.contentBase64, "base64")).toEqual(w.file.bytes);
        }
      } else {
        await vi.waitFor(async () => expect(await w.rows()).toMatchObject([
          { id: w.id, body: newest, status: later ? "scheduled" : "sent" },
        ]));
        // A later save may have arrived since the last sync: asked about once, as ever.
        expect(w.receipts.length).toBeLessThanOrEqual(1);
        expect(w.scheduled()).toBe(later ? 1 : 0);
        if (later) expect((await w.rows())[0]!.sendAt?.toISOString()).toBe(appointment);
        expect(w.delivered).toEqual(later ? [] : [newest]);
      }
    } finally {
      mounted?.unmount();
      await w.finish();
    }
  });
});
