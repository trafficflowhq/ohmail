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
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { MemoryMirrorStore } from "@ohmail/client-engine";
import messages from "../messages/en.json";
import {
  COMPOSER_KEY, COMPOSE_DRAFT_PREFIX, COMPOSE_ROW_PREFIX, COMPOSE_SESSION_PREFIX, EMPTY_COMPOSE,
  composeSessionId, handOffComposer, markComposeRowHolds, readComposeDraft, resetComposerForTest, writeComposeDraft, writeComposeRow,
} from "@ohmail/app-logic/writing/compose";
import { holdsSig } from "@ohmail/app-logic/writing/compose-autosave";
import { UNDO_MS } from "@ohmail/app-logic/press/undo-window";
import { resetStorageOwnerForTest, setStorageOwner } from "@ohmail/app-logic/storage/storage-owner";
import { act, DraftServer, mountShell, press, stubDom, unmountAll, waitFor } from "./_draft-shell.js";
import { composeSend, letter } from "./_handoff-steps.js";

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
const pause = async (ms: number): Promise<void> => {
  await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
};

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
    const shell = await mountShell("#/drafts", [], [], { server });
    const list = await screen.findByRole("listbox", { name: messages.drafts.title });
    anotherTabClosesWithNewerWords(server, alternate);

    await press(within(list).getByRole("option", { name: new RegExp(SUBJECT) }), "open the saved draft");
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
    const alternateKept = () => Object.entries(window.localStorage).some(([key, data]) =>
      key.startsWith(COMPOSE_DRAFT_PREFIX) && data.includes(CORRECTION));
    expect(alternateKept(), "the correction remains in recovery storage").toBe(true);
    const restore = await screen.findByRole("button", { name: messages.compose.restoreDraft }, { timeout: 5_000 });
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

  it.each([["with a saved sequence", true], ["without a saved sequence", false]] as const)(
    "%s: no Restore when the newer version is confirmed, and Drafts opens that version",
    async (_, recordSequence) => {
      const server = new DraftServer([letter(D, SUBJECT, WORDS, RECIPIENT)]);
      closedAtSavedVersion(server, recordSequence);
      saveNewer(server);
      tab("tab-c");
      await mountShell("#/drafts", [], [], { server });
      const list = await screen.findByRole("listbox", { name: messages.drafts.title });
      await pause(2_300);
      expect(screen.queryByRole("button", { name: messages.compose.restoreDraft }), "Restore over a newer saved version").toBeNull();
      expect([...server.rows.values()].map((row) => row.body), "nothing written over the newer version").toEqual([NEWER]);
      await press(within(list).getByRole("option", { name: new RegExp(SUBJECT) }), "open the letter from Drafts");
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
    const restore = await screen.findByRole("button", { name: messages.compose.restoreDraft });
    await press(restore, "Restore the copy");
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
    await screen.findByRole("button", { name: messages.compose.restoreDraft }, { timeout: 5_000 });
  }, 30_000);
});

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
  await screen.findByRole("listbox", { name: messages.drafts.title });
  await pause(100);
  expect(screen.queryByRole("button", { name: messages.compose.restoreDraft })).toBeNull();
}, 30_000);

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
  await screen.findByRole("button", { name: messages.compose.restoreDraft });
  shell.syncHeld.on = false;
  await act(async () => { await shell.engine.syncOnce(); });
  expect(shell.engine.confirmedDraft(D)?.body).toBe(newer);
  expect(screen.queryByRole("button", { name: messages.compose.restoreDraft })).toBeNull();
  const list = await screen.findByRole("listbox", { name: messages.drafts.title });
  await press(within(list).getByRole("option", { name: new RegExp(SUBJECT) }), "open the letter from Drafts");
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
  expect(shell.engine.confirmedDraft(D)?.body).toBeNull();
  const restore = () => screen.queryByRole("button", { name: messages.compose.restoreDraft });
  if (kind === "edited") {
    await waitFor(() => restore() !== null, "Restore for the unsaved correction");
    await press(restore(), "Restore");
    expect(await bodyText()).toBe(CORRECTION);
  } else {
    await pause(300);
    expect(restore()).toBeNull();
    if (kind === "unavailable") expect(readComposeDraft(OWNER).body).toBe(WORDS);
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
  const restore = () => screen.queryByRole("button", { name: messages.compose.restoreDraft });
  await waitFor(() => refusedReads > 0, "the initial body read was refused");
  expect(restore()).toBeNull();
  bodyAvailable = true;
  expect(await shell.engine.readDraftBody(D)).toMatchObject({ body: WORDS, contentRevision: revision });
  await act(async () => {
    await shell.engine.syncOnce();
    await shell.engine.syncOnce();
  });
  expect(shell.engine.confirmedDraft(D)?.body).toBeNull();
  await waitFor(() => restore() !== null, "Restore offers the unsaved correction");
  await press(restore(), "Restore");
  expect(await bodyText()).toBe(CORRECTION);
}, 30_000);
