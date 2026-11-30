/** @vitest-environment jsdom */
/**
 * UNDO PUTS A DISCARDED FORWARD BACK AS IT STOOD. A forward with a recipient, a note and one of the
 * original's files removed was discarded; Undo brought the note back, but the reopened forward
 * started from its defaults: an empty To line and every file of the original, the removed one
 * included. Undo now reopens it with the same recipient and the same files.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import type { EngineDraft } from "@ohmail/wire";
import { resetComposerForTest } from "@ohmail/app-logic/writing/compose";
import { resetStorageOwnerForTest, setStorageOwner } from "@ohmail/app-logic/storage/storage-owner";
import {
  act, FORWARD_PARTS, fillForward, forwardDock, forwardFiles, forwardText, message, mountShell, press, stubDom,
  unmountAll, waitFor,
} from "./_draft-shell.js";

const OWNER = "account-forward-undo";
const TO = "lena@example.invalid";
const NOTE = "See the plan.";

/** A button of the open forward by what it says (a key hint is drawn for the eye and not spoken). */
const dockButton = (name: string): HTMLButtonElement | null =>
  [...(forwardDock(document)?.querySelectorAll<HTMLButtonElement>("button") ?? [])]
    .find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name) ?? null;
const reportUndo = (): HTMLButtonElement | null =>
  [...document.querySelectorAll<HTMLButtonElement>(".fr-report button")].find((b) => {
    const said = b.cloneNode(true) as HTMLElement;
    said.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
    return said.textContent?.trim() === "Undo";
  }) ?? null;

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

it("Undo after discarding a forward brings back its recipient, its note and only the files it kept", async () => {
  const shell = await mountShell("#/ohbox", [message("m1")], [], { parts: true });
  await fillForward(shell, TO, NOTE);
  const kept = [FORWARD_PARTS[0]!.id, FORWARD_PARTS[1]!.id];
  await waitFor(() => JSON.stringify(forwardFiles(shell.el)) === JSON.stringify(kept), "the third file removed");
  expect(dockButton(`Remove ${TO}`), "the recipient before the discard").not.toBeNull();

  await press(dockButton("Discard"), "Discard");
  await waitFor(() => forwardDock(shell.el) === null, "the forward closed");
  await waitFor(() => reportUndo() !== null, "Undo offered");
  await press(reportUndo(), "Undo");

  await waitFor(() => forwardDock(shell.el) !== null, "the forward open again");
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  expect(forwardText(shell.el)?.textContent).toContain(NOTE);
  expect(dockButton(`Remove ${TO}`), "the recipient after Undo").not.toBeNull();
  expect(forwardFiles(shell.el), "the files after Undo").toEqual(kept);
}, 60_000);

it.each(["button", "shortcut"])("Undo by %s preserves the words of a second open forward", async (undoBy) => {
  const { readReplyDraft } = await import("@ohmail/app-logic/writing/mail-send");
  const { messageRow } = await import("./_draft-shell.js");
  const second = "These words belong to the second letter.";
  const shell = await mountShell("#/ohbox", [message("m1"), message("m2", { threadId: "thread-two", subject: "Second letter" })], [], { parts: true });
  await fillForward(shell, TO, NOTE);
  await press(dockButton("Discard"), "Discard the first forward");
  await waitFor(() => forwardDock(shell.el) === null && reportUndo() !== null, "the undone first forward");
  await press(messageRow(shell.el, "m2"), "open the second letter");
  await fillForward(shell, TO, second);
  expect(readReplyDraft("fwd:m2", OWNER).text).toBe(second);
  if (undoBy === "button") await press(reportUndo(), "Undo the first forward");
  else await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", bubbles: true, cancelable: true }));
  });
  expect(readReplyDraft("fwd:m2", OWNER).text, "the second forward's stored words after Undo").toBe(second);
  expect(readReplyDraft("fwd:m1", OWNER).text, "the restored first forward").toBe(NOTE);
}, 60_000);

