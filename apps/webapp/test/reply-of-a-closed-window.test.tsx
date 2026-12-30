/** @vitest-environment jsdom */
import "../../../test/support/skipped-waits.js";
import { HARNESS_SCOPE } from "./_mail-shell.js"; // loaded before the first case, so no case's limit pays for a cold load
import { MemoryMirrorStore } from "@ohmail/client-engine";
import type { EngineMutation } from "@ohmail/wire";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMPOSER_KEY, resetComposerForTest, setComposerScope } from "@ohmail/app-logic/writing/compose";
import { readReplyDraft, readReplyMeta, writeReplyMeta } from "@ohmail/app-logic/writing/mail-send";
import { SEND_LOCK_FORMAT, sendLocksKey } from "@ohmail/app-logic/writing/send-lock";
import { settleEditor } from "./_first-paint.js";
import { typeInto } from "./fixtures/rich-editor-driver";
import {
  DraftServer, act, actionIn, forwardText, letterVerb, message, messageRow, mountShell, openForward, press, replyDraft,
  replySurface, storeWith, stubDom, typeForwardTo, unmountAll, waitFor, type DraftShell,
} from "./_draft-shell.js";

/**
 * A REPLY TYPED AND LEFT AT ONCE. The first pause writes it to the account; whoever closes the window, or swipes
 * the app away, before that pause left the words on this device alone. The letter then showed only "Reply", and
 * Drafts listed nothing: the words were kept and nobody could see them.
 */

const WORDS = "Thursday suits me, I will bring the plans.";
const A = "window-a";
const B = "window-b";

type Save = Extract<EngineMutation, { kind: "draft_save" }>;
const saves = (s: DraftShell): Save[] => s.sent.filter((m): m is Save => m.kind === "draft_save");
const pause = async (ms: number): Promise<void> => {
  await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
};

/** The windows of this browser that are open now, as its lock manager names them. */
const open = new Set<string>();
const lockOf = (id: string): string => `${COMPOSER_KEY}.${id}`;
const withLocks = (): void => {
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: async (_name: string, _options: unknown, run: (lock: object) => unknown) => run({}),
      query: async () => ({ held: [...open].map((id) => ({ name: lockOf(id) })), pending: [] }),
    },
  });
};
const windowNamed = (id: string): void => {
  resetComposerForTest();
  window.sessionStorage.setItem(COMPOSER_KEY, id);
  open.add(id);
};
/** The window goes away as a closed tab or a swiped app does: nothing of it runs any more. */
async function closeWindow(id: string): Promise<void> {
  await unmountAll();
  open.delete(id);
  stubDom();
}
async function openLetter(s: DraftShell): Promise<void> {
  await waitFor(() => messageRow(s.el, "m1") != null, "the row");
  await press(messageRow(s.el, "m1"), "the row");
}
/** Reply on the letter and type, without the pause. */
async function typeReply(s: DraftShell, words = WORDS): Promise<void> {
  await openLetter(s);
  await press(letterVerb(s.el, "Reply"), "Reply");
  await waitFor(() => replySurface(s.el) != null, "the reply editor");
  await act(async () => { typeInto(replySurface(s.el)!, words); });
  await settleEditor();
}
const inbox = (server: DraftServer): Promise<DraftShell> => mountShell("#/ohbox", [message("m1")], [], { server });
const rowsOn = (server: DraftServer) => [...server.rows.values()];

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  open.clear();
  withLocks();
  stubDom();
  Element.prototype.animate ??= (() => ({ cancel() {}, finished: Promise.resolve() })) as unknown as Element["animate"];
  windowNamed(A);
});
afterEach(async () => {
  await unmountAll();
  resetComposerForTest();
  Reflect.deleteProperty(navigator, "locks");
});

/** Window A types and is closed inside the pause; what it kept is on this device only. */
async function leftAtOnce(server: DraftServer): Promise<void> {
  const s = await inbox(server);
  await typeReply(s);
  expect(saves(s), "the pause had already run").toEqual([]);
  await closeWindow(A);
  expect(rowsOn(server), "a draft on the account").toEqual([]);
  expect(readReplyDraft("m1", HARNESS_SCOPE).text).toBe(WORDS);
}

