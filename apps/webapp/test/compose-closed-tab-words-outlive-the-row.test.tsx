/** @vitest-environment jsdom */
/**
 * WORDS A CLOSED TAB NEVER SAVED OUTLIVE THE SAVED DRAFT ENDING HERE. Tab A saves a letter, types a
 * correction and closes inside the autosave pause. This tab was already open; it opens the saved row
 * from Drafts and then sends or discards it. The correction is still offered by Restore in the next
 * tab. Only a detached editor of this browser hands its words to the row it reopens: reopening a row
 * from Drafts once took every closed tab's copy, so ending the row here spent the correction too and
 * Write never offered it again.
 */
import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { MemoryMirrorStore, OUTBOX_ATTENTION_DELAY_MS } from "@ohmail/client-engine";
import messages from "../messages/en.json";
import de from "../messages/de.json";
import type { EngineDraft, EngineMessage } from "@ohmail/wire";
import { setSendsInThreadForTest } from "@ohmail/app-logic/writing/mail-send";
import {
  COMPOSER_KEY, COMPOSE_DRAFT_PREFIX, COMPOSE_ROW_PREFIX, COMPOSE_SESSION_PREFIX, EMPTY_COMPOSE,
  clearSupersededComposeCopies, prepareDraftRecovery, composeSessionId, handOffComposer, markComposeRowHolds, resetComposerForTest, writeComposeDraft, writeComposeRow,
} from "@ohmail/app-logic/writing/compose";
import { holdsSig } from "@ohmail/app-logic/writing/compose-autosave";
import { UNDO_MS } from "@ohmail/app-logic/press/undo-window";
import { resetStorageOwnerForTest, setStorageOwner } from "@ohmail/app-logic/storage/storage-owner";
import { act, DraftServer, message, mountShell, press, stubDom, unmountAll, waitFor } from "./_draft-shell.js";
import { composerOn, composeSend, key, letter, navigate, sends, toasts } from "./_handoff-steps.js";
import { typeInto } from "./fixtures/rich-editor-driver.js";

const OWNER = "account-closed-tab";
const D = "saved-letter";
const SUBJECT = "Garden delivery";
const WORDS = "The seedlings are ready.";
const CORRECTION = `${WORDS} Please use the side entrance.`;
const RECIPIENT = { name: "Ben", address: "ben@example.invalid" };

const tab = (name: string): void => {
  resetComposerForTest();
  window.sessionStorage.setItem(COMPOSER_KEY, name);
};
const form = async () => within(await screen.findByRole("region", { name: messages.write.letter }));
const bodyText = async (): Promise<string> =>
  (await form()).getByRole("textbox", { name: messages.write.text }).textContent ?? "";
/** The editor's text as it stands now, for `waitFor`'s synchronous predicate. */
const bodyNow = (): string | null => {
  const region = screen.queryByRole("region", { name: messages.write.letter });
  return region === null ? null : within(region).queryByRole("textbox", { name: messages.write.text })?.textContent ?? null;
};
const pause = async (ms: number): Promise<void> => {
  await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
};

it("opens a cached draft when the undo receipt service is unavailable", async () => {
  const { HttpAdapter } = await import("@ohmail/client-engine");
  const { createSyncGate, registerSyncGate } = await import("@ohmail/app-logic/session/sync-scheduler");
  const { readReplyMeta, writeReplyMeta } = await import("@ohmail/app-logic/writing/mail-send");
  document.cookie = "tf_owner=" + OWNER + "; Path=/";
  onTestFinished(() => { document.cookie = "tf_owner=; Path=/; Max-Age=0"; });
  const key = "pending-undo";
  const lane = `undo-create:${key}`;
  const meta = { recipientText: { to: "unfinished" } };
  expect(writeReplyMeta(lane, meta, OWNER)).toBe(true);
  const fetchReceipt = vi.fn(async () => new Response(null, { status: 503 }));
  const gate = createSyncGate(OWNER);
  gate.confirm(OWNER);
  const adapter = gate.guard(new HttpAdapter({ baseUrl: "/api", fetch: fetchReceipt }));

  const server = new DraftServer([letter(D, SUBJECT, WORDS, RECIPIENT)]);
  tab("receipt-recovery");
  const shell = await mountShell("#/drafts", [], [], {
    server,
    prepareEngine(engine) {
      registerSyncGate(engine, gate);
      engine.draftUndoCreateFor = (id, keys) => adapter.draftUndoCreateFor?.(id, keys);
    },
  });
  const view = within(shell.el);
  const list = await view.findByRole("list", { name: messages.drafts.title });
  await press(within(list).getByRole("button", { name: new RegExp(SUBJECT) }).parentElement!, "open the saved draft");
  expect(fetchReceipt).toHaveBeenCalledTimes(1);
  expect(fetchReceipt).toHaveBeenCalledWith(
    `/api/drafts/${D}?undoCreate=${key}`,
    expect.objectContaining({ method: "GET" }),
  );
  const editor = await view.findByRole("region", { name: messages.write.letter }, { timeout: 2_000 })
    .catch(() => null);
  expect(editor, "the cached draft stayed closed after the receipt request failed").not.toBeNull();
  expect(within(editor!).getByRole("textbox", { name: messages.write.text }).textContent).toBe(WORDS);
  expect(readReplyMeta(lane, OWNER)).toEqual(meta);
  expect(toasts()).not.toContain(messages.drafts.bodyUnavailable);
}, 45_000);

/**
 * Tab A, another page of this browser: it held the saved row, typed past it, and closed. What its
 * `pagehide` leaves is one record under the account's handoff slot; written here without this page's
 * own handoff, which would detach the open page's composer.
 */
function anotherTabClosesWithNewerWords(server: DraftServer, alternate = false): void {
  const here = window.sessionStorage.getItem(COMPOSER_KEY)!;
  window.sessionStorage.setItem(COMPOSER_KEY, "tab-a");
  try {
    const saved = { ...EMPTY_COMPOSE, subject: SUBJECT, body: WORDS, to: RECIPIENT.address, fromMailboxId: "mb1" };
    composeSessionId(OWNER);
    writeComposeDraft(saved, OWNER);
    writeComposeRow(D, OWNER);
    markComposeRowHolds({
      row: D, sig: holdsSig(saved), fromMailboxId: saved.fromMailboxId, rev: server.rows.get(D)!.contentRevision!,
    }, OWNER);
    writeComposeDraft(alternate ? {
      ...saved,
      draftVersions: {
        yours: { text: CORRECTION, html: "" },
        draft: { text: WORDS, html: "", aiDraft: true },
        shown: "draft",
      },
    } : { ...saved, body: CORRECTION }, OWNER);
    const unit = [COMPOSE_SESSION_PREFIX, COMPOSE_ROW_PREFIX, COMPOSE_DRAFT_PREFIX].map((prefix) => {
      const key = Object.keys(window.localStorage).find((k) => k.startsWith(prefix) && k.endsWith(".tab-a"));
      return key === undefined ? null : window.localStorage.getItem(key);
    });
    expect(unit[1], "tab A's row").toBe(D);
    for (const key of Object.keys(window.localStorage)) if (key.endsWith(".tab-a")) window.localStorage.removeItem(key);
    window.localStorage.setItem(`${COMPOSE_DRAFT_PREFIX}${OWNER}:handoff:tab-a`, JSON.stringify(unit));
  } finally {
    window.sessionStorage.setItem(COMPOSER_KEY, here);
  }
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  resetComposerForTest();
  setStorageOwner(OWNER);
  stubDom();
});
afterEach(async () => {
  await unmountAll();
  resetStorageOwnerForTest();
});

