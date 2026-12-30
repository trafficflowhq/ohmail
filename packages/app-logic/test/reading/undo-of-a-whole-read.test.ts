/** @vitest-environment jsdom */
import type { EngineMessage, EngineMutation, SyncChange } from "@ohmail/wire";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import {
  MARK_SEEN_CHUNK,
  MemoryMirrorStore,
  MutationRejectedError,
  OhmailEngine,
  waterlineIdOf,
  type EngineAdapter,
} from "@ohmail/client-engine";
import { useShellDispatch } from "../../src/press/shell-dispatch.js";
import { runMessageAction } from "../../src/press/message-verbs.js";
import { runBulkAction } from "../../src/press/selection-verbs.js";
import type { VerbContext } from "../../src/press/verb-context.js";
import { markSeenOver } from "../../src/reader/mark-seen.js";
import { useStreamWrites } from "../../src/streams/writes.js";

/**
 * A READ OVER MANY LETTERS, AND ITS WAY BACK: Mark all read and a selection's Done. The Undo turns back exactly the
 * letters the press turned, puts a letter back into Resurfaced that the read took out of it, and neither the press nor
 * its Undo asks the server for more letters at once than it takes (200).
 */
const NOW = new Date("2026-12-30T09:00:00.000Z");
const AT = NOW.toISOString();

const letter = (id: string, more: Partial<EngineMessage> = {}): EngineMessage => ({
  id,
  accountId: "account",
  mailboxId: "mailbox",
  threadId: id,
  messageIdHeader: null,
  subject: `Letter ${id}`,
  from: { name: null, address: `${id}@post.example` },
  to: [],
  cc: [],
  date: AT,
  sortAt: AT,
  folder: "INBOX",
  snippet: "",
  unread: true,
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
  updatedAt: AT,
  ...more,
});
const inPile = (id: string, state: string, bubbleUpAt: string | null = null) =>
  ({ messageId: id, state, bubbleUpAt, setAt: AT, updatedAt: AT }) as EngineMessage["triage"];
const resurfaced = (id: string) => letter(id, { triage: inPile(id, "resurfaced") });
const booked = (id: string) => letter(id, { triage: inPile(id, "bubbled_up", "2027-01-04T08:00:00.000Z") });
const many = (n: number) => Array.from({ length: n }, (_, i) => letter(`m${i}`));

