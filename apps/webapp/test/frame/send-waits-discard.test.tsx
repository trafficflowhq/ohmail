/** @vitest-environment jsdom */
/**
 * A LETTER OR A REPLY WHOSE SEND WAITS CAN BE TAKEN BACK. A send pressed while the letter's first save hangs waits
 * ("Not sent yet."): it is queued, not on the wire. From the press on the letter or the reply is a message of its
 * thread, which says that it waits; its Edit withdraws the queued send before anything else and puts the words back
 * in their editor (the same withdrawal Cancel and then Discard made while a waiting send kept its editor). From
 * there the letter's Discard throws it away, and the reply's leave key keeps its words as one draft. Nothing of the
 * machine is under test here: what it answers is what the person is told. While the send is on the wire, no way
 * back is offered, as before.
 */
import type { EngineDraft, EngineMutation } from "@ohmail/wire";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetStorageOwnerForTest, setStorageOwner } from "@ohmail/app-logic/storage/storage-owner";
import en from "../../messages/en.json";
import { typeInto } from "../fixtures/rich-editor-driver";
import { settleEditor } from "../_first-paint.js";
import { act, message, mountShell, press, stubDom, unmountAll, waitFor, type DraftShell } from "../_draft-shell.js";

const OWNER = "acc-send-waits-discard";

beforeEach(() => {
  try {
    window.localStorage.clear();
    window.sessionStorage.clear();
  } catch {
    /* storage blocked */
  }
  setStorageOwner(OWNER);
  stubDom();
  Element.prototype.animate ??= (() => ({ cancel() {}, finished: Promise.resolve() })) as unknown as Element["animate"];
});
afterEach(async () => {
  await unmountAll();
  resetStorageOwnerForTest();
});

const sends = (s: DraftShell): EngineMutation[] => s.sent.filter((m) => m.kind === "mail_send");
const saves = (s: DraftShell): EngineMutation[] => s.sent.filter((m) => m.kind === "draft_save");
const unsent = (s: DraftShell): EngineDraft[] =>
  s.store.list<EngineDraft>("draft").filter((d) => d.status === "draft");
const rounds = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
};
/** A verb of a bar, by the bar's name and the verb's. */
const verb = (bar: string, name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLElement>(`[role="toolbar"][aria-label="${bar}"]`)]
    .flatMap((t) => [...t.querySelectorAll<HTMLButtonElement>("button")])
    .find((b) => b.getAttribute("aria-label") === name);
