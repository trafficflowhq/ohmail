/** @vitest-environment jsdom */
/**
 * AN OPEN SECOND WINDOW HEARS THAT A LETTER WAS NOT SENT. The kept refusals stand in the storage every
 * window of the account shares, and a write there is the browser's `storage` event in the other windows
 * (jsdom raises none for a write, so each case writes as the other window's writer does, then dispatches
 * the event the browser would raise there). What the second window says is the kept note, as after a
 * reload: whom it was for, "Not sent", and Open — and no report, for the person did not press here.
 * Red before the repair: the hook reads the stored notes once (`refusals.current ??= readRefusedNotes(…)`),
 * so a note another window wrote stays unread until the window is loaded again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineDraft } from "@ohmail/wire";
import { resetStorageOwnerForTest, setStorageOwner } from "@ohmail/app-logic/storage/storage-owner";
import {
  COMPOSE_SEND_KEY,
  readReplyMeta,
  replyMetaKey,
  writeReplyMeta,
} from "@ohmail/app-logic/writing/mail-send";
import en from "../messages/en.json";
import { act, mountShell, stubDom, unmountAll, waitFor, type DraftShell } from "./_draft-shell.js";

/** Whose keys the shell keeps and this file reads: one account, named before the shell mounts. */
const OWNER = "acc-second-window";
/** Another account on the same device: its keys are nothing to this shell. */
const OTHER = "acc-another-account";

const draftLane = (rowId: string): string => `draft:${rowId}`;

const letter: EngineDraft = {
  id: "d-letter", mailboxId: "mb1", threadId: null, inReplyToMessageId: null,
  subject: "Plans for Friday", body: "Shall we meet at noon?",
  to: [{ name: "Lena", address: "lena@example.invalid" }], cc: [], bcc: [],
  rationale: null, status: "draft",
  createdAt: "2026-09-27T08:40:00.000Z", updatedAt: "2026-09-27T08:40:00.000Z",
} as unknown as EngineDraft;

/** The note a press in the other window leaves with the row, in the shape its writer keeps it. */
const refusal = (): { lane: string; at: string; code: string } => ({
  lane: COMPOSE_SEND_KEY,
  at: "2026-09-27T09:00:00.000Z",
  code: "send_unreachable",
});

/* The parts, as `send-line-stack.test.tsx` reads them: the sidebar's foot line is the frame's notice
 * slot, each line of a send one notice there; a toast is the frame's report. */
const slotNotices = (): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>('.fr-railnotice [role="status"], .fr-noticebar [role="status"]')];
const footLine = (): string => slotNotices().map((n) => n.textContent ?? "").join(" | ");
const footButton = (label: string): HTMLButtonElement | null =>
  slotNotices()
    .flatMap((n) => [...n.querySelectorAll<HTMLButtonElement>("button")])
    .find((b) => (b.textContent ?? "").trim() === label) ?? null;
const toasts = (): string =>
  [...document.querySelectorAll('.fr-report [role="status"]')].map((n) => n.textContent ?? "").join(" | ");
const draftRow = (s: DraftShell, id: string): HTMLElement | null =>
  s.el.querySelector<HTMLElement>(`.oh-row[data-id="${id}"]`);
/** What the row in Drafts says of the letter, as a person reads it. */
const rowMark = (s: DraftShell, id: string): string =>
  draftRow(s, id)?.querySelector(".oh-row-open")?.getAttribute("aria-description") ?? "";

/** The other window's writer: the row's notes written under `owner`, then the event the browser raises in the others. */
function otherWindowWrites(owner: string, meta: { notSent: ReturnType<typeof refusal> }): void {
  writeReplyMeta(draftLane(letter.id), meta, owner);
  window.dispatchEvent(new StorageEvent("storage", { key: replyMetaKey(draftLane(letter.id), owner) }));
}

const about = en.sendingLine.aboutBoth
  .replace("{name}", "Lena")
  .replace("{subject}", "Plans for Friday");

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  setStorageOwner(OWNER);
  stubDom();
});
afterEach(async () => {
  await unmountAll();
  resetStorageOwnerForTest();
});