describe("the words of a window that was closed inside the pause", () => {
  it("stand in the letter again when it is opened, and become one draft", async () => {
    const server = new DraftServer([]);
    await leftAtOnce(server);
    windowNamed(B);
    const s = await inbox(server);
    await openLetter(s);
    await waitFor(() => replySurface(s.el) != null, "the reply editor with the letter");
    expect(replySurface(s.el)!.textContent).toContain(WORDS);
    await pause(12_000);
    expect(rowsOn(server).map((d) => [d.inReplyToMessageId, d.body])).toEqual([["m1", WORDS]]);
  }, 40_000);

  it("are in Drafts after a start, without opening the letter", async () => {
    const server = new DraftServer([]);
    await leftAtOnce(server);
    windowNamed(B);
    const s = await mountShell("#/drafts", [message("m1")], [], { server });
    await waitFor(() => rowsOn(server).length === 1, "the draft on the account", 800);
    const row = rowsOn(server)[0]!;
    expect([row.inReplyToMessageId, row.body, row.to?.map((a) => a.address)]).toEqual(["m1", WORDS, [message("m1").from.address]]);
    await waitFor(() => (s.el.textContent ?? "").includes(WORDS.slice(0, 20)), "the draft in the list");
    await pause(12_000);
    expect(saves(s), "written once").toHaveLength(1);
  }, 40_000);

  it("a forward comes back the same way, with its people", async () => {
    const server = new DraftServer([]);
    const first = await inbox(server);
    await openForward(first);
    await waitFor(() => forwardText(first.el) != null, "the forward editor");
    await typeForwardTo(first, "ben@example.invalid, ");
    await act(async () => { typeInto(forwardText(first.el)!, WORDS); });
    await settleEditor();
    await closeWindow(A);
    windowNamed(B);
    await mountShell("#/drafts", [message("m1")], [], { server });
    await waitFor(() => rowsOn(server).length === 1, "the draft on the account", 800);
    const row = rowsOn(server)[0]!;
    expect([row.forwardOfMessageId, row.inReplyToMessageId ?? null, row.body, row.to?.map((a) => a.address)])
      .toEqual(["m1", null, WORDS, ["ben@example.invalid"]]);
  }, 40_000);

  it("the desktop's one window finds its own words after a restart", async () => {
    Reflect.deleteProperty(navigator, "locks");
    setComposerScope("desktop-window");
    const server = new DraftServer([]);
    const first = await inbox(server);
    await typeReply(first);
    await closeWindow("desktop-window");
    resetComposerForTest();
    setComposerScope("desktop-window");
    const s = await inbox(server);
    await openLetter(s);
    await waitFor(() => replySurface(s.el) != null, "the reply editor with the letter");
    expect(replySurface(s.el)!.textContent).toContain(WORDS);
  }, 40_000);
});

describe("words that are left where they are", () => {
  const nothingHappens = async (server: DraftServer, before = 0): Promise<DraftShell> => {
    windowNamed(B);
    const s = await inbox(server);
    await openLetter(s);
    await pause(12_000);
    expect(replySurface(s.el), "an editor opened").toBeNull();
    expect(saves(s), "a draft was written").toEqual([]);
    expect(rowsOn(server)).toHaveLength(before);
    return s;
  };

  it("those of a window that is still open", async () => {
    const server = new DraftServer([]);
    await leftAtOnce(server);
    open.add(A);
    await nothingHappens(server);
  }, 40_000);

  it("those a browser without locks cannot tell about", async () => {
    const server = new DraftServer([]);
    await leftAtOnce(server);
    Reflect.deleteProperty(navigator, "locks");
    await nothingHappens(server);
  }, 40_000);

  it("those kept before a window was named beside them", async () => {
    const server = new DraftServer([]);
    await leftAtOnce(server);
    const { by, ...older } = readReplyMeta("m1", HARNESS_SCOPE);
    expect(by?.tab).toBe(A);
    writeReplyMeta("m1", older, HARNESS_SCOPE);
    await nothingHappens(server);
  }, 40_000);

  it("those of a letter that has a draft on the account: no second one is made", async () => {
    const server = new DraftServer([]);
    await leftAtOnce(server);
    server.rows.set("d-other", replyDraft("d-other", "m1", "Written on the other device."));
    windowNamed(B);
    const s = await mountShell("#/drafts", [message("m1")], [], { server });
    await pause(12_000);
    expect(saves(s)).toEqual([]);
    expect(rowsOn(server)).toHaveLength(1);
  }, 40_000);
});