type Answer = "refused" | undefined;
/** An engine over `rows`; `answer` decides what the server says to each write, in the order they are sent. */
async function world(
  rows: readonly EngineMessage[],
  answer: (m: EngineMutation, n: number) => Answer | Promise<Answer> = () => undefined,
  /** Letters the list shows and the server holds, of which this device keeps no row any more. */
  onlyThere: readonly EngineMessage[] = [],
) {
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges(
    rows.map((entity, i): SyncChange => ({
      type: "message",
      op: "create",
      id: entity.id,
      seq: i + 1,
      updatedAt: AT,
      entity,
    })),
  );
  const sent: EngineMutation[] = [];
  /* What the server holds, and says back with each write as the real one does. */
  const held = new Map([...rows, ...onlyThere].map((row) => [row.id, row]));
  let seq = rows.length;
  const update = (entity: EngineMessage): SyncChange => ({
    type: "message",
    op: "update",
    id: entity.id,
    seq: ++seq,
    updatedAt: AT,
    entity,
  });
  const engine = new OhmailEngine({
    adapter: {
      sync: async () => ({
        changes: { creates: [], updates: [], moves: [], deletes: [] },
        cursor: "0",
        hasMore: false,
        serverTime: AT,
      }),
      mutate: async (m: EngineMutation) => {
        sent.push(m);
        if ((await answer(m, sent.length - 1)) === "refused")
          throw new MutationRejectedError("refused", { status: 403, code: "forbidden", retryable: false });
        const ids = m.kind === "mark_seen" ? m.messageIds : m.kind === "triage_set" ? [m.messageId] : [];
        /* As the real one: a letter it does not hold refuses the whole request, a pin its letter has left is stale. */
        if (ids.some((id) => !held.has(id)))
          throw new MutationRejectedError("unknown", { status: 404, code: "not_found", retryable: false });
        for (const id of ids) {
          const was = held.get(id)!;
          const pile = m.kind === "triage_set" ? m.state : was.triage?.state === "resurfaced" ? "none" : null;
          held.set(id, {
            ...was,
            ...(m.kind === "mark_seen" ? { unread: m.unread } : {}),
            ...(pile === null || (m.kind === "mark_seen" && m.unread) ? {} : { triage: inPile(id, pile) }),
          });
        }
        return { changes: ids.map((id) => update(held.get(id)!)), seq };
      },
      fetchBody: async () => null,
      withdrawSend: async () => undefined,
    } as unknown as EngineAdapter,
    store,
    now: () => NOW,
  });
  const at = (id: string) => {
    const m = engine.read().get<EngineMessage>("message", id)!;
    return { unread: m.unread, pile: (m.triage?.state as string | undefined) ?? "none" };
  };
  /** Another device files the letter: the change reaches this mirror by the sync. */
  const elsewhere = (id: string, pile: string) => {
    held.set(id, { ...held.get(id)!, triage: inPile(id, pile) });
    return store.applyChanges([update(held.get(id)!)]);
  };
  const movedElsewhere = (id: string, folder: EngineMessage["folder"]) => {
    const from = held.get(id)!.folder;
    held.set(id, { ...held.get(id)!, folder });
    return store.applyChanges([
      { type: "message", op: "move", id, seq: ++seq, updatedAt: AT, move: { from, to: folder } },
    ]);
  };
  const gone = (id: string) => {
    held.delete(id);
    return store.applyChanges([
      { type: "message", op: "delete", id, seq: ++seq, updatedAt: AT, entity: null },
    ]);
  };
  return { engine, at, sent, elsewhere, movedElsewhere, gone, there: (id: string) => held.get(id)! };
}
/** An answer that waits until the test gives it. */
function late() {
  let give!: (answer: Answer) => void;
  const answer = new Promise<Answer>((resolve) => (give = resolve));
  return { answer, give };
}
const settled = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const said = (key: string, values?: Record<string, unknown>) => `${key} ${JSON.stringify(values ?? {})}`;
afterEach(cleanup);
const widest = (list: readonly EngineMutation[]) =>
  Math.max(0, ...list.map((m) => (m.kind === "mark_seen" ? m.messageIds.length : 0)));

/** The app's own press point over that engine: what it says, and the Undo it offers. */
function seat(engine: OhmailEngine) {
  const toasts: Array<{ sentence: string; undo?: () => void }> = [];
  const { result } = renderHook(() =>
    useShellDispatch({
      engine,
      reader: engine.read(),
      toast: (sentence, options) => {
        toasts.push({ sentence, ...(options?.onAction ? { undo: options.onAction } : {}) });
      },
      t: said as never,
      placeLabel: (folder) => folder,
      demo: true,
      refreshFacts: () => undefined,
      scope: "account" as never,
    }),
  );
  return { press: result.current, toasts, sentences: () => toasts.map((x) => x.sentence) };
}

