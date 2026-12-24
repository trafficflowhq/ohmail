/** @vitest-environment jsdom */
import "../../../test/support/skipped-waits.js";
import "./_mail-shell.js"; // loaded before the first case, so no case's limit pays for a cold load
/**
 * A DRAFT SENT FROM ANOTHER DEVICE WHILE IT IS OPEN HERE SAYS SO. The shipped shell over
 * an engine whose next `/sync` carries the server's own delta for that send: the row comes back
 * `status: "sent"` with its text withheld (`draftRowToSnapshotDTO`). The editor then said nothing, kept
 * "Saved to your drafts after a moment" while saving nothing, Send did nothing in silence, and Cancel
 * said the letter stays in Drafts. Every word typed after the send was lost on reload.
 */
import { setSendsInThreadForTest } from "@ohmail/app-logic/writing/mail-send";
import { fireEvent, within } from "@testing-library/react";
import type { EngineDraft, EngineMutation } from "@ohmail/wire";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { SyncChange } from "@ohmail/client-engine";
import messages from "../messages/en.json";
import { AUTOSAVE_DELAY_MS } from "@ohmail/app-logic/writing/compose-autosave";
import { draftsList, IndexedDbMirrorStore, INLINE_DRAFT_WRITE_TYPE, OUTBOX_TYPE } from "@ohmail/client-engine";
import { editorOf, typeInto } from "./fixtures/rich-editor-driver";
import { settleEditor } from "./_first-paint.js";
import {
  act, DraftServer, fillForward, FORWARD_PARTS, letterVerb, message, mountShell, NOW, press, replyDraft, replySurface, replyText, storeWith, stubDom, unmountAll, waitFor, type DraftShell,
} from "./_draft-shell.js";
import { resetStorageOwnerForTest, setStorageOwner, storageOwner } from "@ohmail/app-logic/storage/storage-owner";
import { replyDraftKey, replyMetaKey } from "@ohmail/app-logic/writing/mail-send";

/** Whose keys the shell keeps and this file reads: one account, named before the shell mounts. */
const OWNER = "acc-sent-elsewhere";
const compose = messages.compose as unknown as Record<string, string>;
const D = "d-elsewhere";

const letter = (over: Partial<EngineDraft> = {}): EngineDraft => ({
  id: D, mailboxId: "mb1", threadId: null, inReplyToMessageId: null,
  subject: "Plans for Friday", body: "Written in this tab.",
  to: [{ name: null, address: "lena@example.invalid" }], cc: [], bcc: [],
  rationale: null, status: "draft",
  createdAt: "2026-09-27T08:40:00.000Z", updatedAt: "2026-09-27T08:40:00.000Z",
  ...over,
} as unknown as EngineDraft);

/** The server's delta for a send another device made of this row — the row, not a delete. */
const sentElsewhere = (): SyncChange => ({
  type: "draft", op: "update", id: D, seq: 0, updatedAt: NOW.toISOString(),
  entity: { ...letter(), status: "sent", body: null, html: null, bodyOmitted: "sent" },
} as unknown as SyncChange);

let shell: DraftShell;
const composer = () => within(shell.el).queryByRole("region", { name: messages.write.letter });
const composeField = (name: "To" | "Subject") => {
  const sheet = composer();
  return sheet === null ? null : within(sheet).queryByRole<HTMLInputElement | HTMLTextAreaElement>(
    name === "To" ? "combobox" : "textbox", { name },
  );
};
const text = (): string => shell.el.textContent ?? "";
const button = (name: string): HTMLButtonElement | null => {
  const sheet = composer();
  return sheet === null ? null : within(sheet).queryByRole("button", { name });
};
const saves = (): EngineMutation[] => shell.sent.filter((m) => m.kind === "draft_save");
const sends = (): EngineMutation[] => shell.sent.filter((m) => m.kind === "mail_send");

async function setField(name: "To" | "Subject", value: string): Promise<void> {
  const input = composeField(name);
  expect(input, `the ${name} field`).not.toBeNull();
  await act(async () => { fireEvent.change(input!, { target: { value } }); });
}
const typeSubject = (value: string) => setField("Subject", value);
const pause = async (ms: number): Promise<void> => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };

async function openFridayDraft(): Promise<void> {
  const draftRow = () => within(shell.el).queryAllByRole("button", { name: /Plans for Friday/ }).filter((button) => button.matches(".oh-row-open")).map((button) => button.parentElement!)
    .find((row) => row.dataset.id === D) ?? null;
  await waitFor(() => draftRow() !== null, "the letter in Drafts");
  await press(draftRow(), "open the letter");
  await waitFor(() => composeField("Subject")?.value === "Plans for Friday", "the editor on the letter");
}

/** Open the letter from Drafts, as the tester did, and let the other device's send arrive. */
async function openThenSentElsewhere(): Promise<void> {
  shell = await mountShell("#/drafts", [], [letter()]);
  await openFridayDraft();
  shell.remote.push(sentElsewhere());
  await act(async () => { await shell.engine.syncOnce().catch(() => undefined); });
  await waitFor(() => (shell.engine.read().get<{ status?: string }>("draft", D)?.status) === "sent", "the delta applied");
}