describe("a closed tab's newer words, when this tab ends the saved draft", () => {
  it.each([
    ["send", "displayed correction", false],
    ["discard", "displayed correction", false],
    ["send", "typed alternate", true],
    ["discard", "typed alternate", true],
  ] as const)("%s here: the next tab offers the %s", async (end, _, alternate) => {
    const server = new DraftServer([letter(D, SUBJECT, WORDS, RECIPIENT)]);
    tab("tab-b");
    let shell = await mountShell("#/drafts", [], [], { server });
    const list = await screen.findByRole("list", { name: messages.drafts.title });
    anotherTabClosesWithNewerWords(server, alternate);

    await press(within(list).getByRole("button", { name: new RegExp(SUBJECT) }).parentElement!, "open the saved draft");
    await waitFor(() => document.querySelector('[role="region"][aria-label="New message"]') !== null, "the editor");
    expect(await bodyText(), "the row opens with what it holds, not another tab's unsent words").toBe(WORDS);

    if (end === "send") {
      await press(composeSend(shell.el) ?? null, "Send");
      await waitFor(() => server.rows.get(D)?.status === "sent", "the row sent");
    } else {
      await press((await form()).getByRole("button", { name: messages.write.discard }), "Discard");
      await pause(UNDO_MS);
      await waitFor(() => !server.rows.has(D), "the row discarded");
    }
    expect(Object.values(window.localStorage).some((v) => v.includes("side entrance")), "the closed tab's copy").toBe(true);

    await unmountAll();
    tab("tab-c");
    await mountShell("#/compose", [], [], { server });
    await pause(400);
    const { readReplyMeta } = await import("@ohmail/app-logic/writing/mail-send");
    const alternateKept = () => [...server.rows.values()].some(row =>
      readReplyMeta("draft:" + row.id, OWNER).recovery?.draftVersions?.yours.text === CORRECTION,
    ) || Object.entries(window.localStorage).some(([key, data]) =>
      key.startsWith(COMPOSE_DRAFT_PREFIX) && data.includes(CORRECTION));
    expect(alternateKept() || [...server.rows.values()].some(row => row.body === CORRECTION || JSON.stringify(row.replyAlternate)?.includes(CORRECTION)), "the correction remains available").toBe(true);
    const restore = (await screen.findByRole("button", { name: new RegExp(SUBJECT) }, { timeout: 5_000 })).parentElement!;
    await press(restore, "Restore draft");
    await waitFor(() => document.querySelector('[role="region"][aria-label="New message"]') !== null, "the restored editor");
    if (alternate) {
      const yourText = await screen.findByRole("button", { name: messages.write.draft.yours });
      await press(yourText, "Show the typed text");
    }
    expect(await bodyText()).toContain("Please use the side entrance.");
  }, 30_000);
});

/**
 * A CLOSED TAB'S COPY THAT HOLDS ONLY AN OLDER SAVED VERSION. Tab A saved the letter and closed with
 * nothing typed since; another tab then saved a newer version of the same row. Restore offered A's
 * copy and opened the older words over the newer row, and words typed after it split into a second
 * draft. The copy holds nothing the row lacks, so it is no longer offered.
 */
