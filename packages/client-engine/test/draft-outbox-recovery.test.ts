import { IDBFactory } from "fake-indexeddb";
import { expect, it, vi } from "vitest";
import { HttpAdapter, IndexedDbMirrorStore, MutationRejectedError, OhmailEngine, OUTBOX_ABANDONED_TYPE, OUTBOX_TYPE } from "@ohmail/client-engine";
import { FAKE_NOW, FakeStore } from "./helpers/fake-store.js";

it.each(["thread", "forward", "route", "historical", "waiting", "deleted"])(
  "reopens the durable outbox after a missing %s",
  async (reason) => {
    const factory = new IDBFactory();
    const open = () => new IndexedDbMirrorStore({ factory, owner: "writing" });
    const original = open();
    await original.load();
    const historical = reason === "historical";
    const deleted = reason === "deleted";
    const error = { status: 404, code: reason === "route" ? null : "not_found", message: deleted ? "message not found" : "Missing" };
    const mutation = deleted
      ? { kind: "mark_seen", messageIds: ["gone"], unread: false }
      : {
          kind: "draft_save", draftId: null, mailboxId: "mailbox", subject: "Plans",
          body: "The only copy of these words", to: [], cc: [], bcc: [],
          ...(reason === "forward" ? { forwardOfMessageId: "gone" } : { threadId: "gone" }),
        };
    await original.putLocal(historical ? OUTBOX_ABANDONED_TYPE : OUTBOX_TYPE, "change", {
      v: 3, id: "change", key: "change", n: 0, at: FAKE_NOW.getTime(), attempts: 0, mutation,
      ...(historical || reason === "waiting" ? { lastError: error } : {}),
    });
    original.close();
    const adapter = new FakeStore(0).adapter;
    const mutate = vi.spyOn(adapter, "mutate").mockRejectedValue(new MutationRejectedError(error.message, {
      status: error.status, code: error.code, retryable: false,
    }));
    for (let visit = 0; visit < 2; visit++) {
      const store = open();
      const engine = new OhmailEngine({ adapter, store, now: () => FAKE_NOW });
      await engine.hydrate();
      await engine.syncOnce();
      expect(store.entries(OUTBOX_TYPE)).toHaveLength(0);
      expect(engine.abandoned().map((row) => row.mutation)).toEqual(deleted ? [] : [mutation]);
      expect(store.entries(OUTBOX_ABANDONED_TYPE)).toHaveLength(deleted ? 0 : 1);
      store.close();
    }
    expect(mutate).toHaveBeenCalledTimes(historical ? 0 : 1);
  },
);

it.each([
  { status: 404, code: null, message: "Missing route" },
  { status: 200, code: "send_unverified", message: "Unconfirmed" },
])("does not submit a send found with $message on restart", async (lastError) => {
  const store = new IndexedDbMirrorStore({ factory: new IDBFactory(), owner: "sending" });
  await store.load();
  await store.putLocal(OUTBOX_TYPE, "send", {
    v: 3, id: "send", key: "send", n: 0, at: FAKE_NOW.getTime(), attempts: 1,
    mutation: { kind: "mail_send", draftId: null, mailboxId: "mailbox", subject: "Plans",
      body: "Unconfirmed", to: [], cc: [], bcc: [], inReplyTo: null },
    lastError,
  });
  const adapter = new FakeStore(0).adapter;
  const mutate = vi.spyOn(adapter, "mutate");
  const engine = new OhmailEngine({ adapter, store, now: () => FAKE_NOW });
  await engine.hydrate();
  await engine.syncOnce();
  expect(mutate).not.toHaveBeenCalled();
  expect(engine.abandoned()).toMatchObject([{ retryable: false, mutation: { body: "Unconfirmed" } }]);
  store.close();
});

it.each([false, true])("does not repeat a send after a retryable route miss (again %s)", async (again) => {
  const store = new IndexedDbMirrorStore({ factory: new IDBFactory(), owner: "writing" });
  await store.load();
  let now = FAKE_NOW.getTime();
  const mutation = { kind: "mail_send", draftId: "draft", mailboxId: "mailbox", subject: "Plans",
    body: "Unconfirmed", to: [], cc: [], bcc: [], inReplyTo: null, again };
  await store.putLocal(OUTBOX_TYPE, "send", {
    v: 3, id: "send", key: "send", n: 0, at: now, attempts: 1, wired: true, mutation,
  });
  let posts = 0;
  const http = new HttpAdapter({ baseUrl: "/api", fetch: async (_, init) => {
    if (init?.method === "PUT") return Response.json({ id: "draft", mailboxId: "mailbox" });
    if (init?.method === "POST") posts++;
    return Response.json({ error: { code: "not_found", message: "not found", retryable: true } }, { status: 404 });
  } });
  const adapter = new FakeStore(0).adapter;
  vi.spyOn(adapter, "mutate").mockImplementation(http.mutate.bind(http));
  const engine = new OhmailEngine({ adapter, store, now: () => new Date(now) });
  await engine.hydrate();
  await engine.syncOnce();
  expect(posts).toBe(1);
  now += 3_600_000;
  await engine.syncOnce();
  expect(posts).toBe(1);
  expect(engine.abandoned()).toMatchObject([{ mutation, retryable: false, refusedCode: "send_unverified" }]);
  expect(store.entries(OUTBOX_TYPE)).toHaveLength(0);
  store.close();
});

it.each([
  { kind: "move", messageId: "gone", folder: "ohmail/News" },
  { kind: "screener_decide", senderId: "gone", decision: "yes" },
])("keeps a $kind when the route answers not found", async (mutation) => {
  const store = new IndexedDbMirrorStore({ factory: new IDBFactory(), owner: "changes" });
  await store.load();
  await store.putLocal(OUTBOX_TYPE, "change", {
    v: 3, id: "change", key: "change", n: 0, at: FAKE_NOW.getTime(), mutation,
  });
  const http = new HttpAdapter({ baseUrl: "/api", fetch: async () =>
    Response.json({ error: { code: "not_found", message: "not found" } }, { status: 404 }) });
  const adapter = new FakeStore(0).adapter;
  vi.spyOn(adapter, "mutate").mockImplementation(http.mutate.bind(http));
  const engine = new OhmailEngine({ adapter, store, now: () => FAKE_NOW });
  await engine.hydrate();
  await engine.syncOnce();
  expect(engine.abandoned()).toMatchObject([{ mutation }]);
  expect(store.entries(OUTBOX_ABANDONED_TYPE)).toHaveLength(1);
  store.close();
});
