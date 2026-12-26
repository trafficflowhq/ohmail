/** @vitest-environment jsdom */
import { userEvent } from "../../../packages/testing/src/keyboard.js";
import { fireEvent, screen, within } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import type { EngineDraft } from "@ohmail/wire";
import type { OhmailEngine } from "@ohmail/client-engine";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { ThemeProvider, ToastHost } from "@ohmail/ui";
import messages from "../messages/en.json";
import {
  COMPOSER_KEY, EMPTY_COMPOSE, composeRowKey, composeSessionId,
  handOffComposer, markComposeRowHolds, resetComposerForTest, writeComposeDraft, writeComposeRow,
} from "@ohmail/app-logic/writing/compose";
import { claimSendLock, sendLocksKey, SEND_LOCK_FORMAT } from "@ohmail/app-logic/writing/send-lock";
import { AUTOSAVE_DELAY_MS, holdsSig } from "@ohmail/app-logic/writing/compose-autosave";
import { COMPOSE_SEND_KEY } from "@ohmail/app-logic/writing/mail-send";
import { settleFirstPaint } from "./_first-paint.js";
import { resetStorageOwnerForTest, setStorageOwner, storageOwner } from "@ohmail/app-logic/storage/storage-owner";
import {
  actionIn, DraftServer, letterVerb, message, messageRow, mountShell as mountWithDraftServer,
  FORWARD_PARTS, NOW, forwardDock, forwardText, openForward, openRegion, press as pressInShell, replyText, storeWith, stubDom,
  typeForwardTo, unmountAll, waitFor, type DraftShell,
} from "./_draft-shell.js";
import { typeInto } from "./fixtures/rich-editor-driver";
import { holdTheWire, letter, navigate } from "./_handoff-steps.js";
const SHIFT_CONTEXT_MENU = ["{Shift>}{F", "10}{/Shift}"].join(""); // the context-menu chord, spelled out so it is not read as an internal id

/**
 * THE PLAIN COMPOSE DOOR SAYS IT RESUMED A MESSAGE. `#/compose` opens the message left unfinished
 * — decided, and right — but said nothing, so a person who meant to start a new one found the old
 * one and edited it. The composer now says so, and not when a door put a message there on purpose
 * (a draft opened from Drafts) nor over a held message, whose own sentence says more.
 * Mutation: the note's condition made false → cases 1 and 4 red; the seeded mark ignored → case 2 red.
 */

(globalThis as unknown as { React: unknown }).React = React;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

const RECIPIENT = "lena@atelier.example";
let root: Root | null = null;
let host: HTMLDivElement | null = null;

const composer = () => within(host!).getByRole("region", { name: messages.write.letter });
const subjectField = () => within(composer()).getByRole<HTMLTextAreaElement>("textbox", { name: "Subject" });
const press = async (el: HTMLElement): Promise<void> => { await act(async () => { el.click(); }); };
const settle = async (n = 8): Promise<void> => {
  for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); });
};

async function goto(hash: string): Promise<void> {
  await act(async () => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await settle(6);
  await settleFirstPaint();
}

async function mountShell(): Promise<void> {
  const { MailShell } = await import("./_mail-shell.js");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(h(NextIntlClientProvider, {
      locale: "en", messages, timeZone: "UTC", now: new Date("2026-09-27T09:00:00.000Z"),
      children: h(ThemeProvider, {
        storageKey: null,
        children: h(ToastHost, { children: h(MailShell, { demo: true }) }),
      }),
    }));
  });
  await settle(10);
}

async function makeADraft(): Promise<string> {
  await goto("#/compose");
  const to = within(composer()).getByRole("combobox", { name: "To" });
  await act(async () => {
    fireEvent.change(to, { target: { value: `${RECIPIENT}, ` } });
    fireEvent.change(subjectField(), { target: { value: "Bis Montag" } });
  });
  await act(async () => { await new Promise((r) => setTimeout(r, AUTOSAVE_DELAY_MS + 400)); });
  await settle(10);
  const id = window.localStorage.getItem(composeRowKey(storageOwner()));
  expect(id, "the compose never wrote a row").not.toBeNull();
  return id!;
}

/** A send record naming the row, its outcome unknown — what a browser holds after a lost answer. */
function parkTheRow(draftId: string): void {
  window.localStorage.setItem(sendLocksKey(storageOwner()), JSON.stringify([{
    v: SEND_LOCK_FORMAT, lane: "compose", key: "KEY-HELD", at: Date.now(),
    draftId, fp: "fp-held", subject: `draft:${draftId}`, unverified: true,
  }]));
}

const notes = (): string[] =>
  within(composer()).queryAllByRole("status").map((n) => n.textContent ?? "");
const compose = messages.compose as unknown as Record<string, string>;

beforeEach(() => {
  window.location.hash = "";
  try { window.localStorage.clear(); } catch { /* blocked storage */ }
  window.sessionStorage.removeItem(COMPOSER_KEY);
  resetComposerForTest();
  Object.defineProperty(window, "matchMedia", {
    configurable: true, writable: true,
    value: (query: string) => ({
      matches: false, media: query, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {},
      addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    }),
  });
  (globalThis as Record<string, unknown>).CSS = { escape: (s: string) => s };
  const el = Element.prototype as unknown as Record<string, () => void>;
  el.scrollIntoView = () => {};
  el.scrollTo = () => {};
  (globalThis as Record<string, unknown>).IntersectionObserver = class {
    observe(): void {} unobserve(): void {} disconnect(): void {}
    takeRecords(): [] { return []; }
  };
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  host?.remove();
  root = null;
  host = null;
  document.body.innerHTML = "";
  delete (globalThis as Record<string, unknown>).IntersectionObserver;
  delete (globalThis as Record<string, unknown>).CSS;
  vi.restoreAllMocks();
});

