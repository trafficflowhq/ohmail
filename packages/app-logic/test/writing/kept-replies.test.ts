/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MirrorStore } from "@ohmail/client-engine";
import { COMPOSER_KEY, resetComposerForTest } from "@ohmail/app-logic/writing/compose";
import { claimKeptReply, keptReplyOf, takeableReplies } from "@ohmail/app-logic/writing/kept-replies";
import { readReplyMeta, writeReplyDraft, writeReplyMeta } from "@ohmail/app-logic/writing/mail-send";
import { replyContentMarker } from "@ohmail/app-logic/writing/reply-autosave";
import { recordReplyDraftWrite, withReplyDraftWrite } from "@ohmail/app-logic/writing/reply-draft-write";

/**
 * TWO WINDOWS START ON THE SAME WORDS. A browser that brings its windows back together lets each of them find the
 * reply a closed window kept, before either has saved it. One takes it; two would leave the same reply in Drafts twice.
 */

const SCOPE = "account-1";
const LANE = "message-1";
const WORDS = { text: "Thursday suits me.", html: "" };
const lockOf = (id: string): string => `${COMPOSER_KEY}.${id}`;

const open = new Set<string>();
let turns = new Map<string, Promise<unknown>>();
/** The browser's lock manager: one holder of a name at a time, for all windows. */
const locks = {
  request: (name: string, _options: unknown, run: (lock: object) => unknown): Promise<unknown> => {
    const turn = (turns.get(name) ?? Promise.resolve()).then(() => run({}));
    turns.set(
      name,
      turn.catch(() => undefined),
    );
    return turn;
  },
  query: async () => ({ held: [...open].map((id) => ({ name: lockOf(id) })), pending: [] }),
};
const inWindow = (id: string): void => {
  resetComposerForTest();
  window.sessionStorage.setItem(COMPOSER_KEY, id);
  open.add(id);
};
/** What every window of this browser reads and writes of the account's copy on this device. */
const sharedStore = (): MirrorStore => {
  const kept = new Map<string, unknown>();
  return {
    readPersistedLocal: async (_type: string, id: string) => kept.get(id),
    commitLocal: async (puts: { id: string; entity: unknown }[], drops: { id: string }[]) => {
      for (const { id, entity } of puts) kept.set(id, entity);
      for (const { id } of drops) kept.delete(id);
    },
  } as unknown as MirrorStore;
};
const held = async () => "held" as const;
const envelope = { mailboxId: "mailbox-1", subject: "Re: meeting", to: [], cc: [], bcc: [] };

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  open.clear();
  turns = new Map();
  Object.defineProperty(navigator, "locks", { configurable: true, value: locks });
  inWindow("closed");
  writeReplyDraft(LANE, WORDS, SCOPE);
  writeReplyMeta(LANE, { envelope, by: { tab: "closed", words: replyContentMarker(WORDS) } }, SCOPE);
  open.delete("closed");
});
afterEach(() => {
  resetComposerForTest();
  Reflect.deleteProperty(navigator, "locks");
});

describe("a reply a closed window kept, and two windows that find it", () => {
  it("is taken by the first; the second finds that window's name beside it", async () => {
    const store = sharedStore();
    inWindow("one");
    const [first] = await takeableReplies([LANE], SCOPE);
    inWindow("two");
    const [second] = await takeableReplies([LANE], SCOPE);
    expect([first?.body.text, second?.body.text], "both found the words").toEqual([WORDS.text, WORDS.text]);

    inWindow("one");
    expect(await claimKeptReply(first!, store, SCOPE, held)).toBe(true);
    inWindow("two");
    expect(await claimKeptReply(second!, store, SCOPE, held)).toBe(false);
    expect(readReplyMeta(LANE, SCOPE).by?.tab).toBe("one");
    expect(await takeableReplies([LANE], SCOPE), "offered while its window is open").toEqual([]);
  });

  it("waits for the save of the first one, and leaves the words to the row it made", async () => {
    const store = sharedStore();
    inWindow("two");
    const [found] = await takeableReplies([LANE], SCOPE);
    let saved = (): void => {};
    const slow = withReplyDraftWrite(LANE, SCOPE, async () => {
      await new Promise<void>((done) => (saved = done));
      const holds = replyContentMarker(WORDS);
      await recordReplyDraftWrite(store, LANE, SCOPE, { kind: "saved", id: "draft-1", holds });
    });
    await Promise.resolve();
    const claimed = claimKeptReply(found!, store, SCOPE, held);
    saved();
    await slow;
    expect(await claimed).toBe(false);
  });

  it("goes to the next window once the one that took it was closed too", async () => {
    const store = sharedStore();
    inWindow("one");
    expect(await claimKeptReply(keptReplyOf(LANE, SCOPE)!, store, SCOPE, held)).toBe(true);
    open.delete("one");
    inWindow("two");
    const [found] = await takeableReplies([LANE], SCOPE);
    expect(await claimKeptReply(found!, store, SCOPE, held)).toBe(true);
    expect(readReplyMeta(LANE, SCOPE).by).toEqual({ tab: "two", words: replyContentMarker(WORDS) });
  });

  it("is not taken with words that changed meanwhile", async () => {
    const store = sharedStore();
    inWindow("two");
    const [found] = await takeableReplies([LANE], SCOPE);
    const newer = { text: "Friday suits me better.", html: "" };
    writeReplyDraft(LANE, newer, SCOPE);
    writeReplyMeta(LANE, { envelope, by: { tab: "closed", words: replyContentMarker(newer) } }, SCOPE);
    expect(await claimKeptReply(found!, store, SCOPE, held)).toBe(false);
  });

  it("is taken where the same words were saved and sent once before, not where that row still stands", async () => {
    const store = sharedStore();
    const holds = replyContentMarker(WORDS);
    await recordReplyDraftWrite(store, LANE, SCOPE, { kind: "saved", id: "draft-0", holds });
    inWindow("two");
    const [found] = await takeableReplies([LANE], SCOPE);
    for (const [fate, taken] of [
      ["held", false],
      ["unknown", false],
      ["gone", true],
    ] as const)
      expect(await claimKeptReply(found!, store, SCOPE, async () => fate), fate).toBe(taken);
  });

  it("a slow answer about that row holds up no save of the lane", async () => {
    const store = sharedStore();
    const holds = replyContentMarker(WORDS);
    await recordReplyDraftWrite(store, LANE, SCOPE, { kind: "saved", id: "draft-0", holds });
    inWindow("two");
    const [found] = await takeableReplies([LANE], SCOPE);
    let answer = (_fate: "gone"): void => {};
    const claimed = claimKeptReply(found!, store, SCOPE, () => new Promise((said) => (answer = said)));
    const typed = { text: "Friday suits me better.", html: "" };
    writeReplyDraft(LANE, typed, SCOPE);
    writeReplyMeta(LANE, { envelope, by: { tab: "two", words: replyContentMarker(typed) } }, SCOPE);
    expect(await withReplyDraftWrite(LANE, SCOPE, async () => "saved")).toBe("saved");
    answer("gone");
    expect(await claimed, "the older words").toBe(false);
  });

  it("is taken by nobody where the device keeps no name beside it", async () => {
    const store = sharedStore();
    inWindow("two");
    const [found] = await takeableReplies([LANE], SCOPE);
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    try {
      expect(await claimKeptReply(found!, store, SCOPE, held)).toBe(false);
    } finally {
      full.mockRestore();
    }
    expect(readReplyMeta(LANE, SCOPE).by?.tab).toBe("closed");
  });
});