describe("Mark all read and its Undo", () => {
  it("puts a letter back into Resurfaced, and leaves alone what was read before the press", async () => {
    const { engine, at } = await world([
      resurfaced("pinned"),
      letter("plain"),
      letter("before", { unread: false }),
    ]);
    const { press, toasts } = seat(engine);
    press.markAllRead(["pinned", "plain", "before"], "3 read");
    await settled();
    expect(at("pinned")).toEqual({ unread: false, pile: "none" });
    toasts[0]!.undo!();
    await settled();
    expect(at("pinned")).toEqual({ unread: true, pile: "resurfaced" });
    expect(at("plain")).toEqual({ unread: true, pile: "none" });
    expect(at("before")).toEqual({ unread: false, pile: "none" });
  });

  it("leaves a letter where another device put it since", async () => {
    const { engine, at, elsewhere } = await world([resurfaced("pinned"), resurfaced("other")]);
    const { press, toasts } = seat(engine);
    press.markAllRead(["pinned", "other"], "2 read");
    await settled();
    await elsewhere("pinned", "reply_later");
    toasts[0]!.undo!();
    await settled();
    expect(at("pinned")).toEqual({ unread: true, pile: "reply_later" });
    expect(at("other")).toEqual({ unread: true, pile: "resurfaced" });
  });

  it("goes back in requests the server takes, and puts a stream's line back last", async () => {
    const rows = many(2 * MARK_SEEN_CHUNK + 1);
    const { engine, at } = await world(rows);
    const pressed = vi.spyOn(engine, "mutate");
    const { press, toasts } = seat(engine);
    const line: EngineMutation = { kind: "feed_mark_seen", view: "reads", messageIds: [], line: null };
    press.markAllRead(
      rows.map((m) => m.id),
      "all read",
      () => line,
    );
    await settled();
    const kinds = () => pressed.mock.calls.map(([m]) => m.kind);
    expect(kinds()).toEqual(["mark_seen", "mark_seen", "mark_seen"]);
    toasts[0]!.undo!();
    await settled();
    expect(kinds()).toEqual([...Array(6).fill("mark_seen"), "feed_mark_seen"]);
    expect(pressed.mock.calls.at(-1)![0]).toEqual(line);
    expect(widest(pressed.mock.calls.map(([m]) => m))).toBe(MARK_SEEN_CHUNK);
    expect(rows.every((m) => at(m.id).unread)).toBe(true);
  });

  it("also brings back a letter of a long list that this device holds no row of any more", async () => {
    const older = [letter("older"), letter("deleted")];
    const { engine, at, there, gone } = await world([letter("recent")], undefined, older);
    const { press, toasts } = seat(engine);
    press.markAllRead(["recent", "older", "deleted"], "3 read");
    await settled();
    expect([there("recent").unread, there("older").unread]).toEqual([false, false]);
    await gone("deleted");
    toasts[0]!.undo!();
    await settled();
    expect(at("recent").unread).toBe(true);
    expect(there("older").unread).toBe(true);
  });

  it("says the true number when the server refused a part, and takes back only what it did", async () => {
    const rows = many(2 * MARK_SEEN_CHUNK + 50);
    const { engine, at, sent } = await world(rows, (_, n) => (n === 1 ? "refused" : undefined));
    const { press, toasts, sentences } = seat(engine);
    press.markAllRead(
      rows.map((m) => m.id),
      "all read",
    );
    await settled();
    const [done, count] = [MARK_SEEN_CHUNK + 50, rows.length];
    expect(sentences()).toEqual(["all read", said("ohbox.toastBulkReadPartial", { done, count })]);
    expect(rows.filter((m) => at(m.id).unread)).toHaveLength(MARK_SEEN_CHUNK);
    toasts[1]!.undo!();
    await settled();
    expect(sent.slice(3).map((m) => (m.kind === "mark_seen" ? m.messageIds.length : m.kind))).toEqual([
      MARK_SEEN_CHUNK,
      50,
    ]);
    expect(rows.every((m) => at(m.id).unread)).toBe(true);
  });

  it("says that nothing changed when all of it was refused", async () => {
    const { engine, at } = await world(many(3), () => "refused");
    const { press, sentences } = seat(engine);
    const pressed = vi.spyOn(engine, "mutate");
    const line: EngineMutation = { kind: "feed_mark_seen", view: "reads", messageIds: [], line: null };
    press.markAllRead(["m0", "m1", "m2"], "3 read", () => line);
    await settled();
    expect(sentences()).toEqual(["3 read", said("ohbox.refusedPress")]);
    // In a stream the letters are as new as they were: its line goes back by itself.
    expect(pressed.mock.calls.at(-1)![0]).toEqual(line);
    expect(["m0", "m1", "m2"].every((id) => at(id).unread)).toBe(true);
  });

  it("counts the letters its Undo could not bring back, not the requests", async () => {
    const rows = many(2 * MARK_SEEN_CHUNK + 50);
    const { engine } = await world(rows, (_, n) => (n === 4 ? "refused" : undefined));
    const { press, toasts, sentences } = seat(engine);
    press.markAllRead(
      rows.map((m) => m.id),
      "all read",
    );
    await settled();
    toasts[0]!.undo!();
    await settled();
    expect(sentences().at(-1)).toBe(said("ohbox.pressPartlyRefused", { count: MARK_SEEN_CHUNK }));
  });
});