beforeEach(() => { window.localStorage.clear(); window.sessionStorage.clear(); setStorageOwner(OWNER); stubDom(); });
afterEach(async () => { await unmountAll(); resetStorageOwnerForTest(); });

it("keeps the typing position when the draft is deleted just as a new line starts", async () => {
  const { readComposeDraft } = await import("@ohmail/app-logic/writing/compose");
  const opening = "First line.\nSecond line.";
  shell = await mountShell("#/drafts", [], [letter({ body: `${opening}\nClosing line.` })]);
  await openFridayDraft();
  const surface = () => within(composer()!).getByRole("textbox", { name: messages.write.text });
  await waitFor(() => surface().textContent?.includes("Closing line.") === true, "the saved lines");
  await act(async () => {
    const editor = editorOf(surface());
    editor.commands.setTextSelection(opening.length + 1);
    editor.commands.keyboardShortcut("Enter");
  });
  expect(readComposeDraft(OWNER).body).toBe(`${opening}\n\nClosing line.`);
  shell.remote.push({ type: "draft", op: "delete", id: D, seq: 0, updatedAt: NOW.toISOString(), entity: null });
  await act(async () => { await shell.engine.syncOnce(); });
  await waitFor(() => text().includes(compose.deletedElsewhere!), "the deletion notice");
  await act(async () => {
    editorOf(surface()).commands.insertContent("Third line.");
  });
  const continued = `${opening}\nThird line.\nClosing line.`;
  expect(readComposeDraft(OWNER).body).toBe(continued);
  await waitFor(() => saves().length > 0, "the replacement saved");
  expect(saves()[0]).toMatchObject({ draftId: null, body: continued });
}, 30_000);

it("does not adopt a local invitation answer as an editable reply during sync", async () => {
  const original = message("invitation");
  shell = await mountShell("#/ohbox/m/invitation", [original]);
  const answer = { ...letter({ inReplyToMessageId: original.id }), invitationReply: true };
  for (const status of ["draft", "sent"] as const) {
    shell.remote.push({
      type: "draft", op: status === "draft" ? "create" : "update", id: D, seq: 0, updatedAt: NOW.toISOString(),
      entity: { ...answer, status },
    } as SyncChange);
    await act(async () => { await shell.engine.syncOnce(); });
    await waitFor(() => shell.engine.read().get<EngineDraft>("draft", D)?.status === status, "answer synced");
    await pause(300);
    expect(replyText(shell.el)).toBeNull();
    expect(text().includes(messages.reply.sentElsewhere)).toBe(false);
  }
}, 30000);

describe("a reopened draft discarded on another device", () => {
  async function discardElsewhere() {
    shell.remote.push({
      type: "draft", op: "delete", id: D, seq: 0, updatedAt: NOW.toISOString(), entity: null,
    } as unknown as SyncChange);
    await act(async () => { await shell.engine.syncOnce(); });
    await waitFor(() => shell.store.isTombstoned("draft", D), "the delete applied");
    await pause(AUTOSAVE_DELAY_MS + 400);
  }

  it("closes a reopened reply without recreating it", async () => {
    const reply = replyDraft(D, "original", "Written on the web");
    shell = await mountShell("#/drafts", [message("original")], [{ ...reply, attachmentNames: ["apples.txt"] }]);
    const row = () => shell.el.querySelector<HTMLElement>(`.oh-row[data-id="${D}"]`);
    await waitFor(() => row() !== null, "the saved reply");
    await press(row(), "open the reply");
    await waitFor(() => replySurface(shell.el)?.textContent?.includes("Written on the web") === true, "the saved words");
    await discardElsewhere();
    expect(replySurface(shell.el)).toBeNull();
    expect(saves()).toEqual([]);
  }, 30_000);

  it("keeps a file picked here before the discard", async () => {
    shell = await mountShell("#/drafts", [], [letter({ attachmentNames: ["apples.txt"] })]);
    await openFridayDraft();
    await waitFor(() => text().includes("apples.txt"), "the saved reminder");
    const file = new File(["fruit"], "apples.txt", { type: "text/plain" });
    await act(async () => { fireEvent.change(composer()!.querySelector('input[type="file"]')!, { target: { files: [file] } }); });
    await waitFor(() => button("Remove apples.txt") !== null, "the file picked here");
    await discardElsewhere();
    expect(button("Remove apples.txt")).not.toBeNull();
    expect(saves()).toMatchObject([{ attachmentNames: ["apples.txt"] }]);
    const saved = shell.sent.find((mutation) => mutation.kind === "draft_save");
    expect(saved?.draftId ?? null).toBeNull();
  }, 30_000);
});

