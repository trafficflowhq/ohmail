import { describe, expect, it, vi } from "vitest";
import {
  LAST_DRAIN_AT_META, OUTBOX_ABANDONED_TYPE, OUTBOX_TYPE, OhmailEngine, isOwnSent, type EngineAdapter,
} from "@ohmail/client-engine";
import { CALENDAR_OUTBOX_TYPE, CalendarWriteQueue } from "@ohmail/client-engine/calendar-writes";

import {
  WINDOW_OUTBOX_PATH, WindowOutboxStore, forgetWindowSentFolders, type OutboxFetch, type WindowKeep,
} from "../src/window-outbox-store.js";

/**
 * The window's store (`window-outbox-store.ts`): the mirror in memory, queued changes on the
 * engine's door. What it must never do is make a request for any other row — the eager body pass
 * writes hundreds — or publish an outbox row the door did not take.
 */

interface Sent { method: string; url: string; body: { puts?: Array<{ type: string; id: string }>; deletes?: Array<{ type: string; id: string }> } | null }

function door(answer: (s: Sent) => Response = () => new Response(null, { status: 204 })) {
  const sent: Sent[] = [];
  const fetch: OutboxFetch = async (url, init) => {
    const i = (init ?? {}) as { method?: string; body?: string };
    const s: Sent = { method: i.method ?? "GET", url, body: i.body ? JSON.parse(i.body) as Sent["body"] : null };
    sent.push(s);
    return answer(s);
  };
  return { sent, fetch };
}

const row = (type: string, id: string) => ({ type, id, entity: { id } });
const SCOPE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const AT = `${WINDOW_OUTBOX_PATH}?scope=${SCOPE}`;
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