describe("an Undo of Mark all read that meets something newer", () => {
  it("waits for the answer, and reverses nothing where the read was refused", async () => {
    const read = late();
    const { engine, at, sent, elsewhere } = await world([resurfaced("pinned"), letter("plain")], (_, n) =>
      n === 0 ? read.answer : undefined,
    );
    const { press, toasts } = seat(engine);
    press.markAllRead(["pinned", "plain"], "2 read");
    await settled();
    toasts[0]!.undo!();
    await elsewhere("pinned", "reply_later");
    read.give("refused");
    await settled();
    expect(at("pinned")).toEqual({ unread: true, pile: "reply_later" });
    expect(sent).toHaveLength(1);
  });

  it("puts the stream's line back where it stood", async () => {
    const inNews = (id: string, hour: number) => {
      const at = new Date(Date.UTC(2026, 11, 30, hour)).toISOString();
      return letter(id, { folder: "ohmail/News", date: at, sortAt: at });
    };
    const { engine } = await world([inNews("old", 6), inNews("first", 7)]);
    const { press, toasts } = seat(engine);
    const { result } = renderHook(() =>
      useStreamWrites(engine, "reads", press, { done: (count) => `${count} read` }),
    );
    const line = () =>
      engine.read().get<{ newestSeenId?: string }>("view_meta", waterlineIdOf("reads"))?.newestSeenId;
    result.current.onLeaveSeen({ upToId: "old", messageIds: [] });
    await settled();
    result.current.markAllRead(["first"], "first");
    await settled();
    expect(line()).toBe("first");
    toasts[0]!.undo!();
    await settled();
    expect(line()).toBe("old");
  });

  it.each(["refused", "undone"] as const)(
    "keeps the line of a later visit to the stream: %s",
    async (end) => {
      const read = late();
      const inNews = (id: string, hour: number) => {
        const at = new Date(Date.UTC(2026, 11, 30, hour)).toISOString();
        return letter(id, { folder: "ohmail/News", date: at, sortAt: at });
      };
      const { engine } = await world([inNews("old", 6), inNews("first", 7), inNews("next", 8)], (m) =>
        m.kind === "mark_seen" && !m.unread ? read.answer : undefined,
      );
      const pressed = vi.spyOn(engine, "mutate");
      const { press, toasts } = seat(engine);
      const { result } = renderHook(() =>
        useStreamWrites(engine, "reads", press, { done: (count) => `${count} read` }),
      );
      const line = () =>
        engine.read().get<{ newestSeenId?: string }>("view_meta", waterlineIdOf("reads"))?.newestSeenId;
      result.current.onLeaveSeen({ upToId: "old", messageIds: [] });
      await settled();
      result.current.markAllRead(["first"], "first");
      await settled();
      expect(line()).toBe("first");
      result.current.onLeaveSeen({ upToId: "next", messageIds: ["next"] });
      if (end === "undone") toasts[0]!.undo!();
      read.give(end === "refused" ? "refused" : undefined);
      await settled();
      expect(line()).toBe("next");
      expect(pressed.mock.calls.filter(([m]) => m.kind === "feed_mark_seen" && m.line !== undefined)).toEqual(
        [],
      );
    },
  );

  it("is one act for the key, also after the notice was put right", async () => {
    const middle = late();
    const rows = [...many(2 * MARK_SEEN_CHUNK + 50), letter("newer")];
    const { engine, at, sent } = await world(rows, (_, n) => (n === 1 ? middle.answer : undefined));
    const { press, sentences } = seat(engine);
    press.markAllRead(
      rows.slice(0, -1).map((m) => m.id),
      "all read",
    );
    await settled();
    press.markAllRead(["newer"], "1 read");
    await settled();
    middle.give("refused");
    await settled();
    const before = sent.length;
    expect(press.runArmedUndo()).toBe(true);
    await settled();
    expect([at("newer").unread, at("m0").unread]).toEqual([true, false]);
    expect(press.runArmedUndo()).toBe(true);
    await settled();
    expect(at("m0").unread).toBe(true);
    expect(press.runArmedUndo()).toBe(false);
    expect(sent.slice(before)).toHaveLength(3);
    expect(sentences().at(-1)).toBe(said("shortcuts.nothingToUndo"));
  });

  it("pins no letter that lies somewhere else since", async () => {
    const { engine, at, sent, movedElsewhere } = await world([resurfaced("moved"), resurfaced("stayed")]);
    const { press, toasts } = seat(engine);
    press.markAllRead(["moved", "stayed"], "2 read");
    await settled();
    await movedElsewhere("moved", "ohmail/Receipts");
    toasts[0]!.undo!();
    await settled();
    expect(at("moved")).toEqual({ unread: true, pile: "none" });
    expect(at("stayed")).toEqual({ unread: true, pile: "resurfaced" });
    // The server is told the place, so a move this device has not heard of yet is safe too.
    expect(sent.at(-1)).toEqual({
      kind: "triage_set",
      messageId: "stayed",
      state: "resurfaced",
      whileIn: "INBOX",
    });
  });

  it("brings the others back when one was deleted for good", async () => {
    const { engine, at, gone } = await world([letter("deleted"), letter("kept")]);
    const { press, toasts } = seat(engine);
    press.markAllRead(["deleted", "kept"], "2 read");
    await settled();
    await gone("deleted");
    toasts[0]!.undo!();
    await settled();
    expect(at("kept").unread).toBe(true);
  });
});