describe("a closed tab's copy of a version the row has moved past", () => {
  // A browser's lock manager, answering a task later as a browser does: the fresh tab offers a closed copy instead of taking it.
  beforeEach(() => {
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: async (_name: string, _options: unknown, run: (lock: object) => unknown) => {
          await new Promise((r) => setTimeout(r, 0));
          return run({});
        },
        query: async () => ({ held: [], pending: [] }),
      },
    });
  });
  afterEach(() => { Reflect.deleteProperty(navigator, "locks"); });
  const NEWER = `${WORDS} The red pencil is next to the map.`;
  const saveNewer = (server: DraftServer): void => {
    const row = server.rows.get(D)!;
    server.answer({
      kind: "draft_save", draftId: D, subject: SUBJECT, body: NEWER, html: null, to: row.to, cc: [], bcc: [],
      ifContentRevision: row.contentRevision,
    } as never);
  };
  /** Tab A, closed with exactly the words the row held at its last save. */
  function closedAtSavedVersion(server: DraftServer, recordSequence = true): void {
    tab("tab-a");
    const saved = { ...EMPTY_COMPOSE, subject: SUBJECT, body: WORDS, to: RECIPIENT.address, fromMailboxId: "mb1" };
    composeSessionId(OWNER);
    writeComposeDraft(saved, OWNER);
    writeComposeRow(D, OWNER);
    markComposeRowHolds({
      row: D, sig: holdsSig(saved), fromMailboxId: saved.fromMailboxId, rev: server.rows.get(D)!.contentRevision!,
      ...(recordSequence ? { seq: server.log.at(-1)!.seq } : {}),
    }, OWNER);
    handOffComposer();
  }

  it.each(["tab-a", "fresh"])("claims a locked saved letter only on reload in %s", async id => {
    const server = new DraftServer([letter(D, SUBJECT, WORDS, RECIPIENT)]);
    closedAtSavedVersion(server);
    const slot = `${COMPOSE_DRAFT_PREFIX}${OWNER}:handoff:tab-a`;
    const unit = JSON.parse(localStorage.getItem(slot)!);
    unit[2] = JSON.stringify({ ...JSON.parse(unit[2]), locked: true, to: `"${RECIPIENT.name}" <${RECIPIENT.address}>` });
    localStorage.setItem(slot, JSON.stringify(unit));
    const store = new MemoryMirrorStore();
    await store.load();
    await store.applyChanges(server.log);
    tab(id);
    // Run the first mirror notification before the asynchronous tab claim settles.
    prepareDraftRecovery(OWNER);
    clearSupersededComposeCopies(OWNER, row => server.rows.get(row), true);
    const reload = id === "tab-a";
    expect(localStorage.getItem(slot) !== null).toBe(reload);
    await mountShell(reload ? "#/compose" : "#/drafts", [], [], { server, store });
    await pause(300);
    if (reload) expect(await bodyText()).toBe(WORDS);
    else expect(screen.getAllByRole("button", { name: new RegExp(SUBJECT) }).filter((button) => button.matches(".oh-row-open")).map((button) => button.parentElement!)).toHaveLength(1);
    expect(localStorage.getItem(slot)).toBeNull();
    expect(toasts()).toBe("");
  }, 30_000);

  it.each([["with a saved sequence", true], ["without a saved sequence", false]] as const)(
    "%s: no Restore when the newer version is confirmed, and Drafts opens that version",
    async (_, recordSequence) => {
      const server = new DraftServer([letter(D, SUBJECT, WORDS, RECIPIENT)]);
      closedAtSavedVersion(server, recordSequence);
      saveNewer(server);
      tab("tab-c");
      await mountShell("#/drafts", [], [], { server });
      const list = await screen.findByRole("list", { name: messages.drafts.title });
      await pause(2_300);
      expect(screen.queryByRole("button", { name: messages.compose.restoreDraft }), "Restore over a newer saved version").toBeNull();
      expect([...server.rows.values()].map((row) => row.body), "nothing written over the newer version").toEqual([NEWER]);
      await press(within(list).getByRole("button", { name: new RegExp(SUBJECT) }).parentElement!, "open the letter from Drafts");
      await waitFor(() => document.querySelector('[role="region"][aria-label="New message"]') !== null, "the editor");
      expect(await bodyText()).toBe(NEWER);
    }, 30_000);

  it("offers the older-format copy when the server cannot confirm the mirror's version", async () => {
    const server = new DraftServer([letter(D, SUBJECT, WORDS, RECIPIENT)]);
    closedAtSavedVersion(server, false);
    saveNewer(server);
    tab("tab-c");
    const shell = await mountShell("#/drafts", [], [], {
      server,
      prepareEngine: (engine) => { engine.readDraftBody = async () => null; },
    });
    const restore = await screen.findByText(messages.drafts.localOnly, { exact: false });
    await press(restore.closest(".dr-row")!.querySelector<HTMLElement>('.oh-row[data-listing]'), "Restore the copy");
    await waitFor(() => screen.queryByRole("region", { name: messages.write.letter }) !== null, "the recovered editor");
    expect(await bodyText()).toBe(WORDS);
    expect(shell.engine.confirmedDraft(D)?.body).toBe(NEWER);
    expect([...server.rows.values()].map((row) => row.body)).toEqual([NEWER]);
  }, 30_000);

  it("CONTROL: a copy with words typed after its save is still offered over a newer version", async () => {
    const server = new DraftServer([letter(D, SUBJECT, WORDS, RECIPIENT)]);
    closedAtSavedVersion(server);
    // The same tab's copy, now with a correction typed inside the autosave pause.
    tab("tab-a2");
    anotherTabClosesWithNewerWords(server);
    saveNewer(server);
    tab("tab-c");
    await mountShell("#/drafts", [], [], { server });
    await waitFor(() => [...server.rows.values()].some(row => row.body === CORRECTION), "the correction in a separate draft");
  }, 30_000);
});