const replyText = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[role="region"][aria-label="Open message"] [role="textbox"][aria-label="Reply body"]');
const letterText = (): HTMLElement | null => document.querySelector<HTMLElement>('[role="textbox"][aria-label="Message"]');
async function key(k: string): Promise<void> {
  await act(async () => {
    (document.activeElement ?? document).dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  });
  await settleEditor();
}
async function setInput(input: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  const proto = input instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  await act(async () => { setter.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
}

/**
 * The first save hung at the gate, Send pressed: the send waits behind it ("Not sent yet."), queued and not on the
 * wire. The withdraw will be answered `withdrawn`. Returns the release of the hung save.
 */
async function sendWaits(s: DraftShell, open: () => Promise<void>, send: () => HTMLButtonElement | undefined, queued: string): Promise<() => Promise<void>> {
  let release: () => void = () => {};
  s.saveGate.wait = new Promise<void>((r) => { release = r; });
  await open();
  await waitFor(() => saves(s).length > 0, "the first save on the wire", 200);
  await rounds(8);
  await act(async () => { send()!.click(); });
  await waitFor(() => (document.body.textContent ?? "").includes(queued), "Not sent yet");
  s.withdrawAnswer.outcome = "withdrawn";
  return async () => {
    s.saveGate.wait = null;
    await act(async () => { release(); });
    await rounds(80);
    await act(async () => { await s.engine.flushPending(); });
    await rounds(60);
  };
}

/** Edit, on the line of the message that has not gone. */
const editOnMessage = (): HTMLButtonElement | null =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="status"] button')]
    .find((b) => (b.textContent ?? "").trim() === en.write.status.edit) ?? null;

// The describe and its cases keep the titles their rows in tools/old-tests.tsv name them by. The press that takes a
// waiting send back is Edit on the message it became (this file's head says how); Discard follows for a letter.
describe("a send that waits can be taken back by Discard", () => {
  it("a letter: Discard is pressable while its send waits, and its press withdraws the send first: nothing goes, nothing is left", async () => {
    const s = await mountShell("#/ohbox", [message("m1")], [], { outboxReplayDeadlineMs: 50 });
    const landed = await sendWaits(s, async () => {
      await key("c");
      await waitFor(() => letterText() != null, "the letter");
      await setInput(document.querySelector<HTMLInputElement>('[role="combobox"][aria-label="To"]')!, "lena@example.invalid, ");
      await setInput(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Subject"]')!, "Waiting letter");
      await act(async () => { typeInto(letterText()! as never, "A letter that waits"); });
      await settleEditor();
    }, () => verb("Send or discard", "Send"), en.compose.statusQueued);
    // The waiting letter is the message of its column: its bar is gone with its editor, and Edit is the way back.
    expect(verb("Send or discard", "Send"), "Send stood beside the message that waits").toBeUndefined();
    await press(editOnMessage(), "Edit on the letter that waits");
    await waitFor(() => letterText() != null, "the letter again, its send withdrawn");
    const discard = verb("Send or discard", "Discard")!;
    expect(discard.disabled, "Discard is held on a letter whose send was taken back").toBe(false);
    await press(discard, "Discard");
    await rounds(20);
    await landed();
    expect({
      sends: sends(s).length,
      letters: unsent(s).filter((d) => d.subject === "Waiting letter").map((d) => d.body ?? ""),
    }).toEqual({ sends: 0, letters: [] });
  }, 120_000);

  it("a reply, by pointer: Discard is pressable while its send waits, and its press withdraws the send: nothing goes, the words are one draft", async () => {
    const s = await mountShell("#/ohbox", [message("m1"), message("m2")], [], { outboxReplayDeadlineMs: 50 });
    const row = (): HTMLElement | null => s.el.querySelector<HTMLElement>(`section[aria-label="Messages"] [role=option][data-id='m1']`);
    const landed = await sendWaits(s, async () => {
      await waitFor(() => row() != null, "the row");
      await press(row(), "the row");
      await key("r");
      await waitFor(() => replyText() != null, "the reply editor");
      await act(async () => { typeInto(replyText()!, "Words that wait"); });
    }, () => verb("Actions", "Send"), en.reply.statusQueued);
    // The waiting reply is a message of the thread: Edit withdraws its send and the editor stands again with the
    // words, which its leave key keeps as the draft.
    expect(replyText(), "the editor stood beside the message that waits").toBeNull();
    await press(editOnMessage(), "Edit on the reply that waits");
    await waitFor(() => replyText() != null, "the reply editor again, its send withdrawn");
    expect(replyText()!.textContent).toBe("Words that wait");
    await act(async () => {
      replyText()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await waitFor(() => replyText() == null, "the reply closed");
    await landed();
    expect({
      sends: sends(s).length,
      rows: unsent(s).filter((d) => d.inReplyToMessageId === "m1").map((d) => d.body ?? ""),
    }).toEqual({ sends: 0, rows: ["Words that wait"] });
  }, 120_000);

  it("CONTROL: while a send is on the wire, Discard stays held", async () => {
    let release: () => void = () => {};
    const sendGate = { wait: new Promise<void>((r) => { release = r; }) as Promise<void> | null };
    const s = await mountShell("#/ohbox", [message("m1")], [], { sendGate });
    await key("c");
    await waitFor(() => letterText() != null, "the letter");
    await setInput(document.querySelector<HTMLInputElement>('[role="combobox"][aria-label="To"]')!, "lena@example.invalid, ");
    await setInput(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Subject"]')!, "On the wire");
    await act(async () => { typeInto(letterText()! as never, "Going now"); });
    await settleEditor();
    await rounds(8);
    await act(async () => { verb("Send or discard", "Send")!.click(); });
    await waitFor(() => sends(s).length === 1, "the send on the wire");
    expect(verb("Send or discard", "Discard")?.disabled ?? true, "Discard pressable while the letter is on the wire").toBe(true);
    expect(editOnMessage(), "Edit offered on a message that is on the wire").toBeNull();
    sendGate.wait = null;
    await act(async () => { release(); });
    await rounds(20);
  }, 60_000);
});
