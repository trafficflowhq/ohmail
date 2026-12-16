/** @vitest-environment jsdom */
import { within } from "@testing-library/react";
import { NONE } from "@ohmail/app/host";
import { formatFileSize } from "@ohmail/ui/file-size";
import type { EngineDraft, EngineMutation } from "@ohmail/wire";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SyncChange } from "@ohmail/client-engine";
import { DRAFT_BODY_MAX_BYTES } from "@trafficflow/core/outbound-text";
import en from "../messages/en.json";
import { typeInto } from "./fixtures/rich-editor-driver";
import { settleEditor } from "./_first-paint.js";
import { readComposeDraft } from "@ohmail/app-logic/writing/compose";
import { resetStorageOwnerForTest, setStorageOwner, storageOwner } from "@ohmail/app-logic/storage/storage-owner";
import {
  act, message, mountShell, NOW, press, replyDraft, stubDom, unmountAll, waitFor, type DraftShell,
} from "./_draft-shell.js";

/** Whose keys the shell keeps and this file reads: one account, named before the shell mounts. */
const OWNER = "acc-send-outcomes";

/**
 * EVERY ENDING OF A SEND IS SAID, TRUTHFULLY, through the whole shell.
 * A send that ends Not sent while no editor shows its lane is a toast with Open; one on screen is
 * the line under its editor, and only that. A body past the draft limit is refused before the wire,
 * and a 413 names the limit instead of claiming a kept draft and a retry.
 * Mutations: the unshown arm in `onSendOutcome` removed → case 1 red; `sendRefusal`'s `too_long`
 * arm removed → case 4 red on the wire; the 413 arms in `sendLine` removed → case 3 red.
 * Review round 1: `lineSeen` always true → case 5 red; the Ohbox arm's direct `setReaderFor`
 * removed → case 6 red; `openNotSent` back to `openDraft(row)` → cases 7 and 8 red; its
 * composer guard removed → case 9 red; one held slot and no Drafts mark → cases 10–12 red;
 * the notice span kept past an Open → case 13 red; the mark erased by an Open → case 1 red (PR #198).
 * Review round 2: every unshown ending counted (`keptNotSent` dropped) → cases 14–17 red; the
 * `too_long` phase in `useMailSend.send` removed → cases 18–20 red; the Reply Run's toast off
 * `sendLine` → cases 20 and 21 red.
 */

beforeEach(() => {
  try { window.localStorage.clear(); window.sessionStorage.clear(); } catch { /* storage blocked */ }
  setStorageOwner(OWNER);
  stubDom();
});
afterEach(async () => { await unmountAll(); resetStorageOwnerForTest(); });

const sends = (s: DraftShell): EngineMutation[] => s.sent.filter((m) => m.kind === "mail_send");

/*
 * THE NEW SHELL's PARTS, by role and name: the open letter is the region "Open message" (Write's reply drawn in it,
 * its words the textbox "Reply body", a forward's "Forward body"; its verbs the toolbar "Actions"); a new letter is the
 * region "New message" (its verbs the toolbar "Send or discard"); the line under an editor is its status paragraph;
 * an ending said where no editor shows it is the frame's one report slot, its way back the button "Open".
 */
const openRegion = (): HTMLElement | null => document.querySelector<HTMLElement>('[role="region"][aria-label="Open message"]');
const composeRegion = (): HTMLElement | null => document.querySelector<HTMLElement>('[role="region"][aria-label="New message"]');
const named = (root: ParentNode | null | undefined, sel: string, name: string): HTMLButtonElement | undefined =>
  [...(root?.querySelectorAll<HTMLButtonElement>(sel) ?? [])].find((b) => b.getAttribute("aria-label") === name);
const replySurface = (_el?: HTMLElement): HTMLElement | null =>
  openRegion()?.querySelector<HTMLElement>('[role="textbox"][aria-label="Reply body"]') ?? null;
const forwardSurface = (): HTMLElement | null =>
  openRegion()?.querySelector<HTMLElement>('[role="textbox"][aria-label="Forward body"]') ?? null;
const replySend = (_el?: HTMLElement): HTMLButtonElement | undefined =>
  named(openRegion(), '[role="toolbar"][aria-label="Actions"] button', "Send");
const composeSend = (_el?: HTMLElement): HTMLButtonElement | undefined =>
  named(composeRegion(), '[role="toolbar"][aria-label="Send or discard"] button', "Send");
const composeField = (name: string): HTMLInputElement | null =>
  composeRegion()?.querySelector<HTMLInputElement>(`input[aria-label="${name}"], textarea[aria-label="${name}"]`) ?? null;
const composeBody = (): HTMLElement | null =>
  composeRegion()?.querySelector<HTMLElement>('[role="textbox"][aria-label="Message"]') ?? null;