describe("a reply that was sent and its window closed at once", () => {
  const sends = (s: DraftShell) => s.sent.filter((m) => m.kind === "mail_send");
  it.each([["while the send could be taken back", false], ["without a connection", true]])(
    "goes out and leaves no draft: %s",
    async (_when, offline) => {
      const server = new DraftServer([]);
      const first = await inbox(server);
      await typeReply(first);
      first.offline.on = offline;
      await press(actionIn(first.el, "Send"), "Send");
      await settleEditor();
      const { store } = first;
      await closeWindow(A);
      windowNamed(B);
      const s = await mountShell("#/ohbox", [message("m1")], [], { server, store });
      await openLetter(s);
      await pause(30_000);
      expect([sends(first).length + sends(s).length, saves(s).length, rowsOn(server).filter((d) => d.status === "draft").length])
        .toEqual([1, 0, 0]);
      expect(replySurface(s.el), "the sent words in an editor").toBeNull();
    },
    40_000,
  );
});

describe("a reply whose Send was never answered", () => {
  it("is not offered as an unsent one when the device lost its queue", async () => {
    const server = new DraftServer([]);
    await leftAtOnce(server);
    const press = { v: SEND_LOCK_FORMAT, lane: "m1", key: "the-press", at: Date.now(), draftId: null, fp: "the-words", subject: "m1" };
    window.localStorage.setItem(sendLocksKey(HARNESS_SCOPE), JSON.stringify([press]));
    windowNamed(B);
    const s = await inbox(server);
    await openLetter(s);
    await pause(12_000);
    expect(replySurface(s.el), "an editor with words that may have gone out").toBeNull();
    expect(rowsOn(server)).toEqual([]);
  }, 40_000);
});

/** The browser's own store, which keeps what a window noted of its last save for the windows after it. */
class DeviceStore extends MemoryMirrorStore {
  readonly readPersistedLocal = async <T,>(type: string, id: string): Promise<T | undefined> => this.get<T>(type, id);
}

describe("the same words once more under a letter that was answered with them", () => {
  it("stand in the letter again when the window was closed at once", async () => {
    const server = new DraftServer([]);
    const store = await storeWith([message("m1")], [], new DeviceStore());
    const first = await mountShell("#/ohbox", [message("m1")], [], { server, store });
    await typeReply(first);
    await waitFor(() => rowsOn(server).length === 1, "the first save", 800);
    await pause(1_000);
    await press(actionIn(first.el, "Send"), "Send");
    await pause(30_000);
    expect(first.sent.filter((m) => m.kind === "mail_send"), "the first one went out").toHaveLength(1);
    await press(letterVerb(first.el, "Reply"), "Reply");
    await waitFor(() => replySurface(first.el) != null, "the reply editor");
    await act(async () => { typeInto(replySurface(first.el)!, WORDS); });
    await settleEditor();
    await closeWindow(A);
    windowNamed(B);
    const s = await mountShell("#/ohbox", [message("m1")], [], { server, store });
    await openLetter(s);
    await waitFor(() => replySurface(s.el) != null, "the reply editor with the letter");
    expect(replySurface(s.el)!.textContent).toContain(WORDS);
  }, 40_000);
});

describe("words typed after the last save, and the window closed at once", () => {
  it("stand in the letter when it is opened again, in the one draft", async () => {
    const server = new DraftServer([]);
    const first = await inbox(server);
    await typeReply(first);
    await waitFor(() => rowsOn(server).length === 1, "the first save", 800);
    await pause(1_000);
    const saved = { ...rowsOn(server)[0]! };
    await act(async () => { typeInto(replySurface(first.el)!, `${WORDS} Bring a coat.`); });
    await settleEditor();
    // A window that is killed writes nothing on its way out: account and device stay as they are now.
    const device = Object.entries({ ...window.localStorage });
    await closeWindow(A);
    server.rows.set(saved.id, saved);
    window.localStorage.clear();
    for (const [key, value] of device) window.localStorage.setItem(key, value);
    windowNamed(B);
    const s = await inbox(server);
    await openLetter(s);
    await waitFor(() => replySurface(s.el) != null, "the reply editor with the letter");
    expect(replySurface(s.el)!.textContent).toContain("Bring a coat.");
    await pause(12_000);
    expect(rowsOn(server).map((d) => d.body)).toEqual([`${WORDS} Bring a coat.`]);
  }, 40_000);
});

describe("the page is left while a reply is open", () => {
  it("writes the words at once, not after the pause", async () => {
    const server = new DraftServer([]);
    const s = await inbox(server);
    await typeReply(s);
    const at = Date.now();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    try {
      await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
      await waitFor(() => rowsOn(server).length === 1, "the draft on the account");
      expect(Date.now() - at, "waited for the pause").toBeLessThan(1_500);
      expect(rowsOn(server)[0]!.body).toBe(WORDS);
    } finally {
      Reflect.deleteProperty(document, "visibilityState");
    }
    await pause(6_000);
    expect(saves(s), "written once").toHaveLength(1);
  }, 40_000);
});