describe("Done over a selection", () => {
  /** Presses Done through the app's own press point; `refuse` names the writes the server turns down. */
  async function done(
    rows: readonly EngineMessage[],
    refuse: (m: EngineMutation, n: number) => boolean = () => false,
    alone = false,
    act: "done" | "read" = "done",
  ) {
    const { engine, at, sent, elsewhere, gone } = await world(rows, (m, n) =>
      refuse(m, n) ? "refused" : undefined,
    );
    const { press, toasts, sentences } = seat(engine);
    const cx = {
      engine,
      surfaceById: new Map(rows.map((row) => [row.id, row])),
      t: said,
      press,
      markSeen: markSeenOver(press),
    } as unknown as VerbContext;
    if (alone) runMessageAction(cx, "resurface_done", rows[0]!);
    else
      runBulkAction(
        cx,
        act,
        rows.map((m) => m.id),
      );
    await settled();
    const reads = sent.filter((m) => m.kind === "mark_seen");
    const undo = async () => {
      toasts.at(-1)!.undo!();
      await settled();
    };
    return { reads, sent, sentences, toasts, at, undo, elsewhere, gone };
  }

  it("asks for no more than the server takes, and says one sentence for the whole", async () => {
    const rows = [resurfaced("pinned"), ...many(MARK_SEEN_CHUNK)];
    const { reads, sentences, at, undo } = await done(rows);
    expect(reads.length).toBe(2);
    expect(widest(reads)).toBe(MARK_SEEN_CHUNK);
    expect(sentences()).toEqual([said("ohbox.toastResurfaceDoneTop")]);
    await undo();
    expect(at("pinned")).toEqual({ unread: true, pile: "resurfaced" });
    expect(rows.every((m) => at(m.id).unread)).toBe(true);
  });

  it("brings the others back when one was deleted for good, though the list still held it", async () => {
    const { at, undo, gone } = await done([letter("deleted"), letter("kept")], undefined, false, "read");
    expect(at("kept").unread).toBe(false);
    await gone("deleted");
    await undo();
    expect(at("kept").unread).toBe(true);
  });

  it("says how many it took when a part was refused, and takes back only those", async () => {
    const rows = many(MARK_SEEN_CHUNK + 5);
    const { sentences, sent, undo } = await done(rows, (_, n) => n === 1);
    expect(sentences().at(-1)).toBe(
      said("ohbox.toastBulkReadPartial", { done: MARK_SEEN_CHUNK, count: MARK_SEEN_CHUNK + 5 }),
    );
    await undo();
    expect(sent.slice(2)).toEqual([
      { kind: "mark_seen", messageIds: rows.slice(0, MARK_SEEN_CHUNK).map((m) => m.id), unread: true },
    ]);
  });

  it("books a letter again when Done is taken back", async () => {
    const { at, undo } = await done([booked("one"), letter("two")]);
    expect(at("one")).toEqual({ unread: false, pile: "none" });
    await undo();
    expect(at("one")).toEqual({ unread: true, pile: "bubbled_up" });
    expect(at("two")).toEqual({ unread: true, pile: "none" });
  });

  it("leaves a letter unread whose reminder the server kept, and says so", async () => {
    const { sentences, at } = await done(
      [booked("kept"), booked("cleared")],
      (m) => m.kind === "triage_set" && m.messageId === "kept",
    );
    expect(at("kept")).toEqual({ unread: true, pile: "bubbled_up" });
    expect(at("cleared")).toEqual({ unread: false, pile: "none" });
    expect(sentences().at(-1)).toBe(said("ohbox.toastBulkReadPartial", { done: 1, count: 2 }));
  });

  it("gives a letter its reminder back when it could not be read, so that nothing changed", async () => {
    const { sentences, toasts, at } = await done(
      [booked("one"), booked("two")],
      (m) => m.kind === "mark_seen",
    );
    expect(at("one")).toEqual({ unread: true, pile: "bubbled_up" });
    expect(at("two")).toEqual({ unread: true, pile: "bubbled_up" });
    expect(sentences()).toEqual([said("ohbox.refusedPress")]);
    expect(toasts[0]!.undo).toBeUndefined();
  });

  it.each([
    ["over a selection", false],
    ["on one letter", true],
  ])("%s, offers the reminder again that the server took and would not give back", async (_, alone) => {
    let refusing = true;
    const rows = alone ? [booked("one")] : [booked("one"), booked("two")];
    const { sentences, at, undo } = await done(
      rows,
      (m) => refusing && (m.kind === "mark_seen" || (m.kind === "triage_set" && m.state !== "none")),
      alone,
    );
    expect(rows.map((m) => at(m.id))).toEqual(rows.map(() => ({ unread: true, pile: "none" })));
    expect(sentences().at(-1)).toBe(said("ohbox.toastResurfaceCleared"));
    refusing = false;
    await undo();
    expect(rows.map((m) => at(m.id))).toEqual(rows.map(() => ({ unread: true, pile: "bubbled_up" })));
  });

  it("gives one letter its reminder back when it could not be read", async () => {
    const { sentences, toasts, at } = await done([booked("one")], (m) => m.kind === "mark_seen", true);
    expect(at("one")).toEqual({ unread: true, pile: "bubbled_up" });
    expect(sentences()).toEqual([said("ohbox.refusedPress")]);
    expect(toasts[0]!.undo).toBeUndefined();
  });

  it.each([
    ["over a selection", false],
    ["on one letter", true],
  ])("%s, leaves a letter where another device put it since", async (_, alone) => {
    const { at, undo, elsewhere } = await done(
      alone ? [resurfaced("pinned")] : [resurfaced("pinned"), letter("plain")],
      () => false,
      alone,
    );
    await elsewhere("pinned", "reply_later");
    await undo();
    expect(at("pinned")).toEqual({ unread: true, pile: "reply_later" });
  });
});