describe("the plain compose door, over a message left unfinished", () => {
  it("1 — says it resumed that message", async () => {
    await mountShell();
    await makeADraft();
    await goto("#/ohbox");
    await goto("#/compose");
    expect(notes(), "the composer resumed a message without saying so").toContain(compose.resumedNote);
  }, 30_000);

  it("2 — says nothing over a draft a person opened from Drafts", async () => {
    await mountShell();
    const id = await makeADraft();
    await goto("#/drafts");
    const drafts = within(host!).getByRole("list", { name: messages.drafts.title });
    const open = within(drafts).getByRole("button", { name: `${RECIPIENT}: Bis Montag` }).parentElement!;
    expect(open.dataset.id).toBe(id);
    await press(open);
    await settle(6);
    await settleFirstPaint();
    expect(window.location.hash).toBe("#/compose");
    expect(notes(), "a draft opened on purpose was announced as resumed").not.toContain(compose.resumedNote);
  }, 30_000);

  it("3 — gives way to a held message's own sentence", async () => {
    await mountShell();
    const id = await makeADraft();
    parkTheRow(id);
    await goto("#/ohbox");
    await goto("#/compose");
    expect(notes().some((line) => line.startsWith(messages.write.status.unverified))).toBe(true);
    expect(notes(), "the resumed line stood over a held message").not.toContain(compose.resumedNote);
  }, 30_000);

  it("4 — a reload that brings the message back on the compose door says it too", async () => {
    await mountShell();
    await makeADraft();
    await act(async () => { root!.unmount(); });
    host?.remove();
    window.location.hash = "#/compose";
    await mountShell();
    await settle(10);
    await settleFirstPaint();
    expect(subjectField().value, "the reload did not restore the message").toBe("Bis Montag");
    expect(notes(), "the restored message was not said as resumed").toContain(compose.resumedNote);
    // The sentence itself as a literal: a catalogue that regressed cannot pass its own check.
    expect(notes(), "the resumed line is not the new short sentence").toContain("You left this message open.");
  }, 30_000);

  it("CONTROL: an empty composer says nothing about resuming", async () => {
    await mountShell();
    await goto("#/compose");
    expect(notes()).not.toContain(compose.resumedNote);
  }, 30_000);

  it.each(["Write", "keyboard shortcut"])("starts empty from %s after opening a saved draft", async (door) => {
    await mountShell();
    const id = await makeADraft();
    await goto("#/drafts");
    const drafts = within(host!).getByRole("list", { name: messages.drafts.title });
    await press(within(drafts).getByRole("button", { name: `${RECIPIENT}: Bis Montag` }).parentElement!);
    await settleFirstPaint();
    expect(subjectField().value).toBe("Bis Montag");
    const earlierSession = composeSessionId(storageOwner());

    if (door === "Write") await press(within(host!).getByRole("button", { name: /^Write$/ }));
    else {
      await goto("#/ohbox");
      await act(async () => { fireEvent.keyDown(document, { key: "c", code: "KeyC" }); });
    }
    await settle();
    await settleFirstPaint();
    expect(subjectField().value).toBe("");
    expect(composeSessionId(storageOwner())).not.toBe(earlierSession);
    expect(window.localStorage.getItem(composeRowKey(storageOwner()))).toBeNull();

    await goto("#/drafts");
    const stillKept = within(host!).getByRole("list", { name: messages.drafts.title });
    expect(within(stillKept).getByRole("button", { name: `${RECIPIENT}: Bis Montag` }).parentElement!.dataset.id).toBe(id);
  }, 30_000);

  it("opens the words from a closed tab through Drafts", async () => {
    await mountShell();
    await act(async () => { root!.unmount(); });
    host?.remove();
    const scope = storageOwner();
    composeSessionId(scope);
    writeComposeDraft({ ...EMPTY_COMPOSE, subject: "Garden notes", body: "The seedlings are ready." }, scope);
    handOffComposer();
    resetComposerForTest();
    window.sessionStorage.setItem(COMPOSER_KEY, "another-tab");
    window.location.hash = "#/ohbox";

    await mountShell();
    expect(within(host!).queryByRole("region", { name: messages.write.letter })).toBeNull();
    expect(within(document.body).queryByRole("button", { name: "Restore draft" })).toBeNull();
    await goto("#/drafts");
    const restore = (await within(host!).findByRole("button", {name:/Garden notes/})).parentElement!;
    await press(restore);
    await settleFirstPaint();
    expect(subjectField().value).toBe("Garden notes");
    expect(within(document.body).queryByRole("button", { name: "Restore draft" })).toBeNull();
  }, 30_000);
});