describe("an open draft follows a newer saved row", () => {
  const NEWER = `${WORDS} The red pencil is next to the map.`;
  const NEWEST = `${NEWER} The blue folder is on the desk.`;
  const saveNewer = (server: DraftServer): void => {
    const row = server.rows.get(D)!;
    server.answer({
      kind: "draft_save", draftId: D, subject: SUBJECT, body: NEWER, html: null, to: row.to, cc: [], bcc: [],
      ifContentRevision: row.contentRevision,
    } as never);
  };
  const saveNewest = (server: DraftServer): void => {
    const row = server.rows.get(D)!;
    server.answer({
      kind: "draft_save", draftId: D, subject: SUBJECT, body: NEWEST, html: null, to: row.to, cc: [], bcc: [],
      ifContentRevision: row.contentRevision,
    } as never);
  };

  it("reload-style row updates replace unchanged words in the open editor", async () => {
    const server = new DraftServer([letter(D, SUBJECT, WORDS, RECIPIENT)]);
    tab("second-browser");
    let shell = await mountShell("#/drafts", [], [], { server });
    const list = await screen.findByRole("list", { name: messages.drafts.title });
    await press(within(list).getByRole("button", { name: new RegExp(SUBJECT) }).parentElement!, "open the saved draft");
    await waitFor(() => document.querySelector('[role="region"][aria-label="New message"]') !== null, "the editor");
    expect(await bodyText()).toBe(WORDS);
    await unmountAll();
    shell = await mountShell("#/compose", [], [], { server });
    await waitFor(() => document.querySelector('[role="region"][aria-label="New message"]') !== null, "the reloaded editor");
    const sentBeforeFollow = shell.sent.length;

    saveNewer(server);
    await act(async () => { await shell.engine.syncOnce(); });
    await waitFor(() => bodyNow() === NEWER, "the newer saved words");
    saveNewest(server);
    await act(async () => { await shell.engine.syncOnce(); });
    await waitFor(() => bodyNow() === NEWEST, "the second newer saved words");
    await pause(2_200);
    expect(await bodyText()).toBe(NEWEST);
    expect(shell.sent.slice(sentBeforeFollow).filter((m) => m.kind === "draft_save")).toHaveLength(0);
  }, 30_000);

  it("keeps typing that happens while a newer body is being fetched", async () => {
    const server = new DraftServer([letter(D, SUBJECT, WORDS, RECIPIENT)]);
    tab("fetching-browser");
    let shell = await mountShell("#/drafts", [], [], { server });
    const list = await screen.findByRole("list", { name: messages.drafts.title });
    await press(within(list).getByRole("button", { name: new RegExp(SUBJECT) }).parentElement!, "open the saved draft");
    await waitFor(() => document.querySelector('[role="region"][aria-label="New message"]') !== null, "the editor");
    await unmountAll();
    shell = await mountShell("#/compose", [], [], { server });
    await waitFor(() => document.querySelector('[role="region"][aria-label="New message"]') !== null, "the reloaded editor");

    let calls = 0;
    let resolveBody: ((body: unknown) => void) | undefined;
    shell.engine.readDraftBody = async () => {
      calls += 1;
      return await new Promise((resolve) => { resolveBody = (body) => resolve(body as Parameters<typeof resolve>[0]); });
    };
    await shell.editElsewhere(D, { body: null });
    await act(async () => { await shell.engine.syncOnce(); });
    await waitFor(() => calls === 1, "the delayed body read");
    typeInto((await form()).getByRole("textbox", { name: messages.write.text }), `${WORDS} Typed while loading.`);
    await pause(20);
    const revision = shell.engine.confirmedDraft(D)?.contentRevision;
    resolveBody?.({ body: `${WORDS} Newer saved words.`, html: null, contentRevision: revision });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(await bodyText()).toContain("Typed while loading.");
  }, 30_000);

  it("keeps local edits and says that a newer version exists", async () => {
    const server = new DraftServer([letter(D, SUBJECT, WORDS, RECIPIENT)]);
    tab("edited-browser");
    const shell = await mountShell("#/drafts", [], [], { server });
    const list = await screen.findByRole("list", { name: messages.drafts.title });
    await press(within(list).getByRole("button", { name: new RegExp(SUBJECT) }).parentElement!, "open the saved draft");
    await waitFor(() => document.querySelector('[role="region"][aria-label="New message"]') !== null, "the editor");
    typeInto((await form()).getByRole("textbox", { name: messages.write.text }), `${WORDS} My local note.`);
    await pause(20);

    saveNewer(server);
    await act(async () => { await shell.engine.syncOnce(); });
    expect(await bodyText()).toContain("My local note.");
    expect(document.body.textContent).toContain("My local note.");
  }, 30_000);

  it("offers to send only the open copy as soon as an offline draft splits", async () => {
    const server = new DraftServer([letter(D, SUBJECT, WORDS, RECIPIENT)]);
    tab("offline-copy");
    const shell = await mountShell("#/drafts", [], [], { server });
    await press(screen.getByRole("button", { name: new RegExp(SUBJECT) }).parentElement!, "open the saved draft");
    const editor = (await form()).getByRole("textbox", { name: messages.write.text });
    shell.offline.on = true;
    await act(async () => { typeInto(editor, CORRECTION); });
    saveNewer(server);
    shell.offline.on = false;
    await act(async () => { await shell.engine.syncOnce(); });
    await waitFor(() => document.body.textContent?.includes(messages.compose.changedElsewhere.replace(/\.$/, "")) === true,
      "the conflict notice");
    const sendNew = (await form()).getByRole<HTMLButtonElement>("button", { name: messages.compose.sendAsNew });
    expect(sendNew.disabled).toBe(false);
    expect(sendNew.getAttribute("aria-disabled")).toBeNull();
    expect(sends(shell)).toHaveLength(0);
    await press(sendNew, messages.compose.sendAsNew);
    await waitFor(() => sends(shell).length === 1, "the open copy sends");
    expect(sends(shell)[0]).toMatchObject({ kind: "mail_send", body: CORRECTION });
    expect(server.rows.get(D)).toMatchObject({ status: "draft", body: NEWER });
  }, 30_000);

  it("does not call its own save changed elsewhere when more is typed before the next sync", async () => {
    const server = new DraftServer([letter(D, SUBJECT, WORDS, RECIPIENT)]);
    tab("own-save-browser");
    let shell = await mountShell("#/drafts", [], [], { server });
    const list = await screen.findByRole("list", { name: messages.drafts.title });
    await press(within(list).getByRole("button", { name: new RegExp(SUBJECT) }).parentElement!, "open the saved draft");
    await waitFor(() => document.querySelector('[role="region"][aria-label="New message"]') !== null, "the editor");
    await unmountAll();
    shell = await mountShell("#/compose", [], [], { server });
    const subject = (await form()).getByRole("textbox", { name: messages.write.subject }) as HTMLTextAreaElement;
    const setSubject = async (value: string): Promise<void> => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(subject, value);
        subject.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    await setSubject(`${SUBJECT}, first save`);
    await waitFor(() => server.rows.get(D)?.subject === `${SUBJECT}, first save`, "this tab's own save", 200);
    await setSubject(`${SUBJECT}, typed after the save`);
    await act(async () => { await shell.engine.syncOnce(); });
    await pause(20);
    // A notice row drops its sentence's closing full stop.
    const says = (line: string | undefined): boolean =>
      document.body.textContent?.includes((line ?? "\u0000").replace(/\.$/, "")) === true;
    expect({
      changed: says(messages.compose.changedElsewhere),
      unsaved: says(messages.compose.changedElsewhereUnsaved),
      subject: subject.value,
      rows: server.rows.size,
    }, "this tab's own save was called a change from elsewhere").toEqual({
      changed: false, unsaved: false, subject: `${SUBJECT}, typed after the save`, rows: 1,
    });
  }, 30_000);

  it("follows a later letter's newer saved words after a restored copy was discarded", async () => {
    const server = new DraftServer([letter(D, SUBJECT, WORDS, RECIPIENT)]);
    tab("recovered-browser");
    anotherTabClosesWithNewerWords(server);
    tab("fresh-browser");
    const shell = await mountShell("#/drafts", [], [], { server });
    await waitFor(() => server.rows.get(D)?.body === CORRECTION, "the correction saved");
    await press((await screen.findByRole("button", { name: new RegExp(SUBJECT) })).parentElement!, "open the recovered copy");
    await waitFor(() => bodyNow()?.includes(CORRECTION) === true, "the recovered editor");
    await press((await form()).getByRole("button", { name: messages.write.discard }), "Discard");
    await pause(UNDO_MS);
    await waitFor(() => !server.rows.has(D), "the restored copy discarded", 200);

    await act(async () => { window.location.hash = "#/compose"; });
    const subject = (await form()).getByRole("textbox", { name: messages.write.subject }) as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(subject, "Seed order");
      subject.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await waitFor(() => server.rows.size === 1, "the later letter saved", 200);
    const later = [...server.rows.keys()][0]!;
    await waitFor(() => shell.engine.confirmedDraft(later)?.subject === "Seed order", "the later letter mirrored", 200);
    await act(async () => { window.location.hash = "#/drafts"; });
    await screen.findByRole("list", { name: messages.drafts.title });
    await act(async () => { window.location.hash = "#/compose"; });
    await waitFor(() => (screen.queryByRole("textbox", { name: messages.write.subject }) as HTMLTextAreaElement | null)?.value === "Seed order",
      "the later letter resumed");

    const row = server.rows.get(later)!;
    server.answer({
      kind: "draft_save", draftId: later, subject: "Seed order", body: NEWER, html: null, to: row.to, cc: [], bcc: [],
      ifContentRevision: row.contentRevision,
    } as never);
    await act(async () => { await shell.engine.syncOnce(); });
    await waitFor(() => bodyNow() === NEWER, "the later letter's newer saved words");
  }, 30_000);
});