describe("a draft sent from another device while it is open here", () => {
  it("says so at once, and stops promising to save", async () => {
    await openThenSentElsewhere();
    await waitFor(() => text().includes(compose.sentElsewhere ?? "\u0000"), "the sentence", 20).catch(() => undefined);
    expect({ says: text().includes(compose.sentElsewhere ?? "\u0000"), promises: text().includes(compose.draftNote!) },
      "the editor stayed silent over a sent letter, or still promised a save").toEqual({ says: true, promises: false });
  }, 30_000);

  it("keeps what is typed afterwards as a NEW draft, and never writes to the sent row", async () => {
    await openThenSentElsewhere();
    const before = saves().length;
    await typeSubject("Plans for Friday, and Saturday");
    await pause(AUTOSAVE_DELAY_MS + 400);
    await waitFor(() => saves().length > before, "a save of the new text", 40).catch(() => undefined);
    const after = saves().slice(before) as Array<{ draftId?: string | null; subject?: string }>;
    expect(after.map((m) => ({ row: m.draftId ?? null, subject: m.subject })),
      "the words typed after the send were not kept, or were written to the sent row")
      .toEqual([{ row: null, subject: "Plans for Friday, and Saturday" }]);
  }, 30_000);

  it("Send says why, never sends the sent row again, and offers the new text as a new letter", async () => {
    await openThenSentElsewhere();
    await typeSubject("Plans for Friday, and Saturday");
    await press(button("Send"), "Send");
    await pause(200);
    expect({ sentRowAgain: sends().filter((m) => (m as { draftId?: string }).draftId === D).length, why: text().includes(compose.sentElsewhereSend ?? "\u0000") },
      "Send did nothing in silence, or sent the sent row again").toEqual({ sentRowAgain: 0, why: true });
    const offer = button(compose.sendAsNew ?? "\u0000");
    expect(offer, "no offer to send the new text as a new letter").not.toBeNull();
    await press(offer, "send as a new letter");
    await waitFor(() => sends().length > 0, "the new letter on the wire");
    const m = sends()[0] as { draftId?: string | null; subject?: string };
    expect({ row: m.draftId === D ? "the sent row" : "a new row", subject: m.subject })
      .toEqual({ row: "a new row", subject: "Plans for Friday, and Saturday" });
  }, 30_000);

  it("an unchanged sent letter is not offered again: Send says it already went", async () => {
    await openThenSentElsewhere();
    await press(button("Send"), "Send");
    await pause(200);
    expect({ sends: sends().length, why: text().includes(compose.sentElsewhereSend ?? "\u0000"), offer: button(compose.sendAsNew ?? "\u0000") !== null })
      .toEqual({ sends: 0, why: true, offer: false });
  }, 30_000);

  it("Cancel states the true state: the letter was sent, nothing stays in Drafts", async () => {
    await openThenSentElsewhere();
    const discard = button(`Discard. ${compose.cancelWhatSentElsewhere}`);
    expect(discard, "Discard did not say the letter was already sent").not.toBeNull();
    await press(discard, "Discard");
    expect(shell.sent.filter((m) => m.kind === "draft_discard")).toEqual([]);
  }, 30_000);

  it("closing an unchanged sent letter offers no Undo that could recover it as a draft", async () => {
    await openThenSentElsewhere();
    const before = saves().length;
    await press(button(`Discard. ${compose.cancelWhatSentElsewhere}`), "close the sent letter");
    expect(composer()).toBeNull();
    const undo = within(shell.el).queryByRole("button", { name: "Undo" });
    if (undo) await press(undo, "Undo closing the letter");
    expect(composer()).toBeNull();
    expect(undo).toBeNull();
    expect(saves()).toHaveLength(before);
  }, 30_000);

  it("a reload brings nothing back as a draft: the unchanged sent letter leaves this browser's buffer", async () => {
    await openThenSentElsewhere();
    const { readComposeDraft, readComposeRow } = await import("@ohmail/app-logic/writing/compose");
    await waitFor(() => text().includes(compose.sentElsewhere!), "the sentence");
    expect({ subject: readComposeDraft(storageOwner()).subject, row: readComposeRow(storageOwner()) }, "a reload would restore the sent letter and save it as a draft")
      .toEqual({ subject: "", row: null });
  }, 30_000);

  it("words typed before the send's word arrived, and never saved, are kept as the new draft", async () => {
    shell = await mountShell("#/drafts", [], [letter()]);
    await openFridayDraft();
    await typeSubject("Plans for Friday, typed in the pause");
    shell.remote.push(sentElsewhere());
    await act(async () => { await shell.engine.syncOnce().catch(() => undefined); });
    await pause(AUTOSAVE_DELAY_MS + 400);
    await waitFor(() => saves().length > 0, "a save of the typed words", 40).catch(() => undefined);
    expect((saves() as Array<{ draftId?: string | null; subject?: string }>).map((m) => ({ row: m.draftId ?? null, subject: m.subject })),
      "the words typed in the pause were counted as the sent letter and dropped")
      .toEqual([{ row: null, subject: "Plans for Friday, typed in the pause" }]);
    expect(text().includes(compose.sentElsewhere!)).toBe(true);
  }, 30_000);

  it("Discard after typing deletes only the new draft, and says what it deletes", async () => {
    await openThenSentElsewhere();
    await typeSubject("Plans for Friday, and Saturday");
    await pause(AUTOSAVE_DELAY_MS + 400);
    await waitFor(() => saves().length > 0, "the new draft");
    const fresh = (shell.sent.find((m) => m.kind === "draft_save") as { draftId?: string | null }).draftId ?? null;
    expect(fresh, "premise: the new draft is a create").toBeNull();
    await press(button(`Discard. ${compose.cancelWhatSentElsewhereTyped}`), "Discard the new draft");
    await waitFor(() => shell.sent.some((m) => m.kind === "draft_discard"), "the delete");
    const gone = shell.sent.filter((m) => m.kind === "draft_discard").map((m) => (m as { draftId?: string }).draftId);
    expect(gone.length === 1 && gone[0] !== D, `the delete named ${String(gone)}`).toBe(true);
  }, 30_000);
});

