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
import { HttpAdapter, IndexedDbMirrorStore, OhmailEngine, type FetchLike } from "@ohmail/client-engine";
import { FIXED_NOW, makeDeps, seedMailbox, seedMessage, seedSession, seedSessionFor } from "../packages/api/test/helpers.js";
import { resetComposerForTest } from "@ohmail/app-logic/writing/compose";
import { useShellCompose, type ShellComposeInput } from "@ohmail/app-logic/writing/shell-compose";
import { COMPOSER_WORDS } from "../packages/app/src/mail/ground/writing-words.js";

const none = () => undefined;
function mountEditor(engine: OhmailEngine, scope: string, mailboxId: string) {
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
      t: (key) => key, words: COMPOSER_WORDS, toast: none, toastWithUndo: none,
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
const local = "The original with the offline edit";
const remote = "The original with the online edit";

describe.skipIf(!(await realPgAvailable()))("opening a waiting draft", () => {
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
    resetComposerForTest();
    window.localStorage.clear();
  });

  const actions = ["send", "later", "autosave", "discard", "reply", "discard reply"];
  it.each(actions.flatMap((action) => [{ action, stamped: true }, { action, stamped: false }]))(
    "$action after a change made elsewhere (savedBy present: $stamped)",
    async ({ action, stamped }) => {
      const { db, deps, clock } = await makeDeps(new Date(), {}, {
        db: owned.db,
        sendAdapter: async () => ({
          async send(m) { return { providerMessageId: m.messageId ?? "sent" }; },
          async messageInSent() { return false; }, async close() {},
        }),
      });
      const first = await seedSession(db, { now: clock.now() });
      const { accountId, userId } = first;
      const second = await seedSessionFor(db, { accountId, userId, now: clock.now() });
      const mailboxId = await seedMailbox(db, { accountId, folders: [{ folder: "INBOX" }] });
      const parent = action.includes("reply")
        ? await seedMessage(db, { accountId, mailboxId, folder: "INBOX", date: FIXED_NOW, arrivedAt: FIXED_NOW })
        : null;
      let offline = false;
      const factory = new IDBFactory();
      const answers: number[] = [];
      let forked = false;
      const device = (token: string, storage = new IDBFactory()) => {
        const store = new IndexedDbMirrorStore({ owner: accountId, factory: storage });
        const fetch: FetchLike = async (url, init) => {
          if (offline) throw new TypeError("fetch failed");
          const headers = new Headers(init?.headers as HeadersInit | undefined);
          headers.set("authorization", `Bearer ${token}`);
          const result = await app.handle(new Request(url, { ...init, headers }), {
            ...(deps as ApiDeps), session: null, idempotency: null,
          });
          if (token === second.token && ["PUT", "DELETE"].includes(init?.method ?? "")) answers.push(result.status);
          if (token === second.token && init?.method === "POST" && String(url).endsWith("/drafts") && result.ok)
            forked = true;
          if (!stamped && result.headers.get("content-type")?.includes("application/json")) {
            const body = JSON.stringify(await result.json(), (name, value) => name === "savedBy" ? undefined : value);
            return new Response(body, result);
          }
          return result;
        };
        return new OhmailEngine({
          store, adapter: new HttpAdapter({ baseUrl: "http://localhost", fetch }),
          now: () => clock.now(), outboxAutoReplay: false,
        });
      };
      const a = device(first.token);
      let b = device(second.token, factory);
      const close = (engine: OhmailEngine) => {
        engine.dispose();
        (engine.store as IndexedDbMirrorStore).close();
      };
      let mounted: ReturnType<typeof mountEditor> | undefined;
      try {
        await a.syncOnce();
        const letter: Extract<EngineMutation, { kind: "draft_save" }> = {
          kind: "draft_save", draftId: null, mailboxId, subject: "Plans", body: "The original",
          to: [{ name: null, address: "sender@example.com" }], cc: [], bcc: [],
          ...(parent ? { inReplyToMessageId: parent.id } : {}),
        };
        const made = await a.mutate(letter);
        await b.syncOnce();
        const original = b.read().get<EngineDraft>("draft", made.entityId!)!;
        const update = { ...letter, draftId: original.id, ifContentRevision: original.contentRevision };
        expect((await a.mutate({ ...update, body: remote })).status).toBe("confirmed");
        offline = true;
        expect((await b.mutate({ ...update, body: local })).status).toBe("queued");
        offline = false;
        await b.syncOnce();
        close(b);
        b = device(second.token, factory);
        await b.start();
        expect(b.confirmedDraft(original.id)?.body).toBe(remote);
        const remoteRevision = b.confirmedDraft(original.id)!.contentRevision;
        const shown = b.read().get<EngineDraft>("draft", original.id)!;
        expect(shown.body).toBe(local);
        const w = mountEditor(b, accountId, mailboxId);
        mounted = w;
        const now = () => w.result.current.editor;
        await act(async () => now().openDraft(shown));
        await until(() => parent ? w.result.current.replyTo === parent.id : now().compose.body === local);
        await act(async () => {
          if (action === "discard reply") now().discardReply();
          else if (parent) now().sendReply(parent.id);
          else if (action === "discard") now().discardCompose();
          else if (action === "autosave") now().onComposeFields({ ...now().compose, body: local + " again" });
          else now().sendCompose(action === "later" ? new Date(Date.now() + 86400000).toISOString() : undefined);
        });
        await until(() => answers.length > 0);
        if (!stamped) {
          expect(shown.savedBy).toBeUndefined();
          expect(shown.contentRevision).not.toBe(original.contentRevision);
          expect(shown.contentRevision).toBe(remoteRevision);
          expect(answers).toEqual([action.startsWith("discard") ? 204 : 200]);
          await vi.waitFor(async () => {
            const rows = (await db.select().from(drafts)).filter((row) => row.accountId === accountId);
            const status = action === "autosave" ? "draft" : action === "later" ? "scheduled" : "sent";
            expect(rows).toMatchObject(action.startsWith("discard") ? [] : [{
              id: original.id, body: action === "autosave" ? local + " again" : local, status,
            }]);
          });
          return;
        }
        expect(answers).toEqual([409]);
        const keep = !action.startsWith("discard");
        if (keep) {
          await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
          clock.advance(60_000);
          await act(async () => b.flushPending());
          await until(() => forked);
        }
        const rows = (await db.select().from(drafts)).filter((row) => row.accountId === accountId);
        expect(rows.find((d) => d.id === original.id)).toMatchObject({ body: remote, status: "draft" });
        if (keep) expect(rows).toContainEqual(expect.objectContaining({
          body: action === "autosave" ? local + " again" : local, status: "draft",
        }));
        expect(shown.contentRevision).toBe(original.contentRevision);
      } finally {
        mounted?.unmount();
        close(a);
        close(b);
      }
    },
  );
});