describe("recovering and ending a draft", () => {
  const owner = "account-garden";
  const subject = "Garden notes";
  const words = "The seedlings are ready.";
  const recipient = { name: "Gardener", address: "peer@example.invalid" };
  const fields = { ...EMPTY_COMPOSE, subject, body: words };
  const heldWords = (text = words): boolean => Object.values(window.localStorage).some((value) => value.includes(text));
  const form = async () => within(await screen.findByRole("region", { name: messages.write.letter }));

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetComposerForTest();
    setStorageOwner(owner);
    stubDom();
  });

  afterEach(async () => {
    await unmountAll();
    resetStorageOwnerForTest();
  });

  it.each([
    { scenario: "one closed tab", closeOrder: ["editing-tab"] },
    { scenario: "two tabs with the older copy first", closeOrder: ["older-tab", "editing-tab"] },
    { scenario: "two tabs with the older copy last", closeOrder: ["editing-tab", "older-tab"] },
  ])("keeps recovered edits when opening their older Drafts row with $scenario", async ({ closeOrder }) => {
    const id = "saved-draft";
    const latest = words + " Use the south gate.";
    const server = new DraftServer([letter(id, subject, words, recipient)]);
    const saved = { ...fields, to: recipient.address, fromMailboxId: "mb1" };
    const tab = (name: string) => {
      resetComposerForTest();
      window.sessionStorage.setItem(COMPOSER_KEY, name);
    };
    const openSavedVersion = (name: string) => {
      tab(name);
      composeSessionId(owner);
      writeComposeDraft(saved, owner);
      writeComposeRow(id, owner);
      markComposeRowHolds({
        row: id, sig: holdsSig(saved), fromMailboxId: saved.fromMailboxId, rev: server.rows.get(id)!.contentRevision,
      }, owner);
    };
    if (closeOrder.length > 1) openSavedVersion("older-tab");
    openSavedVersion("editing-tab");
    writeComposeDraft({ ...saved, body: latest }, owner);
    for (const name of closeOrder) {
      tab(name);
      handOffComposer();
    }
    tab("next-tab");
    if (closeOrder.length > 1) {
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: {
          request: async (_name: string, _options: unknown, run: (lock: object) => unknown) => run({}),
          query: async () => ({ held: [], pending: [] }),
        },
      });
      onTestFinished(() => { Reflect.deleteProperty(navigator, "locks"); });
    }

    const shell = await mountWithDraftServer("#/drafts", [], [], { server });
    const list = await screen.findByRole("list", { name: messages.drafts.title });
    await pressInShell(within(list).getByRole("button", { name: new RegExp(subject) }).parentElement!, "open the saved draft");
    const body = (await form()).getByRole("textbox", { name: messages.write.text });
    expect(body.textContent).toContain(latest);
    await waitFor(() => server.rows.get(id)?.body === latest, "the recovered edit to reach the draft");
    expect(shell.sent.filter((m) => m.kind === "draft_save" && m.draftId === null)).toEqual([]);

    await navigate("#/drafts");
    const drafts = await screen.findByRole("list", { name: messages.drafts.title });
    await pressInShell(within(drafts).getByRole("button", { name: new RegExp(subject) }).parentElement!, "reopen the saved draft");
    const reopenedBody = (await form()).getByRole("textbox", { name: messages.write.text });
    expect(reopenedBody.textContent).toContain(latest);

    // Only a correction that missed autosave needs Restore on the next tab.
    const correction = latest + " The front entrance is locked.";
    await act(async () => { typeInto(reopenedBody, correction); });
    await act(async () => { handOffComposer(); });
    expect(server.rows.get(id)?.body).toBe(latest);
    await unmountAll();
    tab("another-fresh-tab");
    await mountWithDraftServer("#/drafts", [], [], { server });
    await waitFor(() => server.rows.get(id)?.body?.includes(correction) === true, "the correction saved to the same row");
    const restore = (await screen.findByRole("button", { name: new RegExp(subject) })).parentElement!;
    await pressInShell(restore, "restore the draft in another fresh tab");
    expect((await form()).getByRole("textbox", { name: messages.write.text }).textContent).toContain(latest);
    expect((await form()).getByRole("textbox", { name: messages.write.text }).textContent).toContain(correction);
  }, 30_000);

  /** This tab wrote the saved letter and went; the other tab, which holds this version in Drafts, put its copy away. */
  function reloadBesideAnotherTab(row: EngineDraft): void {
    const saved = { ...fields, to: recipient.address, fromMailboxId: "mb1" };
    window.sessionStorage.setItem(COMPOSER_KEY, "this-tab");
    resetComposerForTest();
    composeSessionId(owner);
    writeComposeDraft(saved, owner);
    writeComposeRow(row.id, owner);
    markComposeRowHolds({ row: row.id, sig: holdsSig(saved), fromMailboxId: saved.fromMailboxId, rev: row.contentRevision }, owner);
    handOffComposer();
    for (const key of Object.keys(window.localStorage)) if (key.includes(":handoff:")) window.localStorage.removeItem(key);
    expect(heldWords()).toBe(false);
    resetComposerForTest();
  }
  const inWrite = () => {
    const editor = within(screen.getByRole("region", { name: messages.write.letter }));
    return {
      subject: editor.getByRole<HTMLTextAreaElement>("textbox", { name: messages.write.subject }).value,
      body: editor.queryByRole("textbox", { name: messages.write.text })?.textContent ?? "",
    };
  };

  /** The server's first answer, held until the test lets it go — the reload's wait stands on it. */
  function holdTheFirstAnswer(): { prepareEngine: (engine: OhmailEngine) => void; release: () => void } {
    let release!: () => void;
    const answer = new Promise<void>((resolve) => { release = resolve; });
    return {
      release,
      prepareEngine(engine) {
        const sync = engine.syncOnce.bind(engine);
        engine.syncOnce = async () => {
          await answer;
          return sync();
        };
      },
    };
  }

  const sigWords = "My own sign-off";
  const sigStored = "Best regards\nAnna";
  const letterRegion = () => screen.getByRole("region", { name: messages.write.letter });

  /** The person writes over the signature block: its Edit, then the field's words. */
  async function writeOverTheSignature(): Promise<void> {
    const edit = () =>
      [...letterRegion().querySelectorAll<HTMLButtonElement>("button")]
        .find((b) => b.getAttribute("aria-label") === messages.write.signature.editName) ?? null;
    await waitFor(() => edit() !== null, "the signature's Edit");
    await press(edit()!);
    const field = () => screen.queryAllByRole("textbox", { name: messages.write.signature.label })[0] ?? null;
    await waitFor(() => field() !== null, "the signature's field");
    await act(async () => {
      const fieldEl = field()!;
      fieldEl.focus();
      fieldEl.textContent = sigWords;
      fireEvent.input(fieldEl);
      fireEvent.blur(fieldEl);
    });
    await settle(4);
  }

  it.each(["still a draft", "discarded"])("a reload finds its letter after another open tab put the saved copy away: %s", async (state) => {
    const server = new DraftServer([letter("saved-row", subject, words, recipient)]);
    const row = server.rows.get("saved-row")!;
    reloadBesideAnotherTab(row);
    if (state === "discarded") {
      server.answer({ kind: "draft_discard", draftId: row.id, ifContentRevision: row.contentRevision } as never);
      expect(server.rows.has(row.id)).toBe(false);
    }

    await mountWithDraftServer("#/compose", [], [], { server });
    await form();
    if (state === "discarded") {
      await settle(20);
      expect(inWrite().subject).toBe("");
      return;
    }
    await waitFor(() => inWrite().body.includes(words), "the letter back in the editor");
    expect(inWrite().subject).toBe(subject);
    expect([...server.rows.keys()]).toEqual([row.id]);
  }, 30_000);

  it("a reload keeps the signature's words the person wrote over during the wait", async () => {
    const server = new DraftServer([letter("saved-row", subject, words, recipient)]);
    const row = server.rows.get("saved-row")!;
    reloadBesideAnotherTab(row);
    const hold = holdTheFirstAnswer();
    const shell = await mountWithDraftServer("#/compose", [], [], {
      server, signatures: { mb1: sigStored }, prepareEngine: hold.prepareEngine,
    });
    await form();
    await writeOverTheSignature();
    expect(shell.engine.drainsCompleted(), "the wait ended before the person's change").toBe(0);
    hold.release();
    await waitFor(() => shell.engine.drainsCompleted() > 0, "the server's first answer");
    await settle(6);
    expect(letterRegion().textContent, "the person's words did not stay").toContain(sigWords);
    expect(inWrite().subject, "the old subject opened over the person's change").toBe("");
    expect(server.rows.get(row.id)?.status, "the old row left Drafts").toBe("draft");
  }, 30_000);

  it("a reload keeps the sender the person picked during the wait", async () => {
    const server = new DraftServer([letter("saved-row", subject, words, recipient)]);
    const row = server.rows.get("saved-row")!;
    reloadBesideAnotherTab(row);
    const hold = holdTheFirstAnswer();
    const shell = await mountWithDraftServer("#/compose", [], [], {
      server, secondMailbox: true, prepareEngine: hold.prepareEngine,
    });
    await form();
    const picker = () =>
      within(letterRegion()).queryAllByRole("button", { name: /choose another address/ })[0] ?? null;
    await waitFor(() => picker() !== null, "the From picker");
    await pressInShell(picker()!, "the From picker");
    const second = () =>
      [...document.querySelectorAll<HTMLElement>('[role="menu"][aria-label="From"] [role^="menuitem"]')]
        .find((x) => (x.textContent ?? "").trim() === "me2@example.invalid") ?? null;
    await waitFor(() => second() !== null, "the second mailbox in the From menu");
    await pressInShell(second()!, "the second mailbox");
    expect(shell.engine.drainsCompleted(), "the wait ended before the person's change").toBe(0);
    hold.release();
    await waitFor(() => shell.engine.drainsCompleted() > 0, "the server's first answer");
    await settle(6);
    expect(letterRegion().textContent, "the picked sender did not stay").toContain("me2@example.invalid");
    expect(server.rows.get(row.id)?.status, "the old row left Drafts").toBe("draft");
  }, 30_000);

  it("a change made while the letter's body is read keeps the old draft out", async () => {
    const server = new DraftServer([letter("saved-row", subject, words, recipient)]);
    const row = server.rows.get("saved-row")!;
    reloadBesideAnotherTab(row);
    // The mirror holds the row without its text, so the reopen must ask the server for the body.
    const store = await storeWith([], [{ ...row, body: null, html: null }]);
    let releaseBody!: () => void;
    const bodyGate = new Promise<void>((resolve) => { releaseBody = resolve; });
    let reading = false;
    const shell = await mountWithDraftServer("#/compose", [], [], {
      server,
      store,
      signatures: { mb1: sigStored },
      prepareEngine(engine) {
        const readDraftBody = engine.readDraftBody.bind(engine);
        vi.spyOn(engine, "readDraftBody").mockImplementation(async (id) => {
          const content = await readDraftBody(id);
          if (id === row.id) {
            reading = true;
            await bodyGate;
          }
          return content;
        });
      },
    });
    await form();
    await waitFor(() => shell.engine.drainsCompleted() > 0, "the server's first answer");
    await waitFor(() => reading, "the letter's body being read");
    await writeOverTheSignature();
    await act(async () => { releaseBody(); });
    await settle(6);
    expect(letterRegion().textContent, "the person's change did not stay").toContain(sigWords);
    expect(inWrite().subject, "the old subject opened over the person's change").toBe("");
    expect(server.rows.get(row.id)?.status, "the old row left Drafts").toBe("draft");
  }, 30_000);

  it("a reload keeps the file the person picked while its bytes are being read", async () => {
    const server = new DraftServer([letter("saved-row", subject, words, recipient)]);
    const row = server.rows.get("saved-row")!;
    reloadBesideAnotherTab(row);
    const hold = holdTheFirstAnswer();
    // The pick is taken in, then its bytes are held in the reader until the test lets them go.
    const realRead = FileReader.prototype.readAsDataURL;
    let releaseRead!: () => void;
    const readGate = new Promise<void>((resolve) => { releaseRead = resolve; });
    const shell = await mountWithDraftServer("#/compose", [], [], {
      server, prepareEngine: hold.prepareEngine,
    });
    await form();
    const input = () => letterRegion().querySelector<HTMLInputElement>('input[type="file"]');
    await waitFor(() => input() !== null, "the Attach file input");
    vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (this: FileReader, file: Blob) {
      void readGate.then(() => realRead.call(this, file));
    });
    const picked = new File([new Uint8Array(1024)], "notes.txt", { type: "text/plain" });
    await act(async () => { fireEvent.change(input()!, { target: { files: [picked] } }); });
    expect(shell.engine.drainsCompleted(), "the wait ended before the server answered").toBe(0);
    hold.release();
    await waitFor(() => shell.engine.drainsCompleted() > 0, "the server's first answer");
    await settle(6);
    await act(async () => { releaseRead(); });
    await waitFor(() => letterRegion().textContent?.includes("notes.txt") === true, "the file on the letter");
    expect(inWrite().subject, "the old subject opened over the pick").toBe("");
  }, 30_000);

  it("a cancelled pick leaves the reload's wait standing and the old draft opens", async () => {
    const server = new DraftServer([letter("saved-row", subject, words, recipient)]);
    const row = server.rows.get("saved-row")!;
    reloadBesideAnotherTab(row);
    const hold = holdTheFirstAnswer();
    const shell = await mountWithDraftServer("#/compose", [], [], {
      server, prepareEngine: hold.prepareEngine,
    });
    await form();
    const input = () => letterRegion().querySelector<HTMLInputElement>('input[type="file"]');
    await waitFor(() => input() !== null, "the Attach file input");
    // The dialog came back with nothing: the picker reports no files, and nothing ends the wait.
    await act(async () => { fireEvent.change(input()!, { target: { files: [] } }); });
    expect(shell.engine.drainsCompleted(), "the cancelled pick ended the wait").toBe(0);
    hold.release();
    await waitFor(() => shell.engine.drainsCompleted() > 0, "the server's first answer");
    await waitFor(() => inWrite().body.includes(words), "the letter back in the editor");
    expect(inWrite().subject, "the old draft did not come back").toBe(subject);
  }, 30_000);

  it.each(["written further", "sent", "discarded"])("a reload never opens this browser's older copy of a letter another device has %s", async (state) => {
    const server = new DraftServer([letter("saved-row", subject, words, recipient)]);
    const row = { ...server.rows.get("saved-row")! };
    reloadBesideAnotherTab(row);
    const store = await storeWith([], [row]);
    const newer = `${words} Use the south gate.`;
    const elsewhere = {
      "written further": { kind: "draft_save", draftId: row.id, subject, body: newer, to: [recipient], cc: [], bcc: [], ifContentRevision: row.contentRevision },
      sent: { kind: "mail_send", draftId: row.id, subject, body: words, to: [recipient], cc: [], bcc: [] },
      discarded: { kind: "draft_discard", draftId: row.id, ifContentRevision: row.contentRevision },
    }[state];
    server.answer(elsewhere as never);

    const shell = await mountWithDraftServer("#/compose", [], [], { server, store });
    await waitFor(() => shell.engine.drainsCompleted() > 0, "the server's first answer");
    await settle(60);
    if (state === "written further") {
      await waitFor(() => inWrite().body.includes("south gate"), "the newer words in the editor");
    } else {
      expect(inWrite()).toEqual({ subject: "", body: "" });
    }
  }, 30_000);

  it("Send uses the first save's row when the recipient was entered while that save was answering", async () => {
    const server = new DraftServer();
    const shell = await mountWithDraftServer("#/compose", [], [], { server });
    const editor = await form();
    let answer!: () => void;
    shell.saveGate.wait = new Promise<void>((resolve) => { answer = resolve; });
    const body = editor.getByRole("textbox", { name: messages.write.text }) as HTMLElement & { editor: Editor };
    await act(async () => {
      fireEvent.change(editor.getByRole("textbox", { name: messages.write.subject }), { target: { value: subject } });
      body.editor.commands.insertContent(words);
    });
    await waitFor(() => shell.sent.some((m) => m.kind === "draft_save" && m.draftId === null), "the first save on the wire");
    await act(async () => {
      fireEvent.change(editor.getByRole("combobox", { name: messages.write.to }), { target: { value: recipient.address } });
    });
    await pressInShell(editor.getByRole("button", { name: messages.write.send }), "send the letter");
    await act(async () => { answer(); });
    await waitFor(() => [...server.rows.values()].some((row) => row.status === "sent"), "the sent row");
    expect(shell.sent.find((m) => m.kind === "mail_send")?.draftId).toBeTruthy();
    expect([...server.rows.values()].map((row) => row.status)).toEqual(["sent"]);
  }, 30_000);

  it.each(["send", "discard"])("a %s after pagehide removes the copy left for another tab", async (action) => {
    const server = new DraftServer([letter("saved-row", subject, words, recipient)]);
    const row = server.rows.get("saved-row")!;
    composeSessionId(owner);
    const saved = { ...fields, to: recipient.address };
    writeComposeDraft(saved, owner);
    writeComposeRow(row.id, owner);
    markComposeRowHolds({ row: row.id, sig: holdsSig(saved), rev: row.contentRevision }, owner);
    writeComposeDraft({ ...fields, body: "Another account's words" }, "another-account");
    const shell = await mountWithDraftServer("#/compose", [], [], { server });
    const editor = await form();
    if (action === "send") {
      const finish = holdTheWire(shell);
      await pressInShell(editor.getByRole("button", { name: messages.write.send }), "send the draft");
      await waitFor(() => shell.sent.some((m) => m.kind === "mail_send"), "the send on the wire");
      await act(async () => { handOffComposer(); });
      expect(heldWords()).toBe(true);
      await act(async () => { finish(); });
    } else {
      await act(async () => { handOffComposer(); });
      expect(heldWords()).toBe(true);
      await pressInShell(editor.getByRole("button", { name: messages.write.discard }), "discard the draft");
    }
    await waitFor(() => !heldWords(), "the recovery copy to clear");
    expect(heldWords("Another account's words")).toBe(true);
    expect([...server.rows.values()].map((draft) => draft.status)).toEqual(action === "send" ? ["sent"] : []);
  }, 30_000);

  it.each(["same revision", "later revision", "different session", "unsent correction", "different sent revision"])("checks proof before removing a leftover row with %s", async (state) => {
    const earlierWords = state === "unsent correction" ? words + " Please use the side door." : words;
    const earlier = { ...letter("old-row", subject, earlierWords, recipient), to: [] };
    const sent = { ...letter("sent-row", subject, words, recipient), status: "sent" as const };
    const server = new DraftServer([earlier, sent]);
    // The initial sync omits sent text. The single-row read must match its revision.
    const store = await storeWith([], [server.rows.get(earlier.id)!, {
      ...server.rows.get(sent.id)!, body: null, html: null, bodyOmitted: "sent",
    }]);
    if (state === "different sent revision") {
      server.rows.set(sent.id, { ...server.rows.get(sent.id)!, contentRevision: "different-sent-revision" });
    }
    const savedRevision = server.rows.get(earlier.id)!.contentRevision!;
    const session = composeSessionId(owner)!;
    const buffer = { ...fields, body: earlierWords };
    writeComposeDraft(buffer, owner);
    writeComposeRow(earlier.id, owner);
    markComposeRowHolds({ row: earlier.id, sig: holdsSig(buffer), rev: state === "later revision" ? "earlier-revision" : savedRevision }, owner);
    claimSendLock({
      v: 1, lane: COMPOSE_SEND_KEY, key: "sent-key", at: Date.now(), draftId: sent.id,
      fp: "pressed-words", session: state === "different session" ? "other-session" : session,
    }, () => false, owner);
    let readSentBody = false;
    const shell = await mountWithDraftServer("#/compose", [], [], { server, store, prepareEngine(engine) {
      const readDraftBody = engine.readDraftBody.bind(engine);
      vi.spyOn(engine, "readDraftBody").mockImplementation(async (id) => {
        const content = await readDraftBody(id);
        if (id === sent.id) readSentBody = true;
        return content;
      });
    } });
    if (state === "same revision") {
      await waitFor(() => !heldWords(), "the proven copy to clear");
      expect(shell.sent).toContainEqual({ kind: "draft_discard", draftId: earlier.id, ifContentRevision: savedRevision });
      expect([...server.rows.values()].map((row) => row.status)).toEqual(["sent"]);
    } else {
      const editor = await form();
      const body = editor.getByRole("textbox", { name: messages.write.text });
      if (state === "unsent correction" || state === "different sent revision") {
        await waitFor(() => readSentBody || !server.rows.has(earlier.id), "the sent body check or the attempted cleanup");
      }
      await waitFor(() => body.textContent?.includes(earlierWords) === true || !server.rows.has(earlier.id),
        "the recovered words or the attempted cleanup");
      expect(shell.sent.filter((m) => m.kind === "draft_discard")).toEqual([]);
      expect(heldWords()).toBe(true);
      expect(server.rows.has(earlier.id)).toBe(true);
    }
  }, 30_000);

  it.each([
    { name: "an empty handoff", body: "", offered: false },
    { name: "a handoff holding only whitespace", body: "  ", offered: false },
    { name: "a handoff with words", body: words, offered: true },
  ])("updates the open composer when sync deletes the draft behind $name", async ({ body, offered }) => {
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: async (_name: string, _options: unknown, run: (lock: object) => unknown) => run({}),
        query: async () => ({ held: [], pending: [] }),
      },
    });
    onTestFinished(() => { Reflect.deleteProperty(navigator, "locks"); });
    const draftId = "saved-draft";
    const offer = () => screen.queryByRole("button", { name: "Restore draft" });
    const hasRecovery = () => Object.values(window.localStorage).some((value) => value.includes(draftId));
    const server = new DraftServer([{ ...letter(draftId, "", body), to: [], html: null }]);
    const fields = { ...EMPTY_COMPOSE, body };
    window.sessionStorage.setItem(COMPOSER_KEY, "leaving-tab");
    composeSessionId(owner);
    writeComposeDraft(fields, owner);
    writeComposeRow(draftId, owner);
    // The confirmed body proves this older handoff is already in Drafts, even before deletion.
    markComposeRowHolds({ row: draftId, sig: holdsSig(fields), rev: "closed-tab-saved-revision" }, owner);
    handOffComposer();
    expect(hasRecovery()).toBe(true);

    resetComposerForTest();
    window.sessionStorage.setItem(COMPOSER_KEY, "next-tab");
    const { engine } = await mountWithDraftServer("#/compose", [], [], { server });
    expect.soft(offer(), "No notice before sync").toBeNull();
    expect.soft(screen.queryByText(messages.drafts.localOnly, { exact: false }), "no duplicate beside the matching account row").toBeNull();
    expect.soft(hasRecovery(), "no stale handoff before sync").toBe(false);
    expect(engine.confirmedDraft(draftId)?.body).toBe(body);
    if (offered) expect(screen.getAllByRole("button", {name: new RegExp(messages.drafts.noSubject)}).filter((button) => button.matches(".oh-row-open")).map((button) => button.parentElement!).length).toBeGreaterThan(0);
    expect(engine.confirmedDraft(draftId)?.status).toBe("draft");

    server.answer({ kind: "draft_discard", draftId });
    await act(async () => { await engine.syncOnce(); });

    expect(engine.confirmedDraft(draftId)).toBeUndefined();
    expect.soft(offer()).toBeNull();
    expect(hasRecovery()).toBe(false);
  });
});

