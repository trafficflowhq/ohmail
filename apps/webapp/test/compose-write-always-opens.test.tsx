/** @vitest-environment jsdom */
/**
 * ═══ WRITE ALWAYS OPENS A LETTER ════════════════════════════════════════════════════════════
 *
 * The composer keeps the letter being written in this browser, and Write refuses to replace words no
 * save holds. That refusal is only an answer while
 * the letter it protects is ON SCREEN: from Drafts, the Ohbox or after a reload the composer is not
 * shown, Drafts says "No drafts", and a refusal there names a letter nobody can see, finish or put
 * aside. Every Write was refused, for good, and nothing on screen led back to the letter.
 *
 * The rule these cases hold, for every way a letter can be left off screen:
 * - Write from anywhere opens a letter;
 * - words somebody wrote are never dropped: they are kept as a draft in Drafts, or, where no save can
 *   hold them, Write brings that letter on screen with the sentence, where it can be finished or put aside;
 * - a recipient a door put in (a contact's Write, a mail link) is not a letter, and gives way.
 */
import type { EngineDraft } from "@ohmail/wire";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as React from "react";
import en from "../messages/en.json";
import { COMPOSER_KEY, EMPTY_COMPOSE, handOffComposer, readComposeDraft, resetComposerForTest, writeComposeDraft, writeComposeRow } from "@ohmail/app-logic/writing/compose";
import { resetStorageOwnerForTest, setStorageOwner, storageOwner } from "@ohmail/app-logic/storage/storage-owner";
import { settleEditor } from "./_first-paint.js";
import { mountShell, press, stubDom, unmountAll, waitFor, type DraftShell } from "./_draft-shell.js";
import { composerOn, letter, navigate, openDraftRow, rounds, toasts } from "./_handoff-steps.js";
import { screen } from "@testing-library/react";

const OWNER = "acc-write-opens";
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LETTER = '[role="region"][aria-label="New message"]';
const subjectOf = (el: HTMLElement): HTMLInputElement | HTMLTextAreaElement | null =>
  el.querySelector<HTMLTextAreaElement>(`${LETTER} textarea[aria-label="Subject"], ${LETTER} input[aria-label="Subject"]`);
/** The rail's Write: the first control named Write (the empty Drafts panel offers a second). */
const railWrite = (): HTMLElement | null => screen.queryAllByRole("button", { name: /^Write$/ })[0] ?? null;
const blocked = en.drafts.reopenBlockedUnsaved.replace(/\.$/, "");
const rows = (s: DraftShell): string[] =>
  s.store.list<EngineDraft>("draft").filter((d) => d.status === "draft").map((d) => `${d.subject}|${(d.body ?? "").trim()}`);

async function setLine(field: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  const proto = field instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Write, pressed where no letter is on screen: a blank letter opens, and nothing is refused. */
async function writeOpensBlank(s: DraftShell): Promise<void> {
  expect(subjectOf(s.el), "a letter was on screen before Write").toBeNull();
  await waitFor(() => railWrite() !== null, "the rail's Write");
  await press(railWrite(), "Write");
  await rounds(20);
  await waitFor(() => subjectOf(s.el) !== null, "a letter after Write", 240);
  expect({ hash: window.location.hash, subject: subjectOf(s.el)?.value, refused: toasts().includes(blocked) })
    .toEqual({ hash: "#/compose", subject: "", refused: false });
}

beforeAll(async () => {
  await Promise.all([import("./_mail-shell.js"), import("@ohmail/ui")]);
});
beforeEach(() => {
  try { window.localStorage.clear(); window.sessionStorage.clear(); } catch { /* storage blocked */ }
  setStorageOwner(OWNER);
  stubDom();
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => true });
});
afterEach(async () => { await unmountAll(); resetComposerForTest(); resetStorageOwnerForTest(); });