describe("WindowOutboxStore", () => {
  it("does not replay the main editor’s waiting queue when a second window opens", async () => {
    const transport = vi.fn<OutboxFetch>().mockResolvedValue(new Response(null, { status: 204 }));
    const store = new WindowOutboxStore({ scope: SCOPE, write: transport, restore: false });
    await store.load();
    expect(transport).not.toHaveBeenCalled();
    await store.commitLocal([{ type: OUTBOX_TYPE, id: "new-change", entity: { queued: true } }], []);
    expect(transport.mock.calls[0]?.[1]).toMatchObject({ method: "POST" });
  });

  it("loads a queued calendar change after the window closes and removes it after the answer", async () => {
    const pending = row(CALENDAR_OUTBOX_TYPE, "calendar-press");
    const writes = door();
    const first = new WindowOutboxStore({ scope: SCOPE, write: writes.fetch });
    await first.commitLocal([pending], []);
    expect(writes.sent[0]?.body).toEqual({ puts: [pending], deletes: [] });

    const reopened = new WindowOutboxStore({
      scope: SCOPE, write: writes.fetch, read: async () => json({ rows: [pending] }),
    });
    await reopened.load();
    expect(reopened.get(pending.type, pending.id)).toEqual(pending.entity);
    await reopened.commitLocal([], [pending]);
    expect(writes.sent[1]?.body).toEqual({ puts: [], deletes: [{ type: pending.type, id: pending.id }] });
  });

  it("a commit of bodies alone asks the door nothing", async () => {
    const d = door();
    const store = new WindowOutboxStore({ scope: SCOPE, write: d.fetch });
    await store.commitLocal([row("message_body", "m-1"), row("message_body", "m-2")], []);
    expect(d.sent).toEqual([]);
    expect(store.get("message_body", "m-1")).toEqual({ id: "m-1" });
  });

  it("a mixed commit carries only the outbox rows to the door", async () => {
    const d = door();
    const store = new WindowOutboxStore({ scope: SCOPE, write: d.fetch });
    await store.commitLocal(
      [row(OUTBOX_ABANDONED_TYPE, "v-1"), row("message_body", "m-1")],
      [{ type: OUTBOX_TYPE, id: "v-1" }, { type: "held_release_group", id: "r-1" }],
    );
    expect(d.sent).toHaveLength(1);
    expect(d.sent[0]!.url, "every request names the mailbox this window serves").toBe(AT);
    expect(d.sent[0]!.body).toEqual({
      puts: [{ type: OUTBOX_ABANDONED_TYPE, id: "v-1", entity: { id: "v-1" } }],
      deletes: [{ type: OUTBOX_TYPE, id: "v-1" }],
    });
  });

  it("a refused write rejects the commit and publishes nothing", async () => {
    const d = door(() => new Response("{}", { status: 500 }));
    const store = new WindowOutboxStore({ scope: SCOPE, write: d.fetch });
    await expect(store.commitLocal([row(OUTBOX_TYPE, "v-1")], [])).rejects.toThrow(/refused the outbox write/);
    expect(store.get(OUTBOX_TYPE, "v-1")).toBeUndefined();
  });

  it("a busy shell's named wait is asked again, then the write lands", async () => {
    let n = 0;
    const d = door(() => (++n === 1
      ? new Response("{}", { status: 503, headers: { "retry-after": "0" } })
      : new Response(null, { status: 204 })));
    const store = new WindowOutboxStore({ scope: SCOPE, write: d.fetch });
    await store.commitLocal([row(OUTBOX_TYPE, "v-1")], []);
    expect(d.sent).toHaveLength(2);
    expect(store.get(OUTBOX_TYPE, "v-1")).toEqual({ id: "v-1" });
  });

  it("a terminal delete of an outbox row reaches the door; a body's does not", async () => {
    const d = door();
    const store = new WindowOutboxStore({ scope: SCOPE, write: d.fetch });
    await store.commitLocal([row(OUTBOX_TYPE, "v-1"), row("message_body", "m-1")], []);
    await store.pruneSerialized([{ type: OUTBOX_TYPE, id: "v-1" }, { type: "message_body", id: "m-1" }]);
    expect(d.sent.map((s) => s.body)).toEqual([
      { puts: [{ type: OUTBOX_TYPE, id: "v-1", entity: { id: "v-1" } }], deletes: [] },
      { puts: [], deletes: [{ type: OUTBOX_TYPE, id: "v-1" }] },
    ]);
  });

  it("the load follows every page and keeps what memory already holds", async () => {
    const pages: Record<string, unknown> = {
      [AT]: { rows: [row(OUTBOX_TYPE, "v-1"), row("message", "not-mine")], next: "k1" },
      [`${AT}&after=k1`]: { rows: [row(OUTBOX_ABANDONED_TYPE, "v-2")], next: null },
    };
    const writes = door();
    const reads = door((s) => json(pages[s.url]));
    const store = new WindowOutboxStore({ scope: SCOPE, write: writes.fetch, read: reads.fetch });
    await store.applyChanges([{ type: "message", op: "create", id: "m-9", seq: 3, updatedAt: "", entity: { id: "m-9" } }]);
    await store.load();
    expect(reads.sent.map((s) => s.url)).toEqual([AT, `${AT}&after=k1`]);
    expect(store.get(OUTBOX_TYPE, "v-1")).toBeDefined();
    expect(store.get(OUTBOX_ABANDONED_TYPE, "v-2")).toBeDefined();
    expect(store.get("message", "not-mine"), "the door's answer carries outbox rows only").toBeUndefined();
    expect(store.get("message", "m-9"), "a row already in memory survives the load").toBeDefined();
    expect(writes.sent).toEqual([]);
  });

  it("a load the door refuses rejects, so the engine retries rather than restoring nothing", async () => {
    const d = door(() => new Response("{}", { status: 500 }));
    await expect(new WindowOutboxStore({ scope: SCOPE, write: d.fetch }).load()).rejects.toThrow(/outbox read/);
  });

  it("an engine with no outbox door reads as an empty outbox rather than stopping every drain", async () => {
    const d = door(() => new Response("{}", { status: 404 }));
    const store = new WindowOutboxStore({ scope: SCOPE, write: d.fetch });
    await store.load();
    expect(store.entries(OUTBOX_TYPE)).toEqual([]);
  });

  it("the recorded Sent folders outlive the window for its mailbox, and sign-out forgets them", async () => {
    const jar = new Map<string, string>();
    const keep: WindowKeep = {
      getItem: (k) => jar.get(k) ?? null, setItem: (k, v) => { jar.set(k, v); }, removeItem: (k) => { jar.delete(k); },
    };
    const d = door((s) => (s.method === "GET" ? json({ rows: [] }) : new Response(null, { status: 204 })));
    const held = { sync: () => new Promise(() => {}), mutate: async () => ({ status: "applied" }), fetchBody: async () => null } as unknown as EngineAdapter;
    const launch = async (scope: string) => {
      const store = new WindowOutboxStore({ scope, write: d.fetch, keep });
      const engine = new OhmailEngine({ adapter: held, store });
      await engine.hydrate();
      return { engine, store };
    };
    const own = { mailboxId: "mb-fr", folder: "Envoyés" };

    const first = await launch(SCOPE);
    first.engine.setSentFolders([{ id: "mb-fr", sentFolder: "Envoyés" }]);
    await first.store.setMeta(LAST_DRAIN_AT_META, "2026-11-04T09:00:00.000Z");
    first.engine.setSentFolders([{ id: "mb-x", sentFolder: "Archive" }, { id: "mb-fr", sentFolder: "Envoyés" }]);
    first.engine.setSentFolders([{ id: "mb-fr", sentFolder: "Envoyés" }]);
    expect(d.sent.filter((s) => s.method === "POST"), "the statement never goes to the outbox door").toEqual([]);

    const relaunch = await launch(SCOPE);
    expect(isOwnSent(own), "the relaunch read the letter as received").toBe(true);
    expect(relaunch.store.getMeta(LAST_DRAIN_AT_META), "the rest of meta is the launch's own").toBeUndefined();

    await launch("cccccccc-cccc-4ccc-8ccc-cccccccccccc");
    expect(isOwnSent(own), "another mailbox's window read this one's statement").toBe(false);

    forgetWindowSentFolders(SCOPE, keep);
    await launch(SCOPE);
    expect(isOwnSent(own)).toBe(false);
  });
});