/** The line under an editor (the reply's in the open letter, or the new letter's). */
const lineUnder = (region: HTMLElement | null): HTMLElement | null => region?.querySelector<HTMLElement>('p[role="status"]') ?? null;
const held = (): HTMLElement | null => document.querySelector<HTMLElement>('.fr-report [role="status"]');
const openAct = (): HTMLButtonElement | null =>
  [...(held()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((b) => (b.textContent ?? "").trim() === "Open") ?? null;
const notSentToast = (): boolean => /Not sent/.test(held()?.textContent ?? "");
// The report draws its end dot separately from the sentence text.
const reportWords = (sentence: string): string => sentence.replace(/\.$/, "");
const toasts = (): string => [...document.querySelectorAll('.fr-report [role="status"]')].map((n) => n.textContent ?? "").join(" | ");
const row = (el: HTMLElement, id: string): HTMLElement | null =>
  el.querySelector<HTMLElement>(`section[aria-label="Messages"] .oh-row[data-id='${id}']`);
const online = async (): Promise<void> => { await act(async () => { window.dispatchEvent(new Event("online")); }); };
const rounds = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
};

async function key(k: string): Promise<void> {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  });
  await settleEditor();
}

async function replyOpen(s: DraftShell, words: string): Promise<void> {
  await waitFor(() => row(s.el, "m1") != null, "the row");
  await press(row(s.el, "m1"), "the row");
  await key("r");
  await waitFor(() => replySurface(s.el) != null, "the reply editor");
  await act(async () => { typeInto(replySurface(s.el)!, words); });
}

const letter: EngineDraft = {
  id: "d-letter", mailboxId: "mb1", threadId: null, inReplyToMessageId: null,
  subject: "Plans for Friday", body: "Shall we meet at noon?",
  to: [{ name: null, address: "lena@example.invalid" }], cc: [], bcc: [],
  rationale: null, status: "draft",
  createdAt: "2026-09-27T08:40:00.000Z", updatedAt: "2026-09-27T08:40:00.000Z",
} as unknown as EngineDraft;

describe("a send that ends Not sent", () => {
  it("1 — a letter whose composer was left says so, and Open brings the composer back", async () => {
    const s = await mountShell("#/drafts", [message("m1")], [letter]);
    const draft = () => (draftList(s)?.queryByRole("button", { name: /Plans for Friday/ })?.parentElement ?? null) ?? null;
    await waitFor(() => draft() !== null, "the letter in Drafts");
    await press(draft(), "open the letter");
    await waitFor(() => composeField("Subject")?.value === "Plans for Friday", "the composer");
    Object.assign(s.refuseSend, { on: true, code: "send_unreachable", status: 424, retryableFirst: 1 });
    await press(composeSend(s.el)!, "Send");
    await waitFor(() => sends(s).length === 1, "the send on the wire");

    await act(async () => { window.location.hash = "#/ohbox"; window.dispatchEvent(new HashChangeEvent("hashchange")); });
    await waitFor(() => composeRegion() == null, "the composer off screen");
    await online();
    await waitFor(() => (held()?.textContent ?? "").includes(reportWords(en.compose.statusUnreachable)), "the Not sent toast");

    s.refuseSend.on = false;
    await press(openAct(), "Open");
    await waitFor(() => composeField("Subject")?.value === "Plans for Friday", "the composer back");
    expect(composeSend(s.el)?.disabled, "Send is not live").toBe(false);
    // Opened is not sent: its Drafts row keeps the line until the letter goes or is discarded.
    await toDrafts();
    await waitFor(() => draft() !== null, "the letter in Drafts");
    expect(draftNotes(s), "an Open erased that the letter was not sent").toContain(en.compose.statusUnreachable);
  }, 30_000);

  it("2 — control: a confirmed send says only that it went, wherever the reader is", async () => {
    const s = await mountShell("#/ohbox", [message("m1"), message("m2")]);
    await replyOpen(s, "See you on Thursday");
    await act(async () => { replySend(s.el)!.click(); });
    await press(row(s.el, "m2"), "the next row");
    // Said once, where the person is: by the message it became while its thread is on screen ("Sent" and its
    // time), by the frame's report once the reader has moved on.
    const saidSent = (): boolean => toasts().includes(en.reply.toastSent)
      || [...document.querySelectorAll('[role="status"]')].some((n) => /^Your message was sent at \d/.test(n.textContent ?? ""));
    await waitFor(saidSent, "the send said sent");
    expect(notSentToast(), "a delivered send was said as Not sent").toBe(false);
  }, 30_000);
});