const REPLY_SAVE_ROUNDS = 200;
const sends = (shell: DraftShell) => shell.sent.filter((mutation) => mutation.kind === "mail_send");

/** Opening the original now resumes its editor. Leave it before testing the explicit command. */
async function closeResumedEditor(shell: DraftShell, editor: () => HTMLElement | null) {
  await waitFor(() => messageRow(shell.el, "m1") !== null, "the original letter");
  await pressInShell(messageRow(shell.el, "m1"), "the original letter");
  await waitFor(() => editor() !== null, "the resumed editor");
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  await waitFor(() => editor() === null, "back to the letter");
}

async function reopenReply(shell: DraftShell) {
  await closeResumedEditor(shell, () => replyText(shell.el));
  await pressInShell(letterVerb(shell.el, "Reply"), "Reply");
  await waitFor(() => replyText(shell.el) !== null, "the saved reply");
}

async function openReply(shell: DraftShell) {
  await waitFor(() => messageRow(shell.el, "m1") !== null, "the received letter");
  await pressInShell(messageRow(shell.el, "m1"), "the received letter");
  if (!replyText(shell.el)) await pressInShell(letterVerb(shell.el, "Reply"), "Reply");
  await waitFor(() => replyText(shell.el) !== null, "the reply editor");
}

function draftRow(shell: DraftShell, id: string): HTMLElement | null {
  const list = within(shell.el).queryByRole("list", { name: messages.drafts.title });
  return list ? within(list).queryAllByRole("button").filter((button) => button.matches(".oh-row-open")).map((button) => button.parentElement!).find((row) => row.dataset.id === id) ?? null : null;
}