it.each(["unverified", "sending"] as const)("keeps closed edits behind the original %s send", async status => {
  const server = new DraftServer([{ ...letter(D, SUBJECT, WORDS, RECIPIENT), status }]);
  tab("reader");
  anotherTabClosesWithNewerWords(server);
  const shell = await mountShell("#/drafts", [], [], { server });
  const list = await screen.findByRole("list", { name: messages.drafts.title });
  await pause(150);
  const rows = within(list).getAllByRole("button", { name: new RegExp(SUBJECT) }).filter((button) => button.matches(".oh-row-open")).map((button) => button.parentElement!);
  expect(rows.map(row => row.closest(".dr-row")?.getAttribute("data-id"))).toEqual([D]);
  expect(localStorage.getItem(`${COMPOSE_DRAFT_PREFIX}${OWNER}:handoff:tab-a`)).toContain(CORRECTION);
  await press(rows[0]!, "open the held letter");
  await pause(150);
  const answers = within(await screen.findByRole("toolbar", { name: messages.drafts.heldActs }));
  expect(answers.getByRole("button", { name: messages.drafts.heldItWasSent })).toBeTruthy();
  expect(answers.getByRole("button", { name: messages.drafts.sendAgain })).toBeTruthy();
  expect(composeSend(shell.el)).toBeUndefined();
  expect(shell.el.textContent).toContain(WORDS);
  expect(localStorage.getItem(`${COMPOSE_DRAFT_PREFIX}${OWNER}:handoff:tab-a`)).toContain(CORRECTION);
  expect(server.rows.size).toBe(1);
}, 30_000);

it("no Restore when a closed tab only holds the current saved words", async () => {
  const server = new DraftServer([letter(D, SUBJECT, WORDS, RECIPIENT)]);
  tab("tab-a");
  const saved = { ...EMPTY_COMPOSE, subject: SUBJECT, body: WORDS, to: `"${RECIPIENT.name}" <${RECIPIENT.address}>`, fromMailboxId: "mb1" };
  composeSessionId(OWNER);
  writeComposeDraft(saved, OWNER);
  writeComposeRow(D, OWNER);
  markComposeRowHolds({ row: D, sig: holdsSig(saved), fromMailboxId: "mb1", rev: server.rows.get(D)!.contentRevision! }, OWNER);
  handOffComposer();
  tab("tab-c");
  await mountShell("#/drafts", [], [], { server });
  await screen.findByRole("list", { name: messages.drafts.title });
  await pause(100);
  expect(screen.getAllByRole("button", { name: new RegExp(SUBJECT) }).filter((button) => button.matches(".oh-row-open")).map((button) => button.parentElement!)).toHaveLength(1);
  expect(screen.queryByText(messages.drafts.localOnly, { exact: false })).toBeNull();
  expect(localStorage.getItem(`${COMPOSE_DRAFT_PREFIX}${OWNER}:handoff:tab-a`)).toBeNull();
  expect(screen.queryByRole("button", { name: messages.compose.restoreDraft })).toBeNull();
}, 30_000);

it.each(["identical", "saved alternate", "withheld alternate", "changed alternate", "local alternate", "changed sender", "unfinished recipient", "attachment"] as const)(
  "reconciles a lost save answer against the confirmed draft with %s",
  async (detail) => {
    const alternate = { shown: "yours", text: "A suggested correction.", html: "" } as const;
    const withheld = detail === "withheld alternate";
    const matchingAlternate = detail === "saved alternate" || withheld;
    const server = new DraftServer([{
      ...letter(D, SUBJECT, WORDS, RECIPIENT),
      ...(matchingAlternate ? { replyAlternate: alternate }
        : detail === "changed alternate" ? { replyAlternate: { ...alternate, text: "A different suggestion." } }
          : {}),
    }]);
    tab("lost-save-answer");
    const saved = { ...EMPTY_COMPOSE, subject: SUBJECT, body: WORDS, to: `"${RECIPIENT.name}" <${RECIPIENT.address}>`, fromMailboxId: "mb1" };
    const working: typeof EMPTY_COMPOSE = { ...saved };
    if (detail === "unfinished recipient") working.to += ", some unfinished";
    if (detail === "attachment") {
      working.missingAttachmentNames = ["plans.pdf"];
      working.holdMissingAttachments = true;
    }
    if (detail === "changed sender") working.fromMailboxId = "mb2";
    if (matchingAlternate || detail === "changed alternate" || detail === "local alternate") {
      working.draftVersions = {
        shown: "yours", yours: { text: WORDS, html: "" }, draft: alternate,
      };
    }
    composeSessionId(OWNER);
    writeComposeDraft(working, OWNER);
    writeComposeRow(D, OWNER);
    markComposeRowHolds({
      row: D, sig: holdsSig(saved), pending: holdsSig(saved), fromMailboxId: "mb1", rev: server.rows.get(D)!.contentRevision!,
    }, OWNER);
    handOffComposer();
    tab("reopen-after-lost-answer");
    if (withheld) {
      const row = server.rows.get(D)!;
      const store = new MemoryMirrorStore();
      await store.load();
      await store.applyChanges(server.log.map((change) => ({
        ...change, entity: { ...row, body: null, replyAlternate: undefined },
      })));
      await mountShell("#/drafts", [], [], {
        server, store, syncHeld: { on: true },
        prepareEngine: (engine) => {
          engine.readDraftBody = async () => ({
            body: WORDS, html: null, contentRevision: row.contentRevision, replyAlternate: alternate,
          });
        },
      });
    } else {
      await mountShell("#/drafts", [], [], { server });
    }
    await screen.findByRole("list", { name: messages.drafts.title });
    await pause(100);
    const restore = screen.queryByText(messages.drafts.localOnly, { exact: false });
    if (detail === "identical" || matchingAlternate) {
      expect(restore).toBeNull();
      const handoff = `${COMPOSE_DRAFT_PREFIX}${OWNER}:handoff:lost-save-answer`;
      expect(localStorage.getItem(handoff)).toBeNull();
    } else expect(restore).not.toBeNull();
  },
  30_000,
);