describe("Write where no letter is on screen", () => {
  for (const field of ["to", "cc", "bcc"] as const) {
    for (const action of ["Write", "another draft"]) {
      it(`keeps unfinished ${field} on screen when opening ${action}`, async () => {
        const subject = "New workshop";
        const fragment = "unfinishedperson";
        writeComposeDraft({ ...EMPTY_COMPOSE, subject, [field]: fragment, recipientsTyped: true }, storageOwner());
        const s = await mountShell("#/drafts", [], [letter("other", "Garden delivery", "Some words")]);
        await rounds(25);
        if (action === "Write") await press(railWrite(), "Write");
        else await openDraftRow(s, "other");
        await waitFor(() => subjectOf(s.el) !== null, "the protected letter", 240);
        await rounds(25);
        expect({ subject: subjectOf(s.el)?.value, fragment: readComposeDraft(storageOwner())[field] })
          .toEqual({ subject, fragment });
        expect(s.el.querySelector(LETTER)!.textContent).not.toContain(en.compose.draftNote);
        expect(s.el.querySelector(LETTER)!.textContent).not.toContain(en.compose.resumedNote);
        expect(rows(s)).toContain("Garden delivery|Some words");
      }, 60_000);
    }
  }

  it("explains how to save the returned letter without a mailbox", async () => {
    const s = await mountShell("#/ohbox", [], [], { noMailbox: true });
    await navigate("#/compose");
    await waitFor(() => subjectOf(s.el) !== null, "the composer");
    await settleEditor();
    await setLine(subjectOf(s.el)!, "Workshop");
    await navigate("#/ohbox");
    await rounds(20);
    await press(railWrite(), "Write");
    await waitFor(() => subjectOf(s.el)?.value === "Workshop", "the returned letter", 240);
    const note = s.el.querySelector(LETTER)!.textContent;
    expect(note).toContain("Connect a mailbox to save this draft.");
    expect(note).not.toContain(en.compose.draftNote);
    expect(note).not.toContain(en.compose.resumedNote);
    expect(rows(s)).toEqual([]);
  }, 60_000);

  it("over a recipient a door put in and left: opens a blank letter and makes no draft", async () => {
    writeComposeDraft({ ...EMPTY_COMPOSE, to: "Mila <mila@example.invalid>" }, storageOwner());
    const s = await mountShell("#/drafts", [], []);
    await rounds(20);
    await writeOpensBlank(s);
    expect(rows(s)).toEqual([]);
  }, 60_000);

  it("over words the last session left and no row holds: opens a blank letter, the words kept in Drafts", async () => {
    writeComposeDraft({ ...EMPTY_COMPOSE, subject: "Left unsaved last time", body: "Words only this browser holds." }, storageOwner());
    const s = await mountShell("#/drafts", [], []);
    await rounds(20);
    await writeOpensBlank(s);
    await waitFor(() => rows(s).includes("Left unsaved last time|Words only this browser holds."), "the words kept as a draft", 240);
  }, 60_000);

  it("over words whose row was deleted on another device: opens a blank letter, the words kept in Drafts", async () => {
    writeComposeDraft({ ...EMPTY_COMPOSE, subject: "Plans for Friday, edited here", body: "Shall we meet at one?" }, storageOwner());
    writeComposeRow("d-gone", storageOwner());
    const s = await mountShell("#/drafts", [], [], { serverGone: ["d-gone"] });
    await rounds(20);
    await writeOpensBlank(s);
    await waitFor(() => rows(s).includes("Plans for Friday, edited here|Shall we meet at one?"), "the words kept as a draft", 240);
  }, 60_000);

  it("over a letter a closed tab of this browser left: opens a blank letter, the words kept in Drafts", async () => {
    resetComposerForTest();
    window.sessionStorage.setItem(COMPOSER_KEY, "tab-closed");
    writeComposeDraft({ ...EMPTY_COMPOSE, subject: "Written in the closed tab", body: "Its words outlive it." }, storageOwner());
    handOffComposer();
    resetComposerForTest();
    window.sessionStorage.setItem(COMPOSER_KEY, "tab-open");
    const s = await mountShell("#/drafts", [], []);
    await rounds(20);
    await writeOpensBlank(s);
    await waitFor(() => rows(s).includes("Written in the closed tab|Its words outlive it."), "the words kept as a draft", 240);
  }, 60_000);

  it("opening another draft over words whose save was refused: that draft opens, the words kept in Drafts", async () => {
    const s = await mountShell("#/drafts", [], [
      letter("d-x", "Plans for Friday", "Shall we meet at noon?"),
      letter("d-y", "Garden delivery", "The seedlings are ready."),
    ]);
    await composerOn(s, "d-x", "Plans for Friday");
    await settleEditor();
    s.refuseSave.add("d-x");
    await setLine(subjectOf(s.el)!, "Plans for Friday, changed");
    await rounds(20);
    await navigate("#/drafts");
    await rounds(20);
    expect(subjectOf(s.el)).toBeNull();
    await openDraftRow(s, "d-y");
    await waitFor(() => subjectOf(s.el)?.value === "Garden delivery", "the draft opened", 240);
    expect(toasts().includes(blocked)).toBe(false);
    await waitFor(() => rows(s).includes("Plans for Friday, changed|Shall we meet at noon?"), "the words kept as a draft", 240);
  }, 60_000);

  it("over words whose save the account refused, left for Drafts: opens a blank letter, the words kept in Drafts", async () => {
    const s = await mountShell("#/drafts", [], [letter("d-x", "Plans for Friday", "Shall we meet at noon?")]);
    await composerOn(s, "d-x", "Plans for Friday");
    await settleEditor();
    s.refuseSave.add("d-x");
    await setLine(subjectOf(s.el)!, "Plans for Friday, changed");
    await rounds(20);
    await navigate("#/drafts");
    await rounds(20);
    await writeOpensBlank(s);
    await waitFor(() => rows(s).includes("Plans for Friday, changed|Shall we meet at noon?"), "the words kept as a draft", 240);
  }, 60_000);

  it("over words no save can hold (no mailbox): brings that letter on screen and says why", async () => {
    const s = await mountShell("#/ohbox", [], [], { noMailbox: true });
    await navigate("#/compose");
    await waitFor(() => subjectOf(s.el) !== null, "the composer");
    await settleEditor();
    await setLine(subjectOf(s.el)!, "Notes from the meeting");
    await rounds(20);
    await navigate("#/ohbox");
    await rounds(20);
    expect(subjectOf(s.el)).toBeNull();
    await press(railWrite(), "Write");
    await waitFor(() => subjectOf(s.el)?.value === "Notes from the meeting", "the letter Write protects, on screen", 240);
    expect({ hash: window.location.hash, said: toasts().includes(blocked) }).toEqual({ hash: "#/compose", said: true });
  }, 60_000);
});

describe("Write where the letter is on screen", () => {
  it("still refuses to replace words no save holds, and the letter stays", async () => {
    const s = await mountShell("#/ohbox", [], [], { noMailbox: true });
    await navigate("#/compose");
    await waitFor(() => subjectOf(s.el) !== null, "the composer");
    await settleEditor();
    await setLine(subjectOf(s.el)!, "Notes from the meeting");
    await rounds(20);
    await press(railWrite(), "Write");
    await waitFor(() => toasts().includes(blocked), "the refusal said", 240);
    expect(subjectOf(s.el)?.value).toBe("Notes from the meeting");
  }, 60_000);
});

it("keeps the files picked before typing when returning to Drafts", async () => {
  writeComposeDraft({
    ...EMPTY_COMPOSE,
    attachments: [{ filename: "notes.csv", contentType: "text/csv", contentBase64: "YWJj" }],
  }, storageOwner());
  const s = await mountShell("#/drafts", [], []);
  await rounds(25);
  expect(s.store.list<EngineDraft>("draft").map(row => row.attachmentNames)).toEqual([["notes.csv"]]);
  await writeOpensBlank(s);
});