describe("the notes another window writes reach the open ones", () => {
  it("My other window says that the letter was not sent", async () => {
    const s = await mountShell("#/drafts", [], [letter]);
    await waitFor(() => draftRow(s, letter.id) !== null, "the letter in Drafts");
    expect(footLine(), "nothing is said before the other window writes").not.toContain("Not sent");
    await act(async () => {
      otherWindowWrites(OWNER, { notSent: refusal() });
    });
    await waitFor(() => footLine().includes(about), "the letter named on the foot line");
    expect(footLine()).toContain(en.compose.statusUnreachable);
    expect(footButton(en.sendingLine.open), "the way back to the letter").toBeTruthy();
    expect(rowMark(s, letter.id)).toContain(en.compose.statusUnreachable);
    expect(toasts(), "a report for a press made in this window").not.toContain("Not sent");
  }, 30_000);

  it("I sent it again there: the note here goes", async () => {
    const s = await mountShell("#/drafts", [], [letter]);
    await waitFor(() => draftRow(s, letter.id) !== null, "the letter in Drafts");
    await act(async () => {
      otherWindowWrites(OWNER, { notSent: refusal() });
    });
    await waitFor(() => footLine().includes(about), "the note standing here");
    // The other window sends the letter: its writer takes the note off the row, and the browser raises it here.
    await act(async () => {
      const { notSent: _was, ...rest } = readReplyMeta(draftLane(letter.id), OWNER);
      writeReplyMeta(draftLane(letter.id), rest, OWNER);
      window.dispatchEvent(new StorageEvent("storage", { key: replyMetaKey(draftLane(letter.id), OWNER) }));
    });
    await waitFor(() => !footLine().includes("Not sent"), "the note ended here");
    expect(rowMark(s, letter.id), "the row stopped saying it was not sent").not.toContain("Not sent");
  }, 30_000);

  it("it is said once here, not twice", async () => {
    const s = await mountShell("#/drafts", [], [letter]);
    await waitFor(() => draftRow(s, letter.id) !== null, "the letter in Drafts");
    await act(async () => {
      otherWindowWrites(OWNER, { notSent: refusal() });
    });
    await waitFor(() => footLine().includes(about), "the note standing");
    // The same writing heard twice — the event again, as a second window's write would raise it.
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: replyMetaKey(draftLane(letter.id), OWNER) }));
    });
    for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
    const said = slotNotices().filter((n) => (n.textContent ?? "").includes("Not sent"));
    expect(said, "the note said twice on the foot line").toHaveLength(1);
    expect(rowMark(s, letter.id).match(/Not sent/g) ?? [], "the row said it twice").toHaveLength(1);
    expect(toasts(), "a report for a press made in this window").not.toContain("Not sent");
  }, 30_000);

  it("I opened it here while this window cannot store, and sent it there: nothing here says it was not sent", async () => {
    const s = await mountShell("#/drafts", [], [letter]);
    await waitFor(() => draftRow(s, letter.id) !== null, "the letter in Drafts");
    await act(async () => {
      otherWindowWrites(OWNER, { notSent: refusal() });
    });
    await waitFor(() => footButton(en.sendingLine.open) !== null, "the way back to the letter");
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await act(async () => void footButton(en.sendingLine.open)!.click());
    await act(async () => {
      window.location.hash = "#/drafts";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    full.mockRestore();
    await waitFor(() => draftRow(s, letter.id) !== null, "back in Drafts");
    await act(async () => {
      const { notSent: _was, ...rest } = readReplyMeta(draftLane(letter.id), OWNER);
      writeReplyMeta(draftLane(letter.id), rest, OWNER);
      window.dispatchEvent(new StorageEvent("storage", { key: replyMetaKey(draftLane(letter.id), OWNER) }));
    });
    await waitFor(() => !rowMark(s, letter.id).includes("Not sent"), "the row stopped saying it was not sent");
    expect(footLine()).not.toContain("Not sent");
  }, 30_000);

  it("what a reply keeps beside its words is no reason to read the drafts' notes", async () => {
    const s = await mountShell("#/drafts", [], [letter]);
    await waitFor(() => draftRow(s, letter.id) !== null, "the letter in Drafts");
    await act(async () => {
      otherWindowWrites(OWNER, { notSent: refusal() });
    });
    const own = replyMetaKey(draftLane(letter.id), OWNER);
    const reads = vi.spyOn(Storage.prototype, "getItem");
    const ofTheDraft = () => reads.mock.calls.filter(([key]) => key === own).length;
    window.dispatchEvent(new StorageEvent("storage", { key: replyMetaKey("m1", OWNER) }));
    expect(ofTheDraft(), "a reply's own keeping").toBe(0);
    window.dispatchEvent(new StorageEvent("storage", { key: own }));
    expect(ofTheDraft(), "the draft's own note").toBeGreaterThan(0);
    reads.mockRestore();
  }, 30_000);

  it("another account's letter is not said here", async () => {
    const s = await mountShell("#/drafts", [], [letter]);
    await waitFor(() => draftRow(s, letter.id) !== null, "the letter in Drafts");
    await act(async () => {
      otherWindowWrites(OTHER, { notSent: refusal() });
      // A key of neither account's notes: nothing here answers to it either.
      window.dispatchEvent(new StorageEvent("storage", { key: "ohmail.ui.theme" }));
    });
    for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
    expect(footLine(), "another account's note said here").not.toContain("Not sent");
    expect(rowMark(s, letter.id), "another account's note on this row").not.toContain("Not sent");
    expect(toasts()).not.toContain("Not sent");
  }, 30_000);
});