describe("a send past the draft limit", () => {
  it("3 — a 413 on the press names the limit, and claims neither a kept draft nor a retry", async () => {
    const s = await mountShell("#/ohbox", [message("m1")]);
    await replyOpen(s, "See you on Thursday");
    Object.assign(s.refuseSend, { on: true, code: "draft_too_large", status: 413 });
    await act(async () => { replySend(s.el)!.click(); });
    // A send leaves its editor at the press; its answer is said where the person is: on the message it became while
    // its thread stands, else in the frame's report.
    // The reply is a message of the thread from the press on: its chip says "Not sent" and its line the sentence.
    const refusal = (): string =>
      [...(openRegion()?.querySelectorAll('p[role="status"]') ?? [])].map((n) => n.textContent ?? "")
        .find((line) => /^Not sent\./.test(line)) || held()?.textContent || "";
    await waitFor(() => /^Not sent/.test(refusal()), "the refusal on the message");
    const line = refusal();
    expect(line).toMatch(/^Not sent\. It's too long to send — the limit is /);
    expect(line).not.toMatch(/kept|Try again/);
  }, 30_000);

  it("4 — the reply editor says the limit while typing, and a press sends nothing", async () => {
    const s = await mountShell("#/ohbox", [message("m1")]);
    await replyOpen(s, "a".repeat(DRAFT_BODY_MAX_BYTES + 1));
    await waitFor(() => (openRegion()?.textContent ?? "").includes("Too long to save"), "the limit while typing");
    const button = replySend(s.el)!;
    expect({ disabled: button.disabled, dimmed: button.getAttribute("aria-disabled") }).toEqual({ disabled: false, dimmed: "true" });
    await act(async () => { button.click(); });
    await rounds(6);
    expect(sends(s), "an over-limit press reached the wire").toHaveLength(0);
    expect(openRegion()?.textContent ?? "").toContain("Too long to send");

    // Control: shortened, it goes.
    await act(async () => { typeInto(replySurface(s.el)!, "Short now"); });
    await act(async () => { replySend(s.el)!.click(); });
    await waitFor(() => sends(s).length === 1, "the shortened send on the wire");
  }, 30_000);
});

/* ── review round 1 (PR #185): what the notice's Open brings back, at every width ─────────── */

const sheetSubject = (subject: string): HTMLElement | null => {
  const region = openRegion();
  return region ? within(region).queryByRole("heading", { name: subject }) : null;
};
/** The forward drawn in the open letter: its region while its words stand in it. */
const forwardDock = (_s: DraftShell): HTMLElement | null => (forwardSurface() ? openRegion() : null);
async function setInput(input: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  // A field's own value setter: Write's Subject is a textarea, the people fields are inputs.
  const proto = input instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  await act(async () => { setter.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
}
function setHidden(hidden: boolean): void {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
}
const visibility = async (hidden: boolean): Promise<void> => {
  setHidden(hidden);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
};
const draftList = (s: DraftShell) => {
  const list = within(s.el).queryByRole("list", { name: en.drafts.title });
  return list ? within(list) : null;
};
const draftNotes = (s: DraftShell): string[] =>
  (draftList(s)?.queryAllByRole("button").filter((button) => button.matches(".oh-row-open")) ?? []).map((row) => {
    const said = row.getAttribute("aria-description") ?? "";
    const reply = `${en.drafts.isReply}, `;
    return said.startsWith(reply) ? said.slice(reply.length) : said;
  });
const toDrafts = async (): Promise<void> => {
  await act(async () => { window.location.hash = "#/drafts"; window.dispatchEvent(new HashChangeEvent("hashchange")); });
};

/** The letter's way back to its list, over one column: the reading section's button named for the list. */
const sheetBack = (): HTMLButtonElement | null =>
  [...document.querySelectorAll<HTMLButtonElement>('section[aria-label="Reading"] button')]
    .find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === "Ohbox") ?? null;

/** At a phone width: tap the row (the sheet opens over the hidden column), reply there. */
async function sheetReply(s: DraftShell, id: string, words: string): Promise<void> {
  await waitFor(() => row(s.el, id) != null, "the row");
  await press(row(s.el, id), "tap the row");
  await waitFor(() => document.querySelector(".fr-frame[data-letter]") != null && openRegion() != null, "the sheet");
  await key("r");
  await waitFor(() => replySurface(s.el) != null, "the reply editor");
  await act(async () => { typeInto(replySurface(s.el)!, words); });
}

describe("at a phone width, where the reading column is hidden", () => {
  // The frame's plan reads the window's own width, as a phone hands it.
  beforeEach(() => { stubDom({ narrow: true }); Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 }); });
  afterEach(() => { Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 }); });

  it("5 — a reply sent from the sheet and the sheet closed: the ending is said, not left in the hidden column", async () => {
    const s = await mountShell("#/ohbox", [message("m1"), message("m2")]);
    await sheetReply(s, "m1", "See you on Thursday");
    Object.assign(s.refuseSend, { on: true, code: "send_unreachable", status: 424, retryableFirst: 1 });
    await act(async () => { replySend(s.el)!.click(); });
    await waitFor(() => sends(s).length === 1, "the send on the wire");
    await press(sheetBack(), "the sheet's back control");
    await waitFor(() => document.querySelector(".fr-frame[data-letter]") == null, "the sheet closed");
    await online();
    await waitFor(() => (held()?.textContent ?? "").includes(reportWords(en.reply.statusUnreachable)), "the Not sent toast");
  }, 30_000);

  it("6 — Open from another letter's sheet brings the reply and its words into the sheet", async () => {
    const s = await mountShell("#/ohbox", [message("m1"), message("m2")]);
    await sheetReply(s, "m1", "See you on Thursday");
    Object.assign(s.refuseSend, { on: true, code: "send_unreachable", status: 424, retryableFirst: 1 });
    await act(async () => { replySend(s.el)!.click(); });
    await waitFor(() => sends(s).length === 1, "the send on the wire");
    await press(sheetBack(), "the sheet's back control");
    await press(row(s.el, "m2"), "tap the next letter");
    await waitFor(() => sheetSubject("Subject m2") !== null, "the sheet on m2");
    await online();
    await waitFor(() => (held()?.textContent ?? "").includes(reportWords(en.reply.statusUnreachable)), "the Not sent toast");
    s.refuseSend.on = false;
    await press(openAct(), "Open");
    await waitFor(() => (replySurface(s.el)?.textContent ?? "").includes("See you on Thursday"), "the reply in the sheet");
    expect(sheetSubject("Subject m1")).toBeTruthy();
    // Nothing of the open is left pending: the next view opens no sheet over itself.
    await toDrafts();
    await waitFor(() => within(s.el).queryByRole("heading", { name: en.drafts.title }) !== null, "Drafts");
    await rounds(6);
    expect(openRegion(), "a stale sheet over Drafts").toBeNull();
  }, 30_000);
});