describe("CONTROLS — nothing here is called sent elsewhere", () => {
  it("editing offline: the save waits on the outbox, the ordinary sentence stands, nothing is called sent", async () => {
    shell = await mountShell("#/drafts", [], [letter()]);
    await openFridayDraft();
    shell.offline.on = true;
    await typeSubject("Plans for Friday, written offline");
    await pause(AUTOSAVE_DELAY_MS + 400);
    await act(async () => { await shell.engine.syncOnce().catch(() => undefined); });
    await waitFor(() => shell.engine.pendingMutations().length > 0, "the save on the outbox");
    expect({ note: text().includes(compose.draftNote!), elsewhere: text().includes(compose.sentElsewhere!) })
      .toEqual({ note: true, elsewhere: false });
  }, 30_000);

  it("an ordinary open letter autosaves to its own row and says the ordinary sentence", async () => {
    shell = await mountShell("#/drafts", [], [letter()]);
    await openFridayDraft();
    await act(async () => { await shell.engine.syncOnce().catch(() => undefined); });
    await typeSubject("Plans for Friday, edited");
    await pause(AUTOSAVE_DELAY_MS + 400);
    await waitFor(() => saves().length > 0, "the save");
    expect((saves() as Array<{ draftId?: string }>).map((m) => m.draftId)).toEqual([D]);
    expect({ note: text().includes(compose.draftNote!), elsewhere: text().includes(compose.sentElsewhere ?? "\u0000") })
      .toEqual({ note: true, elsewhere: false });
  }, 30_000);

  it("this tab's own send is not 'sent from another device'", async () => {
    shell = await mountShell("#/drafts", [], [letter()]);
    await openFridayDraft();
    await press(button("Send"), "Send");
    await waitFor(() => sends().length === 1, "the send");
    await pause(300);
    expect((sends()[0] as { draftId?: string }).draftId).toBe(D);
    expect(text().includes(compose.sentElsewhere ?? "\u0000"), "our own send was called another device's").toBe(false);
  }, 30_000);

  it("this tab's own send, the server's sent row arriving on /sync before the send's answer", async () => {
    shell = await mountShell("#/drafts", [], [letter()]);
    await openFridayDraft();
    let answer: () => void = () => {};
    shell.sendGate.wait = new Promise<void>((r) => { answer = r; });
    await press(button("Send"), "Send");
    await waitFor(() => sends().length === 1, "the send on the wire");
    shell.remote.push(sentElsewhere());
    await act(async () => { await shell.engine.syncOnce().catch(() => undefined); });
    await pause(300);
    expect(text().includes(compose.sentElsewhere!), "this tab's own send, still on the wire, was called another device's").toBe(false);
    shell.sendGate.wait = null;
    await act(async () => { answer(); });
    await pause(300);
    expect(text().includes(compose.sentElsewhere!)).toBe(false);
  }, 30_000);

  it("Discard of a live draft still deletes it, and says so", async () => {
    shell = await mountShell("#/drafts", [], [letter()]);
    await openFridayDraft();
    await press(button("Discard"), "Discard");
    expect(within(shell.el).queryByRole("button", { name: "Undo" })).not.toBeNull();
    await waitFor(() => shell.sent.some((m) => m.kind === "draft_discard"), "the delete");
    expect(shell.sent.filter((m) => m.kind === "draft_discard").map((m) => (m as { draftId?: string }).draftId)).toEqual([D]);
  }, 30_000);
});

/**
 * COMPOSE NEVER OPENS A LETTER ANOTHER DEVICE SENT. Two devices over one server: A is this shell, B a
 * headless engine. The tester's report: A started a letter, B sent it, Compose on A reopened it with
 * its words and recipients, and a new letter typed into it went to both audiences with the old words.
 */