it.each(["button", "shortcut"])("Undo via %s preserves fresh words for the same forward", async (undoBy) => {
  const { readReplyDraft } = await import("@ohmail/app-logic/writing/mail-send");
  const fresh = "A fresh note written after the first discard.";
  const shell = await mountShell("#/ohbox", [message("m1")], [], { parts: true });
  await fillForward(shell, TO, NOTE);
  await press(dockButton("Discard"), "Discard the first forward");
  await waitFor(() => forwardDock(shell.el) === null && reportUndo() !== null, "Undo offered");
  await fillForward(shell, TO, fresh);
  expect(readReplyDraft("fwd:m1", OWNER).text).toBe(fresh);
  if (undoBy === "button") await press(reportUndo(), "Undo the first forward");
  else await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", bubbles: true, cancelable: true }));
  });
  expect(readReplyDraft("fwd:m1", OWNER).text, "the newer stored words").toBe(fresh);
  expect(forwardText(shell.el)?.textContent).toContain(fresh);
  const notes = () => shell.store.list<EngineDraft>("draft")
    .filter((row) => row.forwardOfMessageId === "m1").map((row) => row.body).sort();
  await waitFor(() => notes().length === 2, "both forward drafts saved", 220);
  expect(notes()).toEqual([fresh, NOTE].sort());
}, 60_000);

it("Undo is offered for a forward with a recipient and kept-file changes but no note", async () => {
  const { openForward, typeForwardTo } = await import("./_draft-shell.js");
  const shell = await mountShell("#/ohbox", [message("m1")], [], { parts: true });
  await openForward(shell);
  await waitFor(() => forwardFiles(shell.el).length === 3, "the original files");
  await typeForwardTo(shell, TO + ", ");
  expect(dockButton("Remove " + TO)).not.toBeNull();
  await press(dockButton("Remove " + FORWARD_PARTS[2]!.filename), "Remove the third file");
  await press(dockButton("Discard"), "Discard the forward");
  await waitFor(() => forwardDock(shell.el) === null, "forward closed");
  expect(reportUndo(), "Undo offered for the discarded draft").not.toBeNull();
  await press(reportUndo(), "Undo");
  await waitFor(() => dockButton("Remove " + TO) !== null, "the restored recipient");
  expect(forwardFiles(shell.el)).toEqual([FORWARD_PARTS[0]!.id, FORWARD_PARTS[1]!.id]);
}, 60_000);

it.each(["button", "shortcut"])("Undo via %s restores a half-typed recipient after reopening the same forward", async (undoBy) => {
  const { typeForwardTo, openForward } = await import("./_draft-shell.js");
  const { attach, navigate } = await import("./_handoff-steps.js");
  const { screen, within } = await import("@testing-library/react");
  const shell = await mountShell("#/ohbox", [message("m1")], [], { parts: true });
  await fillForward(shell, TO, NOTE);
  const partial = "half-typed-recipient";
  await typeForwardTo(shell, partial);
  await attach(forwardDock(shell.el)!, "picked-plan.txt");
  await press(dockButton("Discard"), "Discard the first forward");
  await waitFor(() => forwardDock(shell.el) === null && reportUndo() !== null, "Undo available");
  await openForward(shell);
  if (undoBy === "button") await press(reportUndo(), "Undo");
  else await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", bubbles: true, cancelable: true }));
  });
  await waitFor(() => shell.store.list<EngineDraft>("draft").some((d) => d.body === NOTE), "the restored first forward saved");
  await navigate("#/drafts");
  const list = await screen.findByRole("listbox", { name: "Drafts" });
  await press(within(list).getByRole("option", { name: /Fwd:/ }), "open the restored first forward");
  const composer = within(await screen.findByRole("region", { name: "New message" }));
  expect(composer.getByRole("button", { name: "Remove picked-plan.txt" }), "the picked file is still attached").toBeTruthy();
  expect((composer.getByRole("combobox", { name: "To" }) as HTMLInputElement).value).toBe(partial);
}, 30_000);