/** A forward on m1 refused retryably once, then a letter past the limit written in the composer. */
async function forwardThenLetter(s: DraftShell): Promise<void> {
  await waitFor(() => row(s.el, "m1") != null, "the row");
  await press(row(s.el, "m1"), "the row");
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "F", shiftKey: true, bubbles: true, cancelable: true }));
  });
  await settleEditor();
  await waitFor(() => forwardDock(s) != null, "the forward dock");
  await setInput(forwardDock(s)!.querySelector<HTMLInputElement>('input[aria-label="To"]')!, "friend@example.invalid, ");
  await act(async () => { typeInto(forwardSurface()! as never, "FORWARD NOTE"); });
  await settleEditor();
  Object.assign(s.refuseSend, { on: true, code: "send_unreachable", status: 424, retryableFirst: 1 });
  await act(async () => { replySend(s.el)!.click(); });
  await waitFor(() => sends(s).length === 1, "the forward on the wire");
  await key("c");
  await waitFor(() => composeBody() != null, "the composer");
  await setInput(composeField("To")!, "lena@example.invalid, ");
  await setInput(composeField("Subject")!, "LETTER B");
  await act(async () => { typeInto(composeBody()! as never, "B".repeat(DRAFT_BODY_MAX_BYTES + 50)); });
  await settleEditor();
}