it("withdraws an adopted closed copy when a newer saved version reaches an initially empty mirror", async () => {
  const server = new DraftServer([letter(D, SUBJECT, WORDS, RECIPIENT)]);
  tab("tab-a");
  const saved = { ...EMPTY_COMPOSE, subject: SUBJECT, body: WORDS, to: RECIPIENT.address, fromMailboxId: "mb1" };
  composeSessionId(OWNER);
  writeComposeDraft(saved, OWNER);
  writeComposeRow(D, OWNER);
  markComposeRowHolds({
    row: D, sig: holdsSig(saved), fromMailboxId: "mb1", rev: server.rows.get(D)!.contentRevision!, seq: server.log[0]!.seq,
  }, OWNER);
  handOffComposer();
  const older = server.rows.get(D)!;
  const newer = `${WORDS} Leave the tray at the gate.`;
  server.answer({
    kind: "draft_save", draftId: D, subject: SUBJECT, body: newer, html: null, to: older.to, cc: [], bcc: [],
    ifContentRevision: older.contentRevision,
  });
  tab("tab-c");
  const shell = await mountShell("#/drafts", [], [], { server, store: new MemoryMirrorStore(), syncHeld: { on: true } });
  const pending = (await screen.findByRole("button", { name: new RegExp(SUBJECT) })).parentElement!;
  await press(pending, "check the local letter before sync");
  await pause(50);
  expect(screen.queryByRole("region", { name: messages.write.letter })).toBeNull();
  shell.syncHeld.on = false;
  await act(async () => { await shell.engine.syncOnce(); });
  expect(shell.engine.confirmedDraft(D)?.body).toBe(newer);
  expect(screen.queryByRole("button", { name: messages.compose.restoreDraft })).toBeNull();
  const list = await screen.findByRole("list", { name: messages.drafts.title });
  await press(within(list).getByRole("button", { name: new RegExp(SUBJECT) }).parentElement!, "open the letter from Drafts");
  expect(await bodyText()).toBe(newer);
  expect([...server.rows.values()].map((row) => row.body)).toEqual([newer]);
}, 30_000);

it.each(["same", "edited", "unavailable", "crashed"] as const)("Restore with a withheld body (%s)", async (kind) => {
  const server = new DraftServer([letter(D, SUBJECT, WORDS, RECIPIENT)]);
  tab("tab-a");
  const saved = { ...EMPTY_COMPOSE, subject: SUBJECT, body: WORDS, to: `"${RECIPIENT.name}" <${RECIPIENT.address}>`, fromMailboxId: "mb1" };
  composeSessionId(OWNER);
  writeComposeDraft(saved, OWNER);
  writeComposeRow(D, OWNER);
  markComposeRowHolds({ row: D, sig: holdsSig(saved), fromMailboxId: "mb1", rev: server.rows.get(D)!.contentRevision! }, OWNER);
  if (kind === "edited") writeComposeDraft({ ...saved, body: CORRECTION }, OWNER);
  if (kind === "crashed") {
    const key = `${COMPOSE_DRAFT_PREFIX}${OWNER}.tab-a`;
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), locked: true }));
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: async (_name: string, _options: unknown, run: (lock: object) => unknown) => run({}),
        query: async () => ({ held: [], pending: [] }),
      },
    });
    onTestFinished(() => { Reflect.deleteProperty(navigator, "locks"); });
  } else handOffComposer();
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges(server.log.map((change) => ({ ...change, entity: { ...server.rows.get(D)!, body: null, html: null } })));
  if (kind === "unavailable") server.rows.delete(D);
  tab("tab-c");
  const shell = await mountShell(kind === "crashed" ? "#/compose" : "#/drafts", [], [], { server, store, syncHeld: { on: true } });
  if (kind !== "edited") expect(shell.engine.confirmedDraft(D)?.body).toBeNull();
  const restore = () => screen.queryByText(messages.drafts.localOnly, { exact: false })?.closest(".dr-row")?.querySelector<HTMLElement>('.oh-row[data-listing]') ?? null;
  if (kind === "edited") {
    await waitFor(() => server.rows.get(D)?.body === CORRECTION, "the correction saved");
    await press((await screen.findByRole("button", {name:new RegExp(SUBJECT)})).parentElement!, "Open the correction");
    expect(await bodyText()).toBe(CORRECTION);
  } else {
    await pause(300);
    if (kind === "unavailable") {
      expect(restore()).toBeTruthy();
      await press(restore(), "Open the local copy");
      expect(await bodyText()).toBe(WORDS);
    } else expect(restore()).toBeNull();
  }
}, 30_000);

it("offers the closed tab's correction after the draft body becomes available", async () => {
  const server = new DraftServer([letter(D, SUBJECT, WORDS, RECIPIENT)]);
  tab("tab-a");
  const saved = { ...EMPTY_COMPOSE, subject: SUBJECT, body: WORDS, to: RECIPIENT.address, fromMailboxId: "mb1" };
  const revision = server.rows.get(D)!.contentRevision!;
  composeSessionId(OWNER);
  writeComposeDraft(saved, OWNER);
  writeComposeRow(D, OWNER);
  markComposeRowHolds({ row: D, sig: holdsSig(saved), fromMailboxId: "mb1", rev: revision }, OWNER);
  writeComposeDraft({ ...saved, body: CORRECTION }, OWNER);
  handOffComposer();
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges(server.log.map((change) => ({ ...change, entity: { ...server.rows.get(D)!, body: null, html: null } })));
  tab("tab-c");
  let refusedReads = 0;
  let bodyAvailable = false;
  const shell = await mountShell("#/drafts", [], [], {
    server, store, syncHeld: { on: true },
    prepareEngine: (engine) => {
      const read = engine.readDraftBody.bind(engine);
      engine.readDraftBody = (id) => {
        if (bodyAvailable) return read(id);
        refusedReads++;
        return Promise.resolve(null);
      };
    },
  });
  const restore = () => screen.queryByText(messages.drafts.localOnly, { exact: false })?.closest(".dr-row")?.querySelector<HTMLElement>('.oh-row[data-listing]') ?? null;
  await waitFor(() => refusedReads > 0, "the initial body read was refused");
  expect(restore()).toBeTruthy();
  expect(server.rows.get(D)?.body).toBe(WORDS);
  bodyAvailable = true;
  expect(await shell.engine.readDraftBody(D)).toMatchObject({ body: WORDS, contentRevision: revision });
  await act(async () => {
    await shell.engine.syncOnce();
    await shell.engine.syncOnce();
  });
  await waitFor(() => server.rows.get(D)?.body === CORRECTION, "the correction saved once the body arrived");
  expect(restore()).toBeNull();
  await press((await screen.findByRole("button", {name:new RegExp(SUBJECT)})).parentElement!, "Open the recovered draft");
  expect(await bodyText()).toBe(CORRECTION);
}, 30_000);