describe("Compose after the letter went from another device", () => {
  type Send = { draftId?: string | null; to?: Array<{ address: string }>; subject?: string; body?: string };
  let server: DraftServer;
  const reply = (): string => replyText(shell.el)?.textContent ?? "";
  const listed = (): string[] => draftsList(shell.engine.read(), NOW).map((d) => d.subject);
  const toasts = (): string => within(shell.el).queryAllByRole("status").map((n) => n.textContent ?? "").join(" | ");
  const go = async (hash: string): Promise<void> => { await act(async () => { window.location.hash = hash; window.dispatchEvent(new HashChangeEvent("hashchange")); }); await pause(200); };
  const drain = async (): Promise<void> => { await act(async () => { await shell.engine.syncOnce().catch(() => undefined); }); await pause(300); };
  const field = (name: "To" | "Subject"): string => composeField(name)?.value ?? "";
  const surface = (): HTMLElement | null => {
    const sheet = composer();
    return sheet === null ? null : within(sheet).queryByRole("textbox", { name: messages.write.text });
  };
  async function write(to: string, subject: string, body: string): Promise<void> {
    await go("#/compose");
    await waitFor(() => surface() !== null, "the composer");
    await setField("To", `${to}, `);
    await setField("Subject", subject);
    await act(async () => { typeInto(surface()! as never, body); });
    await settleEditor();
  }
  /** A writes a letter and its pause saves it to the server; the row is returned. */
  async function started(): Promise<EngineDraft> {
    server = new DraftServer();
    shell = await mountShell("#/history", [message("m1")], [], { server });
    await write("lena@example.invalid", "Plans for Friday", "Shall we meet at noon?");
    await pause(AUTOSAVE_DELAY_MS + 400);
    await waitFor(() => server.rows.size === 1, "the letter saved to the server");
    return [...server.rows.values()][0]!;
  }
  /** B, another device, sends the row with what it holds. */
  async function sentOnB(row: EngineDraft): Promise<void> {
    const b = await server.device();
    const held = server.rows.get(row.id)!;
    const r = await b.mutate({
      kind: "mail_send", inReplyTo: null, draftId: row.id, mailboxId: "mb1", subject: held.subject, body: held.body ?? "",
      to: held.to, cc: [], bcc: [],
    } as EngineMutation);
    expect(r.status, "premise: B's send went").toBe("confirmed");
  }

  it("closed on A, sent on B: Compose on A is blank, and a new letter carries only its own audience and words", async () => {
    const row = await started();
    await go("#/history");
    await sentOnB(row);
    await drain();
    await go("#/compose");
    await waitFor(() => surface() !== null, "the composer");
    expect({ to: field("To"), subject: field("Subject"), body: surface()?.textContent ?? "", note: text().includes(compose.sentElsewhere!) },
      "Compose reopened the letter B sent").toEqual({ to: "", subject: "", body: "", note: false });
    await write("bo@example.invalid", "Lunch", "Lunch on Monday?");
    await press(button("Send"), "Send");
    await waitFor(() => sends().length === 1, "A's send");
    const m = sends()[0] as Send;
    expect({ row: m.draftId === row.id, to: m.to?.map((a) => a.address), subject: m.subject, body: m.body })
      .toEqual({ row: false, to: ["bo@example.invalid"], subject: "Lunch", body: "Lunch on Monday?" });
  }, 60_000);

  it("open on A when B sends: the note shows; closed, Compose is blank and nothing is kept", async () => {
    const row = await started();
    await sentOnB(row);
    await drain();
    await waitFor(() => text().includes(compose.sentElsewhere!), "the note");
    await go("#/history");
    await go("#/compose");
    await waitFor(() => surface() !== null, "the composer");
    expect({ subject: field("Subject"), note: text().includes(compose.sentElsewhere!), drafts: listed() })
      .toEqual({ subject: "", note: false, drafts: [] });
  }, 60_000);

  function watchRecoveryNotice() {
    let recoveredNotice = false;
    const observeRecovery = () => {
      recoveredNotice ||= toasts().includes(compose.sentElsewhereMovedToDrafts.replace(/\.$/u, ""));
    };
    const statusObserver = new MutationObserver(observeRecovery);
    statusObserver.observe(shell.el, { subtree: true, childList: true, characterData: true });
    onTestFinished(() => statusObserver.disconnect());
    return () => recoveredNotice;
  }
  /** After closing, the words live in Drafts once and Compose is blank, without a second notice. */
  async function composeAfterClose(noticed: () => boolean): Promise<unknown> {
    await waitFor(() => listed().length === 1, "the separate draft");
    await drain();
    await go("#/compose");
    await waitFor(() => surface() !== null, "the composer");
    return { subject: field("Subject"), note: text().includes(compose.sentElsewhere!), drafts: listed(), toast: noticed() };
  }

  it("open on A when B sends, words typed after the note and closed inside the pause: Compose is blank, Drafts holds them", async () => {
    const row = await started();
    await sentOnB(row);
    await drain();
    await waitFor(() => text().includes(compose.sentElsewhere!), "the note");
    await setField("Subject", "A new plan for Monday");
    const noticed = watchRecoveryNotice();
    await go("#/history");
    await pause(AUTOSAVE_DELAY_MS);
    expect(await composeAfterClose(noticed)).toEqual({ subject: "", note: false, drafts: ["A new plan for Monday"], toast: false });
  }, 60_000);

  it("the close's save held on the wire while the drain bringing B's send lands: Compose is blank, Drafts holds the words", async () => {
    const row = await started();
    await sentOnB(row);
    await setField("Subject", "Plans for Friday and Saturday");
    let release: () => void = () => {};
    shell.saveGate.wait = new Promise<void>((r) => { release = r; });
    const before = saves().length;
    const noticed = watchRecoveryNotice();
    await go("#/history");
    await waitFor(() => saves().length > before, "the close's save on the wire");
    await drain();
    shell.saveGate.wait = null;
    await act(async () => { release(); });
    expect(await composeAfterClose(noticed)).toEqual({ subject: "", note: false, drafts: ["Plans for Friday and Saturday"], toast: false });
  }, 60_000);

  it("Send as a new letter, handed off: no toast says the words are in Drafts, and the composer stays bound until it settles", async () => {
    // The hand-off is the flow sends had before they were drawn in their thread: it stays behind one switch, off here.
    setSendsInThreadForTest(false);
    server = new DraftServer([letter()]);
    shell = await mountShell("#/drafts", [message("m1")], [], { server, handOff: true });
    await openFridayDraft();
    await sentOnB(letter());
    await drain();
    await waitFor(() => text().includes(compose.sentElsewhere!), "the note");
    await setField("Subject", "Plans for Friday, and Saturday");
    await pause(AUTOSAVE_DELAY_MS + 500);
    await waitFor(() => [...server.rows.values()].some((d) => d.status === "draft"), "the words kept as a new draft");
    const kept = [...server.rows.values()].find((d) => d.status === "draft")!.id;
    await press(button("Send"), "Send");
    await pause(200);
    let release: () => void = () => {};
    shell.sendGate.wait = new Promise<void>((r) => { release = r; });
    await press(button(compose.sendAsNew!), "Send as a new letter");
    await waitFor(() => composer() === null, "handed off");
    await pause(400);
    const { readComposeRow } = await import("@ohmail/app-logic/writing/compose");
    const whileSending = { toast: toasts().includes(compose.sentElsewhereMovedToDrafts.replace(/\.$/u, "")), bound: readComposeRow(storageOwner()) === kept };
    shell.sendGate.wait = null;
    await act(async () => { release(); });
    await pause(1500);
    expect({ whileSending, toast: toasts().includes(compose.sentElsewhereMovedToDrafts.replace(/\.$/u, "")), rows: [...server.rows.values()].map((d) => d.status) })
      .toEqual({ whileSending: { toast: false, bound: true }, toast: false, rows: ["sent", "sent"] });
  }, 60_000);

  it("A's words saved offline are refused on reconnect: Compose is blank, Drafts holds them once, the sent row never", async () => {
    const row = await started();
    shell.offline.on = true;
    await setField("Subject", "Plans for Friday and Saturday");
    await pause(AUTOSAVE_DELAY_MS + 400);
    await waitFor(() => shell.engine.pendingMutations().some((p) => p.mutation.kind === "draft_save"), "A's save waiting");
    await go("#/history");
    await sentOnB(row);
    shell.offline.on = false;
    const seen: string[][] = [];
    const recoveredNotice = watchRecoveryNotice();
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await act(async () => { await shell.engine.flushPending(); });
    seen.push(listed());
    await drain();
    seen.push(listed());
    await pause(AUTOSAVE_DELAY_MS);
    await act(async () => { await shell.engine.flushPending(); });
    await drain();
    seen.push(listed());
    await go("#/compose");
    await waitFor(() => surface() !== null, "the composer");
    const sentRow = [...server.rows.values()].filter((d) => d.status === "sent").map((d) => d.id);
    expect({
      subject: field("Subject"), drafts: listed(), sentRow, sentListed: seen.some((l) => l.includes("Plans for Friday")),
      toast: recoveredNotice(),
    }).toEqual({ subject: "", drafts: ["Plans for Friday and Saturday"], sentRow: [row.id], sentListed: false, toast: false });
  }, 60_000);

  it("control: an ordinary unfinished letter is still resumed by Compose", async () => {
    await started();
    await go("#/history");
    await drain();
    await go("#/compose");
    await waitFor(() => surface() !== null, "the composer");
    expect({ subject: field("Subject"), body: surface()?.textContent ?? "" })
      .toEqual({ subject: "Plans for Friday", body: "Shall we meet at noon?" });
  }, 60_000);

  /** A reply written on A and closed; its row saved to the server. */
  async function replied(words: string): Promise<EngineDraft> {
    server = new DraftServer();
    shell = await mountShell("#/history", [message("m1")], [], { server });
    const historyRow = () => within(shell.el).queryAllByRole("button").filter((button) => button.matches(".oh-row-open")).map((button) => button.parentElement!)
      .find((row) => row.dataset.id === "m1") ?? null;
    await waitFor(() => historyRow() !== null, "the row");
    await press(historyRow(), "the row");
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "r", bubbles: true, cancelable: true })); });
    await settleEditor();
    await waitFor(() => replyText(shell.el) != null, "the reply editor");
    await act(async () => { typeInto(replyText(shell.el)!, words); });
    await pause(AUTOSAVE_DELAY_MS + 400);
    await waitFor(() => server.rows.size === 1, "the reply saved to the server");
    return [...server.rows.values()][0]!;
  }
  const replyAgain = async (): Promise<void> => {
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "r", bubbles: true, cancelable: true })); });
    await settleEditor();
    await waitFor(() => replyText(shell.el) != null, "the reply editor again");
    await pause(300);
  };
  const closeReply = async (): Promise<void> => {
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    await settleEditor();
    await waitFor(() => replyText(shell.el) == null, "the reply closed");
  };

  it("the reply door — written on A, closed, sent on B: Reply on A opens an empty reply", async () => {
    const row = await replied("Thursday works for me");
    await closeReply();
    await sentOnB(row);
    await drain();
    await replyAgain();
    expect(reply(), "Reply reopened the words B sent").toBe("");
  }, 60_000);

  it("the reply door — words typed on A that its row never held are kept as a new draft, and said", async () => {
    const row = await replied("Thursday works for me");
    await closeReply();
    // A tab that died inside the pause leaves its words in the scratch only.
    window.localStorage.setItem(replyDraftKey("m1", OWNER), "Thursday works for me, at ten");
    await sentOnB(row);
    await drain();
    await replyAgain();
    expect({ reply: reply(), said: toasts().includes(messages.reply.sentElsewhereKept.replace(/\.$/u, "")) })
      .toEqual({ reply: "Thursday works for me, at ten", said: true });
  }, 60_000);
});