describe("Open never puts older words over the ones refused", () => {
  it("7 — a reply refused for its length while away: Open brings back the refused words, not the row's older ones", async () => {
    const s = await mountShell("#/ohbox", [message("m1"), message("m2")], [replyDraft("d-reply", "m1", "older words")]);
    await waitFor(() => row(s.el, "m1") != null, "row m1");
    await press(row(s.el, "m1"), "row m1");
    await key("r");
    await waitFor(() => (replySurface(s.el)?.textContent ?? "").includes("older words"), "the editor seeded from the row");
    let release!: () => void;
    s.sendGate.wait = new Promise<void>((r) => { release = r; });
    Object.assign(s.refuseSend, { on: true, code: "draft_too_large", status: 413 });
    await act(async () => { typeInto(replySurface(s.el)!, "my newer words"); });
    await act(async () => { replySend(s.el)!.click(); });
    await waitFor(() => sends(s).length === 1, "the send on the wire");
    await press(row(s.el, "m2"), "row m2");
    await waitFor(() => replySurface(s.el) == null, "no reply editor on screen");
    await act(async () => { release(); });
    await waitFor(() => /Not sent/.test(held()?.textContent ?? ""), "the Not sent toast");
    s.refuseSend.on = false;
    s.sendGate.wait = null;
    await press(openAct(), "Open");
    await waitFor(() => replySurface(s.el) != null, "the reply editor back");
    await rounds(6);
    expect(replySurface(s.el)!.textContent).toContain("my newer words");
  }, 30_000);

  it("8 — a forward's Open opens the forward and leaves the letter in the composer alone", async () => {
    const s = await mountShell("#/ohbox", [message("m1")]);
    await forwardThenLetter(s);
    await online();
    await waitFor(() => (held()?.textContent ?? "").includes(reportWords(en.reply.statusUnreachable)), "the Not sent toast");
    s.refuseSend.on = false;
    await press(openAct(), "Open");
    await waitFor(() => (forwardDock(s)?.textContent ?? "").includes("FORWARD NOTE"), "the forward's own dock");
    expect(readComposeDraft(storageOwner())?.subject, "the letter in the composer").toBe("LETTER B");
  }, 60_000);

  it("9 — a row that would open in the composer never replaces the letter being written there", async () => {
    const s = await mountShell("#/ohbox", [message("m1")]);
    await forwardThenLetter(s);
    await online();
    await waitFor(() => (held()?.textContent ?? "").includes(reportWords(en.reply.statusUnreachable)), "the Not sent toast");
    // The original leaves this device: the forward's row can only open in the composer now.
    s.remote.push({ type: "message", op: "delete", id: "m1", seq: 0, updatedAt: NOW.toISOString(), entity: null } as unknown as SyncChange);
    await act(async () => { await s.engine.syncOnce().catch(() => undefined); });
    s.refuseSend.on = false;
    await press(openAct(), "Open");
    await waitFor(() => toasts().includes(reportWords(en.compose.notSentOpenBlocked)), "the refusal in words");
    expect(readComposeDraft(storageOwner())?.subject, "the letter in the composer").toBe("LETTER B");
    expect(composeField("Subject")?.value).toBe("LETTER B");
  }, 60_000);
});