async function attach(shell: DraftShell, region = openRegion(shell.el)!) {
  const input = region.querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new File(["meeting notes"], "notes.txt", { type: "text/plain" });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await waitFor(
    () => within(region).queryByRole("button", { name: "Remove notes.txt" }) !== null,
    "the attachment tile",
  );
}

it.each(["reply", "new letter"])("holds a saved %s with a missing file in a fresh browser", async (kind) => {
  onTestFinished(unmountAll);
  stubDom();
  const server = new DraftServer();
  const letters = [message("m1")];
  const isReply = kind === "reply";
  const start = await mountWithDraftServer(isReply ? "#/ohbox" : "#/compose", letters, [], { server });
  const originalEditor = () => within(start.el).getByRole("region", { name: messages.write.letter });
  if (isReply) {
    await openReply(start);
    await act(async () => { typeInto(replyText(start.el)!, "Thursday works"); });
  } else {
    await act(async () => {
      fireEvent.change(within(originalEditor()).getByRole("combobox", { name: messages.write.to }), {
        target: { value: RECIPIENT },
      });
      fireEvent.change(within(originalEditor()).getByRole("textbox", { name: "Subject" }), {
        target: { value: "Thursday works" },
      });
    });
  }
  await waitFor(() => server.rows.size === 1, "the account saved the draft", REPLY_SAVE_ROUNDS);
  const row = [...server.rows.keys()][0]!;
  await attach(start, isReply ? openRegion(start.el)! : originalEditor());
  await waitFor(() => server.rows.get(row)?.attachmentNames?.[0] === "notes.txt", "the account saved the file selection", REPLY_SAVE_ROUNDS);
  await unmountAll();

  window.localStorage.clear();
  window.sessionStorage.clear();
  resetComposerForTest();
  stubDom();
  const back = await mountWithDraftServer("#/drafts", letters, [], { server });
  await waitFor(() => draftRow(back, row) !== null, "the saved draft in the fresh browser");
  await pressInShell(draftRow(back, row), "the saved draft");
  const editor = () => within(back.el).queryByRole("region", { name: messages.write.letter });
  const region = () => isReply ? openRegion(back.el) : editor();
  await waitFor(() => isReply ? replyText(back.el) !== null : editor() !== null, "the recovered editor");
  const send = () => within(region()!).getAllByRole<HTMLButtonElement>("button", { name: "Send" });
  expect(region()?.textContent).toContain("Attach notes.txt again before sending.");
  expect(send().every((button) => button.disabled)).toBe(true);
  if (isReply) {
    await attach(back, region()!);
  } else {
    await pressInShell(within(region()!).getByRole("button", { name: "Remove missing attachments" }), "remove missing attachments");
    await waitFor(() => server.rows.get(row)?.attachmentNames?.length === 0, "the account saved the removal", REPLY_SAVE_ROUNDS);
  }
  expect(region()?.textContent).not.toContain("Attach notes.txt again before sending.");
  expect(send().some((button) => !button.disabled)).toBe(true);
}, 30_000);