const reopenedBody = (tab: DraftShell) => within(tab.el).queryByRole("textbox", { name: "Message" });

describe("the original moves while a draft is open in another tab", () => {
  const original = message("m1", { hasAttachments: true, attachmentCount: 3 } as never);
  const note = "I still need these words";
  const removeOriginal = async (tab: DraftShell): Promise<void> => {
    tab.remote.push({ type: "message", op: "delete", id: original.id, seq: 0, updatedAt: NOW.toISOString(), entity: null });
    await act(async () => { await tab.engine.syncOnce(); });
  };
  const notice = (tab: DraftShell) => within(tab.el).queryByRole("button", { name: "Open draft" });

  it("offers to reopen the saved reply in the tab where it was written", async () => {
    const server = new DraftServer();
    const writing = await mountShell("#/ohbox", [original], [], { server });
    const moving = await mountShell("#/ohbox", [original], [], { server });
    const letter = () => (within(writing.el).queryByRole("button", { name: /Subject m1/ })?.parentElement ?? null);
    await waitFor(() => letter() !== null, "the original letter");
    await press(letter(), "the original letter");
    await press(letterVerb(writing.el, "Reply"), "Reply");
    await waitFor(() => replyText(writing.el) !== null, "the reply editor");
    await act(async () => { typeInto(replyText(writing.el)!, note); });
    await waitFor(() => server.rows.size === 1, "the saved reply", 200);
    await act(async () => { await moving.engine.syncOnce(); });
    await removeOriginal(moving);
    await removeOriginal(writing);
    await waitFor(() => notice(writing) !== null, "Open draft in the writing tab");
    await press(notice(writing), "Open draft");
    await waitFor(() => reopenedBody(writing)?.textContent?.includes(note) === true, "the reopened reply");
  }, 20_000);

  function sharedDraftDisk(): IDBFactory {
    const fake = createRequire(resolve("packages/client-engine/package.json"))("fake-indexeddb") as {
      IDBFactory: new () => IDBFactory;
      IDBKeyRange: typeof IDBKeyRange;
    };
    const beforeKeyRange = globalThis.IDBKeyRange;
    globalThis.IDBKeyRange = fake.IDBKeyRange;
    onTestFinished(() => { globalThis.IDBKeyRange = beforeKeyRange; });
    return new fake.IDBFactory();
  }

  it("recovers a forward when its tab closed before queuing the first save", async () => {
    const disk = sharedDraftDisk();
    const mirror = new IndexedDbMirrorStore({ owner: "interrupted-forward", factory: disk });
    onTestFinished(() => mirror.close());
    const store = await storeWith([original], [], mirror);
    const server = new DraftServer();
    const tab = await mountShell("#/ohbox", [original], [], { server, store, parts: true });
    const key = crypto.randomUUID();
    server.draftCreateAnswers.set(key, null);
    await fillForward(tab, "friend@example.invalid", note);
    await store.commitLocal([{
      type: INLINE_DRAFT_WRITE_TYPE, id: replyDraftKey("fwd:m1", storageOwner()),
      entity: { kind: "creating", key, holds: "the earlier scratch" },
    }], []);

    await removeOriginal(tab);
    await waitFor(() => notice(tab) !== null, "Open draft after the interrupted save");
    await press(notice(tab), "Open draft");
    await waitFor(() => reopenedBody(tab)?.textContent?.includes(note) === true, "the recovered note");
    expect([...server.rows.values()].map((row) => [row.body, row.forwardParts])).toEqual([
      [note, FORWARD_PARTS.slice(0, 2).map((part) => part.id)],
    ]);
  }, 20_000);

  it("waits for an existing forward save on disk when the server has not received it yet", async () => {
    const disk = sharedDraftDisk();
    const mirror = () => new IndexedDbMirrorStore({ owner: "queued-forward", factory: disk, notices: () => null });
    const writer = mirror();
    const moving = mirror();
    onTestFinished(() => { writer.close(); moving.close(); });
    const store = await storeWith([original], [], moving);
    const server = new DraftServer();
    const tab = await mountShell("#/ohbox", [original], [], { server, store, parts: true });
    const key = crypto.randomUUID();
    server.draftCreateAnswers.set(key, null);
    const lookup = vi.spyOn(server.draftCreateAnswers, "get");
    await fillForward(tab, "friend@example.invalid", note);
    const queued: EngineMutation = {
      kind: "draft_save", draftId: null, mailboxId: "mb1", forwardOfMessageId: original.id,
      subject: "Fwd: Subject m1", body: note, to: [], cc: [], bcc: [],
    };
    await writer.load();
    await writer.commitLocal([
      {
        type: INLINE_DRAFT_WRITE_TYPE, id: replyDraftKey("fwd:m1", storageOwner()),
        entity: { kind: "creating", key, holds: "the earlier scratch" },
      },
      {
        type: OUTBOX_TYPE, id: "queued-forward",
        entity: { v: 3, id: "queued-forward", key, at: NOW.getTime(), n: 1, mutation: queued },
      },
    ], []);
    expect(store.get(OUTBOX_TYPE, "queued-forward")).toBeUndefined();
    await removeOriginal(tab);
    await waitFor(() => lookup.mock.calls.some(([seen]) => seen === key), "the server to answer for the queued save");
    await pause(100);
    expect(notice(tab)).toBeNull();
    expect(tab.sent.filter((mutation) => mutation.kind === "draft_save")).toEqual([]);
    expect(server.rows.size).toBe(0);
  }, 20_000);

  it("keeps one recovered forward through a stale save and explains why it cannot be scheduled", async () => {
    const disk = sharedDraftDisk();
    const queues = new Map<string, Promise<unknown>>();
    const locks = {
      request(name: string, options: { ifAvailable?: boolean }, callback: (lock: { name: string } | null) => unknown) {
        const ahead = queues.get(name);
        if (ahead !== undefined && options.ifAvailable) return Promise.resolve(callback(null));
        const run = (ahead ?? Promise.resolve()).catch(() => undefined).then(() => callback({ name }));
        queues.set(name, run);
        const release = () => { if (queues.get(name) === run) queues.delete(name); };
        void run.then(release, release);
        return run;
      },
      async query() { return { held: [...queues.keys()].map((name) => ({ name })) }; },
    };
    const priorLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
    Object.defineProperty(navigator, "locks", { configurable: true, value: locks });
    onTestFinished(() => {
      if (priorLocks) Object.defineProperty(navigator, "locks", priorLocks);
      else Reflect.deleteProperty(navigator, "locks");
    });
    const server = new DraftServer();
    const tab = async () => {
      const mirror = new IndexedDbMirrorStore({ owner: "forward-windows", factory: disk });
      onTestFinished(() => mirror.close());
      const store = await storeWith([original], [], mirror);
      return mountShell("#/ohbox", [original], [], { server, store, parts: true });
    };
    const writing = await tab();
    const moving = await tab();
    let release!: () => void;
    writing.saveGate.wait = new Promise<void>((done) => { release = done; });
    onTestFinished(() => release());
    await fillForward(writing, "friend@example.invalid", note);
    await waitFor(() => writing.sent.filter((mutation) => mutation.kind === "draft_save").length === 1, "the first forward save on the wire", 200);

    // This tab receives the original's removal before it receives the row or the browser's new metadata.
    const scope = storageOwner();
    const key = replyMetaKey("fwd:m1", scope);
    const oldMeta = window.localStorage.getItem(key);
    expect(JSON.parse(oldMeta ?? "{}").row).toBeUndefined();
    const read = Storage.prototype.getItem;
    let stale = false;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, item) {
      return stale && item === key ? oldMeta : read.call(this, item);
    });
    await removeOriginal(moving);
    stale = true;
    await act(async () => {
      release();
      await queues.get(replyDraftKey("fwd:m1", scope));
    });
    await waitFor(() => server.rows.size > 0, "the forward saved");
    stale = false;
    expect([...server.rows.values()].filter((draft) => draft.status === "draft").map((draft) => draft.body))
      .toEqual([note]);

    await removeOriginal(writing);
    await waitFor(() => notice(writing) !== null, "Open draft in the writing tab");
    await press(notice(writing), "Open draft");
    await waitFor(() => reopenedBody(writing)?.textContent?.includes(note) === true, "the reopened forward");
    const forward = within(writing.el);
    const send = forward.getByRole<HTMLButtonElement>("button", { name: messages.write.send });
    expect(send.disabled).toBe(false);
    expect(send.getAttribute("aria-disabled")).not.toBe("true");
    expect(forward.getByRole("button", { name: messages.write.later.verb })).toHaveProperty("disabled", true);
    expect(writing.el.textContent).toContain(messages.compose.sendLaterNoForwards.replace(/\.$/, ""));
    await press(send, "Send");
    await waitFor(() => [...server.rows.values()].some((draft) => draft.status === "sent"), "the forward sent");
    expect(writing.sent.filter((mutation) => mutation.kind === "mail_send").map((send) => send.forwardParts)).toEqual([FORWARD_PARTS.slice(0, 2).map((p) => p.id)]);
    expect([...server.rows.values()].filter((draft) => draft.status === "draft")).toEqual([]);
  }, 30_000);
});