describe("Draft versions and Undo", () => {
const scope = "draft-list-regressions";
const subject = "Workshop instructions";
const opening = "The workshop begins with the same long introduction about collecting materials, checking the equipment and opening the side door for everyone. ";
const seed = () => letter("saved", subject, opening, { name: "Colleague", address: "fixture@example.invalid" });
const body = () => screen.getByRole("textbox", { name: messages.write.text });
const options = () => within(screen.getByRole("list", { name: messages.drafts.title }));
const unmount = async () => {
  await unmountAll();
  stubDom();
};

  beforeEach(() => {
    resetComposerForTest();
    setStorageOwner(scope);
  });
  afterEach(() => {
    vi.useRealTimers();
    setSendsInThreadForTest(null);
  });

it("the recovered row opens in the live language", async () => {
  window.sessionStorage.setItem(COMPOSER_KEY, "writer");
  composeSessionId(scope);
  writeComposeDraft({ ...EMPTY_COMPOSE, subject, body: opening, fromMailboxId: "mb1" }, scope);
  handOffComposer();
  resetComposerForTest();
  window.sessionStorage.setItem(COMPOSER_KEY, "reader");
  const shell = await mountShell("#/drafts", []);
  (await screen.findByRole("button", { name: new RegExp(subject) })).parentElement!;
  await shell.setLocale("de");
  expect(toasts()).not.toContain(de.compose.recoveredFromClosedTab.replace(/\.$/, ""));
  await press(screen.getByRole("button", { name: new RegExp(subject) }).parentElement!, "Open recovered draft");
  expect(screen.getByRole("textbox", { name: de.write.subject })).toHaveProperty("value", subject);
}, 30_000);

it("changing language keeps a separate draft's discard Undo in the active slot", async () => {
  window.sessionStorage.setItem(COMPOSER_KEY, "writer");
  composeSessionId(scope);
  writeComposeDraft({ ...EMPTY_COMPOSE, subject: "Recover these words", body: opening, fromMailboxId: "mb1" }, scope);
  handOffComposer();
  resetComposerForTest();
  window.sessionStorage.setItem(COMPOSER_KEY, "reader");
  const shell = await mountShell("#/drafts", [], [], { server: new DraftServer([seed()]) });
  (await screen.findByRole("button", { name: /Recover these words/ })).parentElement!;
  const row = options().getByRole("button", { name: new RegExp(subject) }).parentElement!;
  await press(within(row.parentElement!).getByRole("button", { name: messages.drafts.discard }), "Discard the separate draft");
  const undo = await screen.findByRole("button", { name: messages.ohbox.undo });
  await shell.setLocale("de");
  expect(screen.queryByRole("button", { name: de.compose.restoreDraft })).toBeNull();
  expect(undo.isConnected).toBe(true);
  await press(undo, "Undo the separate discard");
  expect(within(screen.getByRole("list", { name: de.drafts.title })).getByRole("button", { name: new RegExp(subject) }).parentElement!).toBeTruthy();
  await shell.setLocale("en");
  expect(screen.queryByRole("button", { name: messages.compose.restoreDraft })).toBeNull();
}, 30_000);

it("two saved versions show their different words in Drafts", async () => {
  const first = `${opening}Use the stone bridge.`;
  const second = `${opening}Use the wooden footpath.`;
  const server = new DraftServer([seed()]);
  const editing = await mountShell("#/drafts", [], [], { server });
  await composerOn(editing, "saved", subject);
  await act(async () => {
    typeInto(body(), second);
  });
  const other = await server.device();
  const existing = server.rows.get("saved")!;
  const changed = await other.mutate({
    kind: "draft_save", draftId: existing.id, ifContentRevision: existing.contentRevision,
    subject, body: first, to: existing.to, cc: [], bcc: [],
  });
  expect(changed.status).toBe("confirmed");
  await act(async () => { await editing.engine.syncOnce(); });
  await waitFor(() => [...server.rows.values()].some((row) => row.body === second), "the forked draft saves", 240);
  await unmount();
  window.localStorage.clear();
  await mountShell("#/drafts", [], [], { server });
  const stone = options().getByRole("button", { name: /stone bridge/ }).parentElement!;
  const wood = options().getByRole("button", { name: /wooden footpath/ }).parentElement!;
  expect(stone.textContent).toContain("stone bridge");
  expect(wood.textContent).toContain("wooden footpath");
  await press(stone, "open the stone bridge version");
  expect(body().textContent).toBe(first);
  await navigate("#/drafts");
  await press(options().getByRole("button", { name: /wooden footpath/ }).parentElement!, "open the wooden footpath version");
  expect(body().textContent).toBe(second);
}, 30_000);

it("saved drafts with identical text show their different files in Drafts", async () => {
  const bridge = { ...seed(), id: "bridge", attachmentNames: ["Bridge map.pdf"] };
  const footpath = { ...seed(), id: "footpath", attachmentNames: ["Footpath map.pdf"] };
  const empty = { ...seed(), id: "empty", attachmentNames: [] };
  const shell = await mountShell("#/drafts", [], [], { server: new DraftServer([bridge, footpath, empty]) });
  expect(shell.engine.confirmedDraft(bridge.id)?.attachmentNames).toEqual(bridge.attachmentNames);
  expect(shell.engine.confirmedDraft(footpath.id)?.attachmentNames).toEqual(footpath.attachmentNames);
  const rows = options().getAllByRole("button", { name: new RegExp(subject) }).filter((button) => button.matches(".oh-row-open")).map((button) => button.parentElement!);
  expect(rows).toHaveLength(3);
  expect(new Set(rows.map((row) => row.querySelector(".oh-row-open")?.getAttribute("aria-label"))).size).toBe(3);
  const bridgeRow = options().getByRole("button", { name: /Bridge map\.pdf/ }).parentElement!;
  const footpathRow = options().getByRole("button", { name: /Footpath map\.pdf/ }).parentElement!;
  expect(bridgeRow.textContent).toContain("Bridge map.pdf");
  expect(footpathRow.textContent).toContain("Footpath map.pdf");
  await press(bridgeRow, "open the bridge draft");
  expect(shell.el.querySelector('[data-id="bridge"] .oh-row[data-listing]')?.querySelector(".oh-row-open")?.getAttribute("aria-current")).toBe("true");
  await navigate("#/drafts");
  await press(options().getByRole("button", { name: /Footpath map\.pdf/ }).parentElement!, "open the footpath draft");
  expect(shell.el.querySelector('[data-id="footpath"] .oh-row[data-listing]')?.querySelector(".oh-row-open")?.getAttribute("aria-current")).toBe("true");
}, 30_000);

it("Undo takes an offline composer discard out of pending work", async () => {
  setSendsInThreadForTest(false);
  const server = new DraftServer([seed()]);
  const reader = message("awaiting-read", { unread: true });
  const shell = await mountShell("#/drafts", [reader], [], {
    server,
    prepareEngine(engine) {
      const mutate = engine.mutate.bind(engine);
      // Keep this send on disk so the offline Discard can withdraw it without asking a server.
      engine.mutate = (mutation, opts) => mutate(
        mutation, mutation.kind === "mail_send" ? { ...opts, undoMs: 60_000 } : opts,
      );
    },
  });
  await composerOn(shell, "saved", subject);
  shell.offline.on = true;
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  onTestFinished(() => { online.mockRestore(); });
  await act(async () => { window.dispatchEvent(new Event("offline")); });
  await act(async () => {
    await shell.engine.mutate({ kind: "move", messageId: reader.id, folder: "ohmail/News" });
  });
  await press(composeSend(shell.el) ?? null, "queue Send");
  await waitFor(() => shell.engine.pendingMutations().some((entry) => entry.mutation.kind === "mail_send"), "a send waits");
  const composer = within(screen.getByRole("region", { name: messages.write.letter }));
  await press(await composer.findByRole("button", { name: messages.write.discard }), "Discard");
  await press(await screen.findByRole("button", { name: messages.ohbox.undo }), "Undo");
  await waitFor(() => screen.queryByRole("textbox", { name: messages.write.text })?.textContent?.trim() === opening.trim(), "the restored draft");
  expect(shell.engine.pendingMutations().map((entry) => entry.mutation.kind)).not.toContain("draft_discard");
  expect(shell.engine.pendingMutations().map((entry) => entry.mutation.kind)).not.toContain("mail_send");
  expect(screen.queryByRole("button", { name: messages.sync.unsavedReview })).toBeNull();
  // Reconnect the browser while the server stays unreachable long enough to show the pending move.
  online.mockReturnValue(true);
  await act(async () => { window.dispatchEvent(new Event("online")); });
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + OUTBOX_ATTENTION_DELAY_MS + 1);
  onTestFinished(() => { clock.mockRestore(); });
  await act(async () => { await shell.engine.syncOnce(); });
  await press(
    await screen.findByRole("button", { name: messages.sync.unsavedReview }),
    "review pending changes",
  );
  const pending = within(await screen.findByRole("dialog"));
  expect(pending.getByText(messages.sync.unsavedKindMove)).toBeTruthy();
  expect(pending.queryByText(messages.sync.unsavedKindDraftDiscard)).toBeNull();
  await press(pending.getByRole("button", { name: messages.sync.unsavedHide }), "hide pending work");
  clock.mockRestore();
  shell.offline.on = false;
  await act(async () => { await shell.engine.flushPending(); await shell.engine.syncOnce(); });
  await unmount();
  await mountShell("#/drafts", [], [], { server });
  expect(options().getByRole("button", { name: new RegExp(subject) }).parentElement!).toBeTruthy();
  expect([...server.rows.values()].filter((row) => row.status === "draft")).toHaveLength(1);
  expect([...server.rows.values()].filter((row) => row.status === "sent")).toHaveLength(0);
}, 30_000);

it("Send and Done restores filing Undo after a reload", async () => {
  const source = message("source", { unread: true });
  const server = new DraftServer();
  const shell = await mountShell("#/ohbox", [source], [], { server });
  await press(screen.getByRole("button", { name: /Subject source/ }).parentElement!, "open the source");
  await key("r");
  const reply = await screen.findByRole("textbox", { name: messages.write.reply.text });
  await act(async () => {
    typeInto(reply, "I will bring the workshop materials.");
  });
  await press(screen.getByRole("button", { name: messages.reply.sendAndDone }), "Send and Done");
  await screen.findByRole("button", { name: messages.ohbox.undo });
  expect(shell.sent.filter((m) => m.kind === "mail_send")).toHaveLength(1);
  expect(shell.store.get<EngineMessage>("message", source.id)?.unread).toBe(false);

  await unmount();
  const restarted = await mountShell("#/ohbox", [], [], { store: shell.store, server });
  const replayAttempts = restarted.sent.filter((m) => m.kind === "mail_send").length;
  await press(screen.getByRole("button", { name: messages.ohbox.undo }), "Undo the filing");
  await waitFor(() => restarted.store.get<EngineMessage>("message", source.id)?.unread === true, "the restored source");
  expect(restarted.sent.filter((m) => m.kind === "mail_send")).toHaveLength(replayAttempts);
  expect(server.delivered.size).toBe(1);
}, 30_000);

it("a stale held discard says it is awaiting confirmation", async () => {
  const draft = seed();
  const server = new DraftServer([draft]);
  const device = await server.device();
  server.acceptedSendIsUnconfirmed = true;
  const deliveries = vi.spyOn(server, "answer");
  const delivery = await device.mutate({
    kind: "mail_send", draftId: draft.id, subject: draft.subject, body: draft.body ?? "",
    mailboxId: draft.mailboxId, threadId: null, inReplyTo: null, to: draft.to, cc: [], bcc: [],
  });
  expect(delivery.status).toBe("confirmed");
  const shell = await mountShell("#/drafts", [], [], { server });
  const row = options().getByRole("button", { name: new RegExp(subject) }).parentElement!;
  await press(row, "open the unconfirmed letter");
  shell.offline.on = true;
  shell.syncHeld.on = true;
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await act(async () => { window.dispatchEvent(new Event("offline")); });
  expect((await device.mutate({ kind: "draft_resolve", draftId: draft.id, outcome: "arrived" })).status).toBe("confirmed");

  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  await act(async () => {
    within(row.parentElement!).getByRole("button", { name: messages.drafts.discard }).click();
  });
  expect(screen.getByRole("button", { name: messages.ohbox.undo })).toBeTruthy();
  expect(toasts()).toMatch(/discard.*pending|confirm.*discard/i);
  expect(toasts()).not.toMatch(/^Discarded\b/);
  await act(async () => { await vi.advanceTimersByTimeAsync(UNDO_MS); });
  vi.useRealTimers();
  online.mockReturnValue(true);
  shell.offline.on = false;
  shell.syncHeld.on = false;
  await act(async () => { await shell.engine.flushPending(); await shell.engine.syncOnce(); });
  expect(screen.queryByRole("button", { name: new RegExp(subject) })).toBeNull();
  await waitFor(() => /already settled/i.test(toasts()), "the settlement notice");
  expect(deliveries.mock.calls.filter(([mutation]) => mutation.kind === "mail_send")).toHaveLength(1);
  expect(server.rows.get(draft.id)?.status).toBe("sent");
  await unmount();
  await mountShell("#/drafts", [], [], { server });
  expect(screen.queryByRole("button", { name: new RegExp(subject) })).toBeNull();
}, 30_000);

});