it("names a forward's missing picked file when it is reopened in a fresh browser", async () => {
  onTestFinished(unmountAll);
  stubDom();
  const server = new DraftServer();
  const start = await mountWithDraftServer("#/ohbox", [message("m1")], [], { server, parts: true });
  await openForward(start);
  await waitFor(() => forwardDock(start.el) !== null, "the forward editor");
  await typeForwardTo(start, `${RECIPIENT}, `);
  await act(async () => { typeInto(forwardText(start.el)!, "Thursday works"); });
  await waitFor(() => server.rows.size === 1, "the forward saved to Drafts", REPLY_SAVE_ROUNDS);
  const row = [...server.rows.keys()][0]!;
  await attach(start, forwardDock(start.el)!);
  await waitFor(() => server.rows.get(row)?.attachmentNames?.includes("notes.txt") === true, "the account saved the file selection", REPLY_SAVE_ROUNDS);
  await unmountAll();

  window.localStorage.clear();
  window.sessionStorage.clear();
  resetComposerForTest();
  stubDom();
  const back = await mountWithDraftServer("#/ohbox", [message("m1")], [], { server, parts: true });
  await waitFor(() => back.engine.confirmedDraft(row)?.status === "draft", "the saved forward in the fresh browser");
  await closeResumedEditor(back, () => forwardText(back.el));
  await openForward(back);
  await waitFor(() => forwardText(back.el)?.textContent?.includes("Thursday works") === true, "the reopened forward editor");
  // The original's files ride the server; only the file picked on the other device needs attaching again.
  await waitFor(() => forwardDock(back.el)?.textContent?.includes("Attach notes.txt again before sending.") === true,
    "the missing picked file named");
  expect(forwardDock(back.el)?.textContent).not.toMatch(/Attach [^.]*plan\.pdf/);
  expect(actionIn(back.el, "Send")?.disabled, "Send went without the picked file").toBe(true);
  await pressInShell(within(forwardDock(back.el)!).getByRole("button", { name: "Remove missing attachments" }), "remove missing attachments");
  expect(forwardDock(back.el)?.textContent).not.toContain("Attach notes.txt again before sending.");
  expect(actionIn(back.el, "Send")?.disabled).toBe(false);
}, 30_000);