describe("every ending stays reachable until it is acted on", () => {
  afterEach(() => { setHidden(false); });

  async function twoRepliesFailing(s: DraftShell): Promise<() => void> {
    Object.assign(s.refuseSend, { on: true, code: "send_unreachable", status: 424 });
    let release!: () => void;
    s.sendGate.wait = new Promise<void>((r) => { release = r; });
    for (const [id, words] of [["m1", "First reply"], ["m2", "Second reply"]] as const) {
      await press(row(s.el, id), `row ${id}`);
      await key("r");
      await waitFor(() => replySurface(s.el) != null, `the reply on ${id}`);
      await act(async () => { typeInto(replySurface(s.el)!, words); });
      await act(async () => { replySend(s.el)!.click(); });
      await rounds(4);
    }
    await press(row(s.el, "m3"), "row m3");
    await waitFor(() => replySurface(s.el) == null, "no reply editor on screen");
    return release;
  }

  it("10 — two endings while the window is hidden: both are said on return, and Drafts marks both", async () => {
    const s = await mountShell("#/ohbox", [message("m1"), message("m2"), message("m3")]);
    await waitFor(() => row(s.el, "m1") != null, "the rows");
    const release = await twoRepliesFailing(s);
    await visibility(true);
    await act(async () => { release(); });
    await rounds(20);
    expect(held(), "nothing is said to a hidden window").toBeNull();
    await visibility(false);
    await waitFor(() => /2 messages weren't sent/.test(held()?.textContent ?? ""), "one notice naming both");
    await press(openAct(), "Open");
    await waitFor(() => window.location.hash === "#/drafts", "Drafts");
    await waitFor(() => draftNotes(s).filter((n) => n === en.reply.statusUnreachable).length === 2, "both rows say Not sent");
  }, 60_000);

  it("11 — two endings in a visible window: the second does not take the first away", async () => {
    const s = await mountShell("#/ohbox", [message("m1"), message("m2"), message("m3")]);
    await waitFor(() => row(s.el, "m1") != null, "the rows");
    const release = await twoRepliesFailing(s);
    await act(async () => { release(); });
    await waitFor(() => /2 messages weren't sent/.test(held()?.textContent ?? ""), "one notice naming both");
  }, 60_000);

  it("the report opens an unsent reply and keeps the other warning when Drafts is unavailable", async () => {
    const s = await mountShell("#/ohbox", [message("m1"), message("m2"), message("m3")], [], {
      places: { drafts: NONE },
    });
    const release = await twoRepliesFailing(s);
    await act(async () => { release(); });
    await waitFor(() => /2 messages weren't sent/.test(held()?.textContent ?? ""), "the report counting both failures");
    await press(openAct(), "Open from the report");
    const words = ["First reply", "Second reply"];
    await waitFor(() => words.some((text) => replySurface(s.el)?.textContent?.includes(text)), "the reported reply back");
    const remaining = words.find((text) => !replySurface(s.el)?.textContent?.includes(text));
    const notice = () => document.querySelector<HTMLElement>('.fr-railnotice [role="status"], .fr-noticebar [role="status"]');
    await waitFor(() => notice()?.textContent?.includes(reportWords(en.reply.statusUnreachable)) === true, "the other failure remains on the notice line");
    const openNotice = [...(notice()?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.trim() === "Open");
    await press(openNotice ?? null, "Open the remaining reply");
    await waitFor(() => remaining !== undefined && replySurface(s.el)?.textContent?.includes(remaining) === true, "the other reply back");
    expect(sends(s)).toHaveLength(2);
    expect(window.location.hash).toMatch(/^#\/ohbox/);
  }, 60_000);

  it("13 — an ending already opened is not counted into the next one", async () => {
    const s = await mountShell("#/ohbox", [message("m1"), message("m2"), message("m3")]);
    await waitFor(() => row(s.el, "m1") != null, "the rows");
    Object.assign(s.refuseSend, { on: true, code: "send_unreachable", status: 424 });
    for (const [id, words] of [["m1", "First reply"], ["m2", "Second reply"]] as const) {
      await press(row(s.el, id), `row ${id}`);
      await key("r");
      await waitFor(() => replySurface(s.el) != null, `the reply on ${id}`);
      await act(async () => { typeInto(replySurface(s.el)!, words); });
      let release!: () => void;
      s.sendGate.wait = new Promise<void>((r) => { release = r; });
      await act(async () => { replySend(s.el)!.click(); });
      await rounds(4);
      await press(row(s.el, "m3"), "row m3");
      await waitFor(() => replySurface(s.el) == null, "no reply editor on screen");
      await act(async () => { release(); });
      await waitFor(() => (held()?.textContent ?? "").includes(reportWords(en.reply.statusUnreachable)), `the Not sent toast for ${id}`);
      if (id === "m1") {
        await press(openAct(), "Open");
        await waitFor(() => (replySurface(s.el)?.textContent ?? "").includes("First reply"), "the first reply back");
      }
    }
    expect(held()?.textContent ?? "").not.toMatch(/messages weren't sent/);
  }, 60_000);

  it("12 — an Undo toast over the ending: the Drafts row still says it was not sent", async () => {
    const s = await mountShell("#/ohbox", [message("m1"), message("m2"), message("m3")]);
    await waitFor(() => row(s.el, "m1") != null, "the rows");
    Object.assign(s.refuseSend, { on: true, code: "send_unreachable", status: 424 });
    let release!: () => void;
    s.sendGate.wait = new Promise<void>((r) => { release = r; });
    await replyOpen(s, "First reply");
    await act(async () => { replySend(s.el)!.click(); });
    await waitFor(() => sends(s).length === 1, "the send on the wire");
    await press(row(s.el, "m3"), "row m3");
    await waitFor(() => replySurface(s.el) == null, "no reply editor on screen");
    await act(async () => { release(); });
    await waitFor(() => (held()?.textContent ?? "").includes(reportWords(en.reply.statusUnreachable)), "the Not sent toast");
    await key("e");
    await waitFor(() => !(held()?.textContent ?? "").includes(reportWords(en.reply.statusUnreachable)), "the toast replaced");
    await toDrafts();
    await waitFor(() => draftNotes(s).includes(en.reply.statusUnreachable), "the row says Not sent");
  }, 60_000);
});

/* ── review round 2 (PR #185): what the count may say, and a signature past the limit ────────── */

type Answer = Pick<DraftShell["refuseSend"], "unverified" | "code" | "status">;
const UNVERIFIED: Answer = { unverified: true };
const UNREACHABLE: Answer = { code: "send_unreachable", status: 424 };
const DUPLICATE: Answer = { code: "duplicate_send", status: 409 };
const answer = (s: DraftShell, a: Answer): void => {
  Object.assign(s.refuseSend, { on: true, unverified: false, code: undefined, status: undefined, retryableFirst: 0, ...a });
};
/** The notice standing in the action slot, once nothing new arrives for a few rounds. */
const settledNotice = async (): Promise<string> => { await rounds(8); return held()?.textContent ?? ""; };

/**
 * Two replies, on m1 and m2, pressed and left for m3, each held on its own gate: m1 is answered
 * `first`, then m2 `second`. Hidden: both end while the window is hidden, and it shows again after.
 */
async function twoEndings(s: DraftShell, first: Answer, second: Answer, hidden: boolean): Promise<void> {
  await waitFor(() => row(s.el, "m1") != null, "the rows");
  const gates: Array<() => void> = [];
  for (const [id, words] of [["m1", "First reply"], ["m2", "Second reply"]] as const) {
    s.sendGate.wait = new Promise<void>((r) => { gates.push(r); });
    await press(row(s.el, id), `row ${id}`);
    await key("r");
    await waitFor(() => replySurface(s.el) != null, `the reply on ${id}`);
    await act(async () => { typeInto(replySurface(s.el)!, words); });
    await act(async () => { replySend(s.el)!.click(); });
    await rounds(4);
  }
  await press(row(s.el, "m3"), "row m3");
  await waitFor(() => replySurface(s.el) == null, "no reply editor on screen");
  if (hidden) await visibility(true);
  answer(s, first);
  await act(async () => { gates[0]!(); });
  if (hidden) await rounds(12);
  else await waitFor(() => held() != null, "the first ending said");
  answer(s, second);
  await act(async () => { gates[1]!(); });
  await rounds(12);
  if (hidden) {
    expect(held(), "nothing is said to a hidden window").toBeNull();
    await visibility(false);
    await waitFor(() => held() != null, "the endings said on return");
  }
}

describe("an ending that may have gone is never counted as not sent", () => {
  afterEach(() => { setHidden(false); });
  const notSentCount = /weren't sent|kept in Drafts/;

  for (const hidden of [false, true]) {
    const where = hidden ? "hidden" : "visible";

    it(`14 — unverified, then unreachable (${where}): the unverified line stands, the other is marked in Drafts`, async () => {
      const s = await mountShell("#/ohbox", [message("m1"), message("m2"), message("m3")]);
      await twoEndings(s, UNVERIFIED, UNREACHABLE, hidden);
      const said = await settledNotice();
      expect(said).toContain(reportWords(en.reply.statusUnverified));
      expect(said).not.toMatch(notSentCount);
      // Open goes to the reply that may have gone, with its words, never to a count of rows.
      await press(openAct(), "Open");
      await waitFor(() => (replySurface(s.el)?.textContent ?? "").includes("First reply"), "the unverified reply opened");
      await toDrafts();
      await waitFor(() => draftNotes(s).includes(en.reply.statusUnreachable), "the unreachable one marked in Drafts");
      // Only the refusal that named its row says so there; nothing claims the unverified one was not sent.
      expect(draftNotes(s).filter((n) => /Not sent|weren't sent/.test(n))).toEqual([en.reply.statusUnreachable]);
    }, 60_000);

    it(`15 — both unverified (${where}): never "weren't sent", never "kept in Drafts"`, async () => {
      const s = await mountShell("#/ohbox", [message("m1"), message("m2"), message("m3")]);
      await twoEndings(s, UNVERIFIED, UNVERIFIED, hidden);
      const said = await settledNotice();
      expect(said).toContain(reportWords(en.reply.statusUnverified));
      expect(said).not.toMatch(notSentCount);
    }, 60_000);

    it(`16 — a duplicate, then unreachable (${where}): the duplicate's line stands, not a count`, async () => {
      const s = await mountShell("#/ohbox", [message("m1"), message("m2"), message("m3")]);
      await twoEndings(s, DUPLICATE, UNREACHABLE, hidden);
      const said = await settledNotice();
      expect(said).toContain(reportWords(en.reply.statusDuplicate));
      expect(said).not.toMatch(notSentCount);
      await toDrafts();
      await waitFor(() => draftNotes(s).includes(en.reply.statusUnreachable), "the unreachable one marked in Drafts");
    }, 60_000);
  }

  it("17 — unreachable, then unverified (visible): the unverified line takes the notice", async () => {
    const s = await mountShell("#/ohbox", [message("m1"), message("m2"), message("m3")]);
    await twoEndings(s, UNREACHABLE, UNVERIFIED, false);
    const said = await settledNotice();
    expect(said).toContain(reportWords(en.reply.statusUnverified));
    expect(said).not.toMatch(notSentCount);
  }, 60_000);
});

/** A signature the send seals onto the typed text, which alone fits under the limit. */
const SIG = "Lena · the studio · a signature with ümlauts, sealed at the press";
const IN_BAND = DRAFT_BODY_MAX_BYTES - 10;
const chordSend = async (editor: HTMLElement): Promise<void> => {
  editor.focus();
  await act(async () => {
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
  });
  await settleEditor();
};

describe("a signature that takes the text past the limit", () => {
  it("18 — the reply editor: the press and the chord name the limit in place, and nothing goes", async () => {
    const s = await mountShell("#/ohbox", [message("m1")], [], { signatures: { mb1: SIG } });
    await replyOpen(s, "a".repeat(IN_BAND));
    await waitFor(() => (openRegion()?.textContent ?? "").includes(SIG), "the signature block");
    const button = replySend(s.el)!;
    expect(button.getAttribute("aria-disabled"), "the typed text alone fits, so Send is live").toBeNull();
    await act(async () => { button.click(); });
    await waitFor(() => /^Not sent/.test(lineUnder(openRegion())?.textContent ?? ""), "the refusal under the editor");
    expect(lineUnder(openRegion())!.textContent).toMatch(/^Not sent\. It's too long to send — the limit is /);
    await chordSend(replySurface(s.el)!);
    await rounds(6);
    expect(sends(s), "a press past the limit reached the wire").toHaveLength(0);
    expect(lineUnder(openRegion())?.textContent ?? "").toMatch(/too long to send/);

    // Control: shortened out of the band, the next press sends, the signature on the wire.
    await act(async () => { typeInto(replySurface(s.el)!, "Short now"); });
    await act(async () => { replySend(s.el)!.click(); });
    await waitFor(() => sends(s).length === 1, "the shortened send on the wire");
    expect((sends(s)[0] as { body?: string }).body).toContain(SIG);
  }, 60_000);

  it("19 — the composer: the press and the chord name the limit in place, and nothing goes", async () => {
    const s = await mountShell("#/ohbox", [message("m1")], [], { signatures: { mb1: SIG } });
    await key("c");
    await waitFor(() => composeBody() != null, "the composer");
    await setInput(composeField("To")!, "lena@example.invalid, ");
    await setInput(composeField("Subject")!, "LETTER IN THE BAND");
    await act(async () => { typeInto(composeBody()! as never, "B".repeat(IN_BAND)); });
    await settleEditor();
    await waitFor(() => (composeRegion()?.textContent ?? "").includes(SIG), "the signature block");
    const button = composeSend(s.el)!;
    expect(button.getAttribute("aria-disabled"), "the typed text alone fits, so Send is live").toBeNull();
    await act(async () => { button.click(); });
    await waitFor(() => /^Not sent/.test(lineUnder(composeRegion())?.textContent ?? ""), "the refusal in the composer");
    expect(lineUnder(composeRegion())!.textContent).toMatch(/^Not sent\. It's too long to send — the limit is /);
    await chordSend(composeBody()!);
    await rounds(6);
    expect(sends(s), "a press past the limit reached the wire").toHaveLength(0);
    expect(composeRegion()).not.toBeNull();
  }, 60_000);
});

/** Two messages in Answer Later, so a Reply Run opens over them. */
const answerLater = (id: string) => message(id, {
  triage: { messageId: id, state: "reply_later", bubbleUpAt: null, setAt: "2026-09-27T08:30:00.000Z", updatedAt: "2026-09-27T08:30:00.000Z" },
} as never);

/** The Reply Run's first step answered with `words` and Done, and what the editor and report say meanwhile. */
async function runStep(s: DraftShell, words: string): Promise<string[]> {
  const later = () => within(s.el).queryByRole("list", { name: "Later" });
  await waitFor(() => later() !== null && within(later()!).queryAllByRole("button").filter((button) => button.matches(".oh-row-open")).map((button) => button.parentElement!).length > 0, "the Answer Later pile");
  await key("f");
  await waitFor(() => replySurface(s.el) !== null, "the Reply Run's reply editor");
  await act(async () => { typeInto(replySurface(s.el)!, words); });
  await settleEditor();
  const panel = within(s.el).getByRole("toolbar", { name: "Reply run" });
  await press(within(panel).getByRole("button", { name: "Done → next" }), "finish the Reply Run step");
  const said: string[] = [];
  for (let i = 0; i < 60; i++) {
    await rounds(1);
    const now = [toasts(), lineUnder(openRegion())?.textContent].filter(Boolean).join(" | ");
    if (now !== "" && said[said.length - 1] !== now) said.push(now);
  }
  return said;
}

describe("the Reply Run says what the editor would", () => {
  it("20 — a step past the limit names the limit, claims neither a kept draft nor a retry, and nothing goes", async () => {
    const s = await mountShell("#/triage", [answerLater("m1"), answerLater("m2")]);
    const said = (await runStep(s, "x".repeat(DRAFT_BODY_MAX_BYTES + 5))).join(" | ");
    expect(sends(s), "a step past the limit reached the wire").toHaveLength(0);
    const limit = formatFileSize(DRAFT_BODY_MAX_BYTES, "en");
    expect(said).toContain(en.reply.sendTooLong.replace("{size}", limit));
    expect(said).not.toMatch(/kept|Try again/);
  }, 60_000);

  it("21 — a step that went says only that it went, never that sending didn't work", async () => {
    const s = await mountShell("#/triage", [answerLater("m1"), answerLater("m2")]);
    const said = (await runStep(s, "A short reply from the run")).join(" | ");
    expect(sends(s)).toHaveLength(1);
    expect(said).toContain(en.reply.toastSent);
    expect(said).not.toContain(en.reply.statusFailed);
  }, 60_000);
});