it("checks the calendar chain again under the window lock before claiming an edit", async () => {
  const type = CALENDAR_OUTBOX_TYPE;
  const edit = { type, id: "edit", entity: { v: 1, at: 100, n: 0, key: "edit",
    act: { kind: "calendar_event_update", eventId: "event" } } };
  const held = { type, id: "held", entity: { v: 2, at: 0, n: 0, key: "held", notBefore: 8000,
    act: { kind: "calendar_event_delete", eventId: "event" } } };
  const rows = new Map<string, unknown>([[edit.id, edit]]);
  const writes = door(({ body }) => {
    for (const change of body?.puts ?? []) rows.set(change.id, change);
    for (const change of body?.deletes ?? []) rows.delete(change.id);
    return new Response(null, { status: 204 });
  });
  let first = true;
  const store = new WindowOutboxStore({
    scope: SCOPE, write: writes.fetch, read: async () => json({ rows: [...rows.values()] }),
    shared: {
      owners: async () => new Set(),
      lock: async (run) => {
        if (first) rows.set(held.id, held);
        first = false;
        return run();
      },
    },
  });
  const writeCalendar = vi.fn().mockResolvedValue({ answer: { events: [], write: null }, seq: null });
  const queue = new CalendarWriteQueue(store, {
    writeCalendar, retryCalendarWrite: vi.fn(), dismissCalendarWrite: vi.fn(),
  }, { now: () => 100, uuid: () => "new" });
  try {
    await queue.flush();
    expect(writes.sent).toEqual([]);
    expect(writeCalendar).not.toHaveBeenCalled();
    rows.delete(held.id);
    await queue.flush();
    expect(writeCalendar).toHaveBeenCalledOnce();
  } finally {
    queue.suspend();
    store.close();
  }
});