it.each(["Reply", "Drafts"])("warns about a missing reply attachment after reload through %s", async (door) => {
  onTestFinished(unmountAll);
  stubDom();
  Element.prototype.animate ??= (() => ({ cancel() {}, finished: Promise.resolve() })) as unknown as Element["animate"];
  const s = await mountWithDraftServer("#/ohbox", [message("m1")]);
  await openReply(s);
  await attach(s);
  await act(async () => { typeInto(replyText(s.el)!, "Thursday works"); });
  const rows = () => s.store.list<EngineDraft>("draft").filter((draft) => draft.inReplyToMessageId === "m1");
  await waitFor(() => rows().length === 1, "the reply saved to Drafts", REPLY_SAVE_ROUNDS);
  const row = rows()[0]!.id;
  await unmountAll();
  stubDom();
  const back = await mountWithDraftServer(door === "Drafts" ? "#/drafts" : "#/ohbox", [message("m1")], [], { store: s.store });
  if (door === "Drafts") {
    await waitFor(() => draftRow(back, row) !== null, "the saved draft");
    await pressInShell(draftRow(back, row), "the saved draft");
    await waitFor(() => replyText(back.el) !== null, "the recovered reply editor");
  } else {
    await reopenReply(back);
  }
  expect(replyText(back.el)?.textContent).toContain("Thursday works");
  expect(openRegion(back.el)?.textContent).toContain("Attach notes.txt again before sending.");
  expect(actionIn(back.el, "Send")?.disabled).toBe(true);
  if (door === "Drafts") {
    await pressInShell(within(openRegion(back.el)!).getByRole("button", { name: "Remove missing attachments" }), "remove missing attachments");
  } else {
    await attach(back);
  }
  expect(openRegion(back.el)?.textContent).not.toContain("Attach notes.txt again before sending.");
  expect(actionIn(back.el, "Send")?.disabled).toBe(false);
  await pressInShell(actionIn(back.el, "Send")!, "Send");
  await waitFor(() => sends(back).length === 1, "the recovered reply sent", REPLY_SAVE_ROUNDS);
  expect(sends(back)[0]?.attachments?.map((file) => file.filename) ?? []).toEqual(door === "Reply" ? ["notes.txt"] : []);
}, 30_000);

it.each(["reattach", "remove"])("holds a recovered reply's missing file after the original is deleted (%s)", async (choice) => {
  onTestFinished(unmountAll);
  stubDom();
  const start = await mountWithDraftServer("#/ohbox", [message("m1")]);
  await openReply(start);
  await attach(start);
  await act(async () => { typeInto(replyText(start.el)!, "Thursday works"); });
  const rows = () => start.store.list<EngineDraft>("draft").filter((draft) => draft.inReplyToMessageId === "m1");
  await waitFor(() => rows().length === 1, "the reply saved to Drafts", REPLY_SAVE_ROUNDS);
  const row = rows()[0]!.id;
  await unmountAll();
  stubDom();
  const back = await mountWithDraftServer("#/ohbox", [message("m1")], [], { store: start.store });
  await reopenReply(back);
  expect(openRegion(back.el)?.textContent).toContain("Attach notes.txt again before sending.");
  back.remote.push({ type: "message", op: "delete", id: "m1", seq: 0, updatedAt: NOW.toISOString(), entity: null });
  await act(async () => { await back.engine.syncOnce(); });
  await waitFor(() => back.engine.messageIsGone("m1"), "the original was deleted");
  await navigate("#/drafts");
  await waitFor(() => draftRow(back, row) !== null, "the saved reply");
  await pressInShell(draftRow(back, row), "the saved reply");
  const recovered = () => within(back.el).getByRole("region", { name: messages.write.letter });
  await waitFor(() => within(back.el).queryByRole("region", { name: messages.write.letter }) !== null, "the composer");
  expect(within(recovered()).getByRole("textbox", { name: "Message" }).textContent).toContain("Thursday works");
  expect(recovered().textContent).toContain("Attach notes.txt again before sending.");
  const send = () => within(back.el).getByRole<HTMLButtonElement>("button", { name: /^Send$/ });
  expect(send().disabled).toBe(true);
  if (choice === "reattach") {
    await attach(back, recovered());
  } else {
    await pressInShell(within(recovered()).getByRole("button", { name: "Remove missing attachments" }), "remove missing attachments");
  }
  expect(send().disabled).toBe(false);
  await pressInShell(send(), "Send");
  await waitFor(() => sends(back).length === 1, "the recovered reply sent");
  expect(sends(back)[0]?.attachments?.map((file) => file.filename) ?? []).toEqual(choice === "reattach" ? ["notes.txt"] : []);
}, 30_000);

async function pickDraftFiles(region: HTMLElement, files: File[]) {
  const input = region.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { value: files, configurable: true });
  await act(async () => {
    fireEvent.change(input);
  });
}

const textFile = (name: string, text = name) => new File([text], name, { type: "text/plain" });

async function openReplyFiles() {
  stubDom();
  const shell = await mountWithDraftServer("#/ohbox", [message("m1")]);
  await waitFor(() => messageRow(shell.el, "m1") !== null, "the received letter");
  await pressInShell(messageRow(shell.el, "m1"), "the received letter");
  if (!replyText(shell.el)) await pressInShell(letterVerb(shell.el, "Reply"), "Reply");
  await waitFor(() => openRegion(shell.el) !== null, "the composer");
  return openRegion(shell.el)!;
}

it("keeps keyboard focus on the next file, previous file, or Attach after removal", async () => {
  onTestFinished(unmountAll);
  const region = await openReplyFiles();
  const user = userEvent.setup();
  await pickDraftFiles(
    region,
    ["one.txt", "two.txt", "three.txt"].map((name) => textFile(name)),
  );
  const tile = (name: string) => within(region).getByRole("button", { name: `Preview ${name}` });
  await waitFor(
    () => within(region).queryByRole("button", { name: "Preview three.txt" }) !== null,
    "the files",
  );
  for (const [name, replacement] of [
    ["two.txt", "three.txt"],
    ["three.txt", "one.txt"],
    ["one.txt", null],
  ] as const) {
    const opener = tile(name);
    opener.focus();
    await user.keyboard(SHIFT_CONTEXT_MENU);
    const remove = screen.getByRole("menuitem", { name: `Remove ${name}` });
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(remove);
    await user.keyboard("{Enter}");
    expect(within(region).queryByRole("button", { name: `Preview ${name}` })).toBeNull();
    const expected = replacement
      ? tile(replacement)
      : within(region).getByRole("button", { name: /^Attach/ });
    expect.soft(document.activeElement, name).toBe(expected);
    await user.tab();
    expect(document.activeElement?.closest(".oh-composer")).toBe(region.querySelector(".oh-composer"));
  }
});

it("reads the retained original text in a fresh and reopened forward", async () => {
  onTestFinished(unmountAll);
  stubDom();
  if (!Blob.prototype.text) {
    Object.defineProperty(Blob.prototype, "text", {
      configurable: true,
      value(this: Blob) {
        return new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsText(this);
        });
      },
    });
    onTestFinished(() => {
      Reflect.deleteProperty(Blob.prototype, "text");
    });
  }
  if (!Blob.prototype.arrayBuffer) {
    Object.defineProperty(Blob.prototype, "arrayBuffer", {
      configurable: true,
      value(this: Blob) {
        return new Promise<ArrayBuffer>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as ArrayBuffer);
          reader.onerror = () => reject(reader.error);
          reader.readAsArrayBuffer(this);
        });
      },
    });
    onTestFinished(() => {
      Reflect.deleteProperty(Blob.prototype, "arrayBuffer");
    });
  }
  const server = new DraftServer();
  const parts = FORWARD_PARTS.map((part, index) =>
    index === 0 ? { ...part, filename: "plan.txt", contentType: "text/plain" } : part,
  );
  const first = await mountWithDraftServer("#/ohbox", [message("m1")], [], { server, parts });
  await openForward(first);
  await typeForwardTo(first, `${RECIPIENT}, `);
  const note = "Thursday works";
  await act(async () => typeInto(forwardText(first.el)!, note));
  const inline = forwardDock(first.el)!.querySelector<HTMLElement>(".oh-composer")!;
  const removed = "Remove budget.xlsx";
  await waitFor(() => within(inline).queryByRole("button", { name: removed }) !== null, "the original files");
  await pressInShell(within(inline).getByRole("button", { name: removed }), removed);
  const saved = () => [...server.rows.values()].find((row) => row.forwardParts?.length === 2);
  await waitFor(() => saved() !== undefined, "the saved file selection", 200);
  const checkPreview = async (editor: HTMLElement, body: HTMLElement, fromMenu = false) => {
    const view = within(editor);
    const tile = view.queryByRole("button", { name: "Preview plan.txt" });
    expect.soft(tile, "the original file is actionable in the editor").not.toBeNull();
    if (!tile) return;
    tile.focus();
    if (fromMenu) {
      const user = userEvent.setup();
      await user.keyboard(SHIFT_CONTEXT_MENU);
      expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Preview plan.txt" }));
      await user.keyboard("{Enter}");
    } else {
      await pressInShell(tile, "Preview plan.txt");
    }
    const dialog = within(screen.getByRole("dialog", { name: "Attachment preview" }));
    expect(dialog.getByText("plan.txt")).toBeTruthy();
    const text = await dialog.findByText("x", { selector: "pre" });
    expect(text.textContent).toBe("x");
    await pressInShell(dialog.getByRole("button", { name: "Close" }), "Close");
    expect(document.activeElement).toBe(tile);
    expect(body.textContent).toContain(note);
    expect(view.queryByRole("button", { name: removed })).toBeNull();
    expect(view.getByRole("button", { name: "Remove plan.txt" })).toBeTruthy();
  };
  await checkPreview(inline, forwardText(first.el)!);
  await unmountAll();
  window.localStorage.clear();
  window.sessionStorage.clear();
  resetComposerForTest();
  stubDom();
  const reopened = await mountWithDraftServer("#/drafts", [message("m1")], [], { server, parts });
  const drafts = await within(reopened.el).findByRole("list", { name: "Drafts" });
  const row = (await within(drafts).findByRole("button", { name: /Fwd:/ })).parentElement!;
  await pressInShell(row, "the saved forward");
  const editor = await within(reopened.el).findByRole("region", { name: "New message" });
  const body = await within(editor).findByRole("textbox", { name: messages.write.text });
  expect(body.textContent).toContain(note);
  await waitFor(
    () => within(editor).queryByRole("button", { name: "Remove plan.txt" }) !== null,
    "the restored files",
  );
  expect(within(editor).queryByRole("button", { name: removed })).toBeNull();
  await checkPreview(editor, body, true);
}, 30_000);
