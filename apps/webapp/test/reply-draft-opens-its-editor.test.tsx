/** @vitest-environment jsdom */
import { fullRailWindow } from "./fixtures/full-rail-window.js";
import type { EngineDraft, EngineMessage, EngineMutation } from "@ohmail/wire";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SyncChange } from "@ohmail/client-engine";
import messages from "../messages/en.json";
import { typeInto } from "./fixtures/rich-editor-driver";
import { within } from "@testing-library/react";
import { navigate, replySend } from "./_handoff-steps.js";
import { readReplyDraft, readReplyMeta, writeReplyDraft, writeReplyMeta } from "@ohmail/app-logic/writing/mail-send";
import {
  act, FORWARD_PARTS, fillForward, forwardDock, message, mountShell, NOW, openRegion, press, pressRestart, replyDraft, replySurface, stubDom, unmountAll, waitFor,
  waitingEdit,
  type DraftShell,
} from "./_draft-shell.js";
import { resetStorageOwnerForTest, setStorageOwner, storageOwner } from "@ohmail/app-logic/storage/storage-owner";
import * as writing from "./_writing-shell.js";

// Load the shared shell before timing the first draft interaction.
await import("./_mail-shell.js");

/** Whose keys the shell keeps and this file reads: one account, named before the shell mounts. */
const OWNER = "acc-reply-draft";

/**
 * A REPLY DRAFT PRESSED IN DRAFTS OPENS ITS CONVERSATION WITH THE DRAFT IN THE EDITOR. The press
 * set the editor and navigated in one gesture, and the route transition — which closes every
 * overlay, the inline reply included — closed it again: the conversation came up with no editor,
 * and the draft could not be finished from there.
 * Mutation: the transition's pending reply not honoured → red on the missing editor.
 */

beforeEach(fullRailWindow);
beforeEach(() => {
  try { window.localStorage.clear(); } catch { /* storage blocked */ }
  setStorageOwner(OWNER);
  stubDom();
  writing.stubAnimate();
});
afterEach(async () => { await unmountAll(); resetStorageOwnerForTest(); });

const DRAFT_TEXT = "Thursday works, I will bring the samples";

const atPlace = (s: DraftShell, id: string): boolean =>
  s.el.querySelector(`[data-rail-id="${id}"] [aria-current="page"]`) !== null;
async function openListedDraft(s: DraftShell, id: string): Promise<void> {
  const row = () => s.el.querySelector<HTMLElement>(`.oh-row[data-id="${id}"]`);
  await waitFor(() => atPlace(s, "drafts") && row() !== null, "the row in Drafts");
  await press(row(), "open the row in Drafts");
}

describe("a reply draft opens where it can be finished", () => {
  it("pressing it in Drafts opens the conversation with the draft in the reply editor", async () => {
    const s = await mountShell("#/drafts", [message("m1")], [replyDraft("d1", "m1", DRAFT_TEXT)]);
    await openListedDraft(s, "d1");

    await waitFor(() => {
      const route = s.el.querySelector<HTMLElement>('.oh-row[data-id="d1"]');
      return atPlace(s, "drafts") && route?.querySelector(".oh-row-open")?.getAttribute("aria-current") === "true";
    }, "the selected draft in its reading column");
    await waitFor(() => replySurface(s.el) != null, "the reply editor, open on the conversation");
    expect(replySurface(s.el)!.textContent).toContain(DRAFT_TEXT);
    // …and focused, so typing goes on where the draft stopped.
    await waitFor(() => replySurface(s.el)!.contains(document.activeElement), "focus in the reply editor");
    // Nothing was sent or saved by opening it.
    expect(s.sent.filter((m) => m.kind === "mail_send" || m.kind === "draft_save")).toEqual([]);
  }, 15_000);

  it("a draft that is not a reply still opens in Compose (the control)", async () => {
    const plain = { ...replyDraft("d2", "m1", "a new message"), inReplyToMessageId: null, subject: "Plain" };
    const s = await mountShell("#/drafts", [message("m1")], [plain]);
    await openListedDraft(s, "d2");

    await waitFor(() => window.location.hash === "#/compose" && writing.letterSubject(s.el)?.value === "Plain", "the ordinary draft in Write");
    expect(replySurface(s.el)).toBeNull();
  }, 15_000);
});

describe("a reply draft discarded in Drafts", () => {
  const unsent = (s: DraftShell): EngineDraft[] => s.store.list<EngineDraft>("draft").filter((d) => d.status === "draft");
  const confirmDiscard = async (s: DraftShell, row: string): Promise<void> => {
    await navigate("#/drafts");
    const entry = () => s.el.querySelector<HTMLElement>(`.dr-row[data-id="${row}"]`);
    await waitFor(() => atPlace(s, "drafts") && entry() !== null, "the row in Drafts");
    await press(within(entry()!).getByRole("button", { name: "Discard" }), "Discard");
    await waitFor(() => entry() === null, "the discarded row hidden");
    expect(s.store.isTombstoned("draft", row)).toBe(false);
    await navigate("#/ohbox");
    await waitFor(() => s.store.isTombstoned("draft", row), "the delete confirmed");
  };

  it("Reply afterwards opens empty and writes nothing", async () => {
    const s = await mountShell("#/ohbox", [message("m1")]);
    await writing.openReplyOn(s);
    await act(async () => { typeInto(replySurface(s.el)!, "A reply I will throw away"); });
    await waitFor(() => unsent(s).some((d) => d.inReplyToMessageId === "m1"), "the reply row", 200);
    const row = unsent(s).find((d) => d.inReplyToMessageId === "m1")!.id;
    await writing.key("Escape");
    await confirmDiscard(s, row);
    await writing.openReplyOn(s);
    for (let i = 0; i < 120; i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
    expect({ dock: (replySurface(s.el)?.textContent ?? "").includes("throw away"), rows: unsent(s).filter((d) => d.inReplyToMessageId === "m1").length },
      "the discarded reply came back in the editor, or was saved again").toEqual({ dock: false, rows: 0 });
  }, 60_000);

  it("opened from Drafts and edited, then discarded: Reply opens empty and nothing is saved after", async () => {
    const s = await mountShell("#/drafts", [message("m1")], [replyDraft("d1", "m1", DRAFT_TEXT)]);
    await openListedDraft(s, "d1");
    await waitFor(() => replySurface(s.el) != null, "the reply editor");
    await act(async () => { typeInto(replySurface(s.el)!, " and more"); });
    await confirmDiscard(s, "d1");
    const before = s.sent.filter((m) => m.kind === "draft_save").length;
    await writing.openReplyOn(s);
    for (let i = 0; i < 120; i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
    expect({ dock: (replySurface(s.el)?.textContent ?? "").includes("and more"), saves: s.sent.filter((m) => m.kind === "draft_save").length - before },
      "the discarded reply came back in the editor, or was saved again").toEqual({ dock: false, saves: 0 });
  }, 60_000);
});

describe("a reply draft deleted on another device while ohmail was closed", () => {
  const unsent = (s: DraftShell): EngineDraft[] => s.store.list<EngineDraft>("draft").filter((d) => d.status === "draft");
  const rounds = async (n: number): Promise<void> => {
    for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
  };
  /* Open Reply from the Ohbox and read its text and reports through the mounted frame. */
  const key = writing.key;
  const replySurface = writing.replyText;
  const reply = (s: DraftShell): Promise<void> => writing.openReplyOn(s, "m1");
  /** Reply and type; the pause makes the row. `more` is typed after it and the tab dies: never handed to a save. */
  async function writeThenClose(more?: string): Promise<string> {
    const s = await mountShell("#/ohbox", [message("m1")]);
    await reply(s);
    await act(async () => { typeInto(replySurface(s.el)!, "A reply deleted on the desktop"); });
    await waitFor(() => unsent(s).some((d) => d.inReplyToMessageId === "m1"), "the reply row", 200);
    await rounds(100);
    const row = unsent(s).find((d) => d.inReplyToMessageId === "m1")!.id;
    await key("Escape");
    await rounds(10);
    await unmountAll();
    stubDom();
    if (more !== undefined) writeReplyDraft("m1", { text: `A reply deleted on the desktop${more}`, html: "" }, storageOwner());
    return row;
  }

  it("Reply opens empty and writes nothing", async () => {
    const row = await writeThenClose();
    const s = await mountShell("#/ohbox", [message("m1")], [], { serverGone: [row] });
    await reply(s);
    await rounds(120);
    expect({ dock: replySurface(s.el)?.textContent ?? "", saves: s.sent.filter((m) => m.kind === "draft_save").length },
      "a reply deleted on another device came back and was saved again").toEqual({ dock: "", saves: 0 });
  }, 60_000);

  it("words typed after its last save are kept as a new draft, and it says why", async () => {
    const row = await writeThenClose(" and a line never saved");
    const s = await mountShell("#/ohbox", [message("m1")], [], { serverGone: [row] });
    await reply(s);
    await waitFor(() => s.sent.some((m) => m.kind === "draft_save"), "the kept words saved", 200);
    const made = s.sent.filter((m) => m.kind === "draft_save").map((m) => ({ row: (m as { draftId?: string | null }).draftId ?? null, unsaved: ((m as { body?: string }).body ?? "").includes("never saved") }));
    expect({ made, says: (document.body.textContent ?? "").includes(messages.reply.deletedElsewhereKept.replace(/\.$/, "")) })
      .toEqual({ made: [{ row: null, unsaved: true }], says: true });
  }, 60_000);
});

describe("a reply whose last save went through the offline queue, then deleted on another device", () => {
  const LAST = " and a line saved while offline";
  const unsent = (s: DraftShell): EngineDraft[] => s.store.list<EngineDraft>("draft").filter((d) => d.status === "draft");
  const saves = (s: DraftShell): EngineMutation[] => s.sent.filter((m) => m.kind === "draft_save");
  const rounds = async (n: number): Promise<void> => {
    for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
  };
  /* Open Reply from the Ohbox and read its text and reports through the mounted frame. */
  const key = writing.key;
  const replySurface = writing.replyText;
  const reply = (s: DraftShell): Promise<void> => writing.openReplyOn(s, "m1");
  /** The pause makes the row online; `LAST` is typed offline, its pause queued; `land` brings it online. */
  async function writeQueued(land: boolean): Promise<{ s: DraftShell; row: string }> {
    const s = await mountShell("#/ohbox", [message("m1")]);
    await reply(s);
    await act(async () => { typeInto(replySurface(s.el)!, "A reply deleted on the desktop"); });
    await waitFor(() => unsent(s).some((d) => d.inReplyToMessageId === "m1"), "the reply row", 200);
    await rounds(100);
    const row = unsent(s).find((d) => d.inReplyToMessageId === "m1")!.id;
    s.offline.on = true;
    await act(async () => { typeInto(replySurface(s.el)!, LAST); });
    await rounds(120);
    if (land) {
      s.offline.on = false;
      await act(async () => { window.dispatchEvent(new Event("online")); });
      await waitFor(() => s.store.get<EngineDraft>("draft", row)?.body?.includes("saved while offline") === true, "the queued save landed", 200);
    }
    await key("Escape");
    await rounds(10);
    return { s, row };
  }
  /** Reply, read what it says while a toast still stands, then let every pause run. */
  async function replyAndWait(s: DraftShell, before: number): Promise<{ dock: string; made: number; said: string }> {
    await reply(s);
    await rounds(8);
    const said = document.body.textContent ?? "";
    await rounds(160);
    return { dock: replySurface(s.el)?.textContent ?? "", made: saves(s).length - before, said };
  }
  const says = (said: string) => ({
    kept: said.includes(messages.reply.deletedElsewhereKept.replace(/\.$/, "")), deleted: said.includes(messages.reply.deletedElsewhere.replace(/\.$/, "")),
  });

  it("the save landed, the tab closed: Reply opens empty, writes nothing, says nothing", async () => {
    const { row } = await writeQueued(true);
    await unmountAll();
    stubDom();
    const s = await mountShell("#/ohbox", [message("m1")], [], { serverGone: [row] });
    const o = await replyAndWait(s, 0);
    expect({ dock: o.dock, made: o.made, ...says(o.said) }, "a reply whose words all reached the deleted row came back")
      .toEqual({ dock: "", made: 0, kept: false, deleted: false });
  }, 90_000);

  it("the save landed, the tab open, the delete arrives: Reply opens empty and writes nothing", async () => {
    const { s, row } = await writeQueued(true);
    s.remote.push({ type: "draft", op: "delete", id: row, seq: 0, updatedAt: NOW.toISOString(), entity: null } as unknown as SyncChange);
    await act(async () => { await s.engine.syncOnce().catch(() => undefined); });
    await waitFor(() => s.store.isTombstoned("draft", row), "the delete applied");
    const before = saves(s).length;
    await act(async () => { window.location.hash = "#/drafts"; });
    await rounds(10);
    await act(async () => { window.location.hash = "#/ohbox"; });
    const o = await replyAndWait(s, before);
    expect({ dock: o.dock, made: o.made, ...says(o.said) }, "the deleted reply was made again without a keystroke")
      .toEqual({ dock: "", made: 0, kept: false, deleted: false });
  }, 90_000);

  it("the save was never seen to land: the words stay, nothing is saved, and it says the draft was deleted", async () => {
    const { row } = await writeQueued(false);
    await unmountAll();
    stubDom();
    const s = await mountShell("#/ohbox", [message("m1")], [], { serverGone: [row] });
    const o = await replyAndWait(s, 0);
    expect({ dock: o.dock.includes("saved while offline"), made: o.made, ...says(o.said) })
      .toEqual({ dock: true, made: 0, kept: false, deleted: true });
  }, 90_000);

  it("the delete arrives live before the queued save: Reply keeps the words and saves nothing", async () => {
    const { s, row } = await writeQueued(false);
    s.serverGone.add(row);
    s.remote.push({ type: "draft", op: "delete", id: row, seq: 0, updatedAt: NOW.toISOString(), entity: null } as unknown as SyncChange);
    await act(async () => { await s.engine.syncOnce().catch(() => undefined); });
    await waitFor(() => s.store.isTombstoned("draft", row), "the delete applied");
    s.offline.on = false;
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await rounds(40);
    const before = saves(s).length;
    const o = await replyAndWait(s, before);
    expect({ dock: o.dock.includes("saved while offline"), made: o.made, ...says(o.said) })
      .toEqual({ dock: true, made: 0, kept: false, deleted: true });
  }, 90_000);
});

describe("a reply draft open here while another device changes it", () => {
  const OTHER = "Written on the other device.";
  const rounds = async (n: number): Promise<void> => {
    for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
  };
  const replies = (s: DraftShell): EngineDraft[] =>
    s.store.list<EngineDraft>("draft").filter((d) => d.status === "draft" && d.inReplyToMessageId === "m1");
  const saves = (s: DraftShell) => s.sent.filter((m) => m.kind === "draft_save") as Array<Extract<EngineMutation, { kind: "draft_save" }>>;
  const sends = (s: DraftShell) => s.sent.filter((m) => m.kind === "mail_send") as Array<Extract<EngineMutation, { kind: "mail_send" }>>;
  const said = (): string => document.body.textContent ?? "";
  const sendButton = (s: DraftShell) => replySend(s.el) ?? null;
  async function openD1(drafts = [replyDraft("d1", "m1", DRAFT_TEXT)]): Promise<DraftShell> {
    const s = await mountShell("#/drafts", [message("m1")], drafts, { versions: true });
    await openListedDraft(s, "d1");
    await waitFor(() => replySurface(s.el) != null, "the reply editor");
    return s;
  }
  async function changedThere(s: DraftShell): Promise<void> {
    await s.editElsewhere("d1", { body: OTHER });
    await act(async () => { await s.engine.syncOnce().catch(() => undefined); });
    await waitFor(() => s.store.get<EngineDraft>("draft", "d1")?.body === OTHER, "their write here");
  }

  it("typing over their version keeps both drafts and says so", async () => {
    const s = await openD1();
    await changedThere(s);
    await act(async () => { typeInto(replySurface(s.el)!, " and typed here"); });
    await waitFor(() => replies(s).length === 2, "the words kept as a new draft", 200);
    const mine = replies(s).find((d) => d.id !== "d1")!;
    expect({
      stated: saves(s)[0]?.ifContentRevision, theirs: s.store.get<EngineDraft>("draft", "d1")?.body,
      mine: mine.body?.includes("typed here"), says: said().includes(messages.reply.changedElsewhere.replace(/\.$/, "")),
      review: s.engine.abandoned().length,
    }).toEqual({ stated: "rev-d1", theirs: OTHER, mine: true, says: true, review: 0 });
  }, 60_000);

  it("Send over their version sends nothing, keeps the words as a new draft, and the next Send goes once", async () => {
    const s = await openD1();
    await changedThere(s);
    await act(async () => { typeInto(replySurface(s.el)!, " and typed here"); });
    await press(sendButton(s), "Send");
    await waitFor(() => replies(s).length === 2, "the words kept as a new draft", 200);
    const mine = replies(s).find((d) => d.id !== "d1")!;
    expect({ refused: sends(s).map((m) => [m.draftId, m.ifContentRevision]), theirs: s.store.get<EngineDraft>("draft", "d1")?.body })
      .toEqual({ refused: [["d1", "rev-d1"]], theirs: OTHER });
    await rounds(10);
    // The reply that was not sent is a message of the thread, which says the draft changed elsewhere: its Edit
    // puts the words back in their editor, where Send is pressed again.
    await press(waitingEdit(s.el), "Edit on the reply that was not sent");
    await waitFor(() => replySurface(s.el) != null, "the reply editor again");
    await press(sendButton(s), "Send again");
    await rounds(40);
    expect(sends(s).slice(1).map((m) => [m.draftId, m.ifContentRevision === s.versions.get(mine.id) || m.ifContentRevision === undefined]))
      .toEqual([[mine.id, true]]);
    expect(s.store.get<EngineDraft>("draft", "d1")?.body).toBe(OTHER);
  }, 60_000);

  it("a save queued offline and refused on reconnect, then more typing: two drafts, never three", async () => {
    const s = await openD1();
    s.offline.on = true;
    await act(async () => { typeInto(replySurface(s.el)!, " typed offline"); });
    await rounds(120);
    await s.editElsewhere("d1", { body: OTHER });
    s.offline.on = false;
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await act(async () => { await s.engine.flushPending().catch(() => undefined); });
    await act(async () => { await s.engine.syncOnce().catch(() => undefined); });
    await rounds(40);
    await act(async () => { typeInto(replySurface(s.el)!, " and more"); });
    await rounds(160);
    const rows = replies(s);
    expect({ count: rows.length, theirs: s.store.get<EngineDraft>("draft", "d1")?.body, mine: rows.some((d) => d.id !== "d1" && d.body?.includes("and more")) })
      .toEqual({ count: 2, theirs: OTHER, mine: true });
  }, 90_000);

  it("a second conflict after the draft was opened again never writes over the words the first one kept", async () => {
    const s = await openD1();
    s.offline.on = true;
    await act(async () => { typeInto(replySurface(s.el)!, " typed first"); });
    await rounds(120);
    await s.editElsewhere("d1", { body: "Theirs, first" });
    s.offline.on = false;
    await act(async () => { window.dispatchEvent(new Event("online")); await s.engine.flushPending().catch(() => undefined); });
    await act(async () => { await s.engine.syncOnce().catch(() => undefined); });
    await waitFor(() => replies(s).some((d) => d.id !== "d1" && d.body?.includes("typed first")), "the first conflict's words kept", 200);
    const first = replies(s).find((d) => d.id !== "d1")!.body;
    await navigate("#/drafts");
    await openListedDraft(s, "d1");
    await waitFor(() => (replySurface(s.el)?.textContent ?? "").includes("Theirs, first"), "their words in the editor", 120);
    await act(async () => { typeInto(replySurface(s.el)!, " and mine"); });
    await rounds(160);
    await s.editElsewhere("d1", { body: "Theirs, again" });
    await act(async () => { await s.engine.syncOnce().catch(() => undefined); });
    await rounds(20);
    await act(async () => { typeInto(replySurface(s.el)!, " and more"); });
    await rounds(200);
    expect({ first: replies(s).some((d) => d.body === first), count: replies(s).length }).toEqual({ first: true, count: 3 });
  }, 90_000);

  it("its own saves never fork (the control)", async () => {
    const s = await openD1();
    await act(async () => { typeInto(replySurface(s.el)!, " first"); });
    await waitFor(() => saves(s).length === 1, "the first save", 200);
    await rounds(10);
    await act(async () => { typeInto(replySurface(s.el)!, " second"); });
    await waitFor(() => saves(s).length === 2, "the second save", 200);
    await rounds(20);
    expect({ rows: replies(s).map((d) => d.id), stated: saves(s).every((m) => m.draftId === "d1" && m.ifContentRevision !== undefined), says: said().includes(messages.reply.changedElsewhere.replace(/\.$/, "")) })
      .toEqual({ rows: ["d1"], stated: true, says: false });
  }, 60_000);

  it("a reload over a row changed while the tab was closed opens their words, and its next save goes through", async () => {
    const first = await openD1();
    await act(async () => { typeInto(replySurface(first.el)!, " from yesterday"); });
    await waitFor(() => saves(first).length === 1, "the save", 200);
    await unmountAll();
    stubDom();
    const moved = { ...replyDraft("d1", "m1", OTHER), contentRevision: "rev-theirs", updatedAt: "2026-09-27T08:55:00.000Z" } as EngineDraft;
    const s = await openD1([moved]);
    expect(replySurface(s.el)!.textContent).toContain(OTHER);
    await act(async () => { typeInto(replySurface(s.el)!, " and today"); });
    await waitFor(() => saves(s).length === 1, "the save", 200);
    await rounds(20);
    expect({ stated: saves(s)[0]!.ifContentRevision, rows: replies(s).map((d) => d.id), says: said().includes(messages.reply.changedElsewhere.replace(/\.$/, "")) })
      .toEqual({ stated: "rev-theirs", rows: ["d1"], says: false });
  }, 60_000);

  it("Restart over their version keeps the words as a new draft before it restarts", async () => {
    const s = await openD1();
    await changedThere(s);
    await act(async () => { typeInto(replySurface(s.el)!, " and typed here"); });
    const restarted = await pressRestart(s, () => ({
      theirs: s.store.get<EngineDraft>("draft", "d1")?.body, mine: replies(s).some((d) => d.id !== "d1" && d.body?.includes("typed here")),
    }));
    expect(await restarted(), "the restart went before the words were kept").toEqual({ theirs: OTHER, mine: true });
  }, 60_000);
});

describe("an inline forward's draft changed on another device", () => {
  const TO = "colleague@example.net";
  const [PART_A, PART_B] = FORWARD_PARTS.map((p) => p.id);
  const forwards = (s: DraftShell): EngineDraft[] =>
    s.store.list<EngineDraft>("draft").filter((d) => d.status === "draft" && d.forwardOfMessageId === "m1");
  const saves = (s: DraftShell) => s.sent.filter((m) => m.kind === "draft_save") as Array<Extract<EngineMutation, { kind: "draft_save" }>>;
  const sends = (s: DraftShell) => s.sent.filter((m) => m.kind === "mail_send") as Array<Extract<EngineMutation, { kind: "mail_send" }>>;
  /* Keep the forward's reports even if they expire before the server answers. */
  let ear: ReturnType<typeof writing.listen> | null = null;
  afterEach(() => { ear?.stop(); ear = null; });
  const said = (): string => (ear?.sayings() ?? [writing.reportSays()]).join(" | ");
  /** The forward's row on the account, then another device's write of it, seen here. */
  async function forwardChangedThere(): Promise<{ s: DraftShell; row: string }> {
    const s = await mountShell("#/ohbox", [message("m1", { hasAttachments: true, attachmentCount: 3 } as never)], [], { versions: true, parts: true });
    ear = writing.listen();
    await writing.fillForward(s, TO, "Have a look");
    await waitFor(() => forwards(s).length === 1, "the forward's row", 200);
    const row = forwards(s)[0]!.id;
    await s.editElsewhere(row, { body: "Written on the other device." });
    await act(async () => { await s.engine.syncOnce().catch(() => undefined); });
    await waitFor(() => s.store.get<EngineDraft>("draft", row)?.body === "Written on the other device.", "their write here");
    return { s, row };
  }

  it("a save over it keeps their version, and the words go to a new forward row, said once", async () => {
    const { s, row } = await forwardChangedThere();
    await act(async () => { typeInto(writing.forwardText(s.el)!, " and the budget"); });
    await waitFor(() => forwards(s).length === 2, "the words kept as a new forward draft", 200);
    const mine = forwards(s).find((d) => d.id !== row)!;
    expect({
      theirs: s.store.get<EngineDraft>("draft", row)?.body, creates: saves(s).filter((m) => m.draftId === null).length,
      mine: [mine.inReplyToMessageId ?? null, mine.forwardParts, mine.to.map((a) => a.address), mine.body?.includes("and the budget")],
      said: said().split(messages.reply.forwardChangedElsewhere.replace(/\.$/, "")).length - 1,
    }).toEqual({ theirs: "Written on the other device.", creates: 2, mine: [null, [PART_A, PART_B], [TO], true], said: 1 });
  }, 60_000);

  it("Send over it is refused with the base stated, and the words go to a new forward row", async () => {
    const { s, row } = await forwardChangedThere();
    await press(writing.actionIn(s.el, "Send"), "Send");
    await waitFor(() => forwards(s).length === 2, "the words kept as a new forward draft", 200);
    const mine = forwards(s).find((d) => d.id !== row)!;
    expect({
      refused: sends(s).map((m) => [m.draftId, m.ifContentRevision !== undefined && m.ifContentRevision !== s.versions.get(row)]),
      theirs: s.store.get<EngineDraft>("draft", row)?.body, mine: [mine.forwardOfMessageId, mine.forwardParts],
    }).toEqual({ refused: [[row, true]], theirs: "Written on the other device.", mine: ["m1", [PART_A, PART_B]] });
  }, 60_000);
});

/**
 * A SAVED ACCOUNT DRAFT KEEPS THE PEOPLE IT WAS WRITTEN TO: its words stand for the audience
 * they were saved with, whatever the letter names after the draft opened. A Reply-To the server
 * answers late moves the head and the send of an empty, freshly opened reply — a proposal — and
 * of nothing else.
 */
describe("a saved account draft keeps the people it was written to", () => {
  const COLLEAGUE = "colleague@example.invalid";
  const COLLEAGUE_NAME = "The colleague";
  const head = (s: DraftShell): string =>
    openRegion(s.el)?.querySelector<HTMLElement>("[data-line='folded']")?.textContent ?? "";

  it("a Reply-To the letter names after the draft opened does not carry its words to the visitor", async () => {
    const visitor = { name: "The visitor", address: "visitor@example.invalid" };
    const s = await mountShell("#/drafts", [message("m1")], [replyDraft("d1", "m1", DRAFT_TEXT)], {
      secondMailbox: true,
    });
    await openListedDraft(s, "d1");
    await waitFor(() => (replySurface(s.el)?.textContent ?? "").includes(DRAFT_TEXT), "the draft's words");
    expect(head(s), "the draft opens addressed to its colleague").toContain(COLLEAGUE_NAME);
    // The letter later names an outside Reply-To. The draft's words stand, untouched.
    s.remote.push({
      type: "message", op: "update", id: "m1", seq: 0, updatedAt: NOW.toISOString(),
      entity: { ...message("m1"), updatedAt: NOW.toISOString(), replyTo: [visitor] },
    } as unknown as SyncChange);
    await act(async () => { await s.engine.syncOnce().catch(() => undefined); });
    await waitFor(
      () => s.store.get<EngineMessage>("message", "m1")?.replyTo?.[0]?.address === visitor.address,
      "the reply-to on the letter",
    );
    // The head still names the colleague: the saved words keep their people.
    expect(head(s), "the letter's late Reply-To moved the saved draft's head").toContain(COLLEAGUE_NAME);
    expect(head(s)).not.toContain("visitor");
    await press(writing.actionIn(s.el, "Send"), "Send");
    await waitFor(() => s.sent.some((m) => m.kind === "mail_send"), "the send on the wire");
    const [send] = s.sent.filter((m) => m.kind === "mail_send") as Array<Extract<EngineMutation, { kind: "mail_send" }>>;
    expect(send!.to?.map((a) => a.address)).toEqual([COLLEAGUE]);
    expect(send!.cc).toBeUndefined();
    expect(send!.bcc).toBeUndefined();
    expect(send!.body).toContain(DRAFT_TEXT);
    expect(send!.draftId ?? null).toBe("d1");
    expect(s.sent.filter((m) => m.kind === "draft_save"), "an intervening save reached the adapter").toEqual([]);
    // The account row still names the colleague.
    expect(s.store.get<EngineDraft>("draft", "d1")?.to?.map((a) => a.address)).toEqual([COLLEAGUE]);
  }, 30_000);
});

describe("switching between Reply and Reply all after words are written", () => {
  const COLLEAGUE = "colleague@example.invalid";
  const COLLEAGUE_NAME = "The colleague";
  const FRIEND = { name: "The friend", address: "friend@example.invalid" };
  const VISITOR = { name: "The visitor", address: "visitor@example.invalid" };
  const letter = (): EngineMessage => message("m1", { cc: [FRIEND] });
  const headLines = (s: DraftShell): string =>
    [...(openRegion(s.el)?.querySelectorAll<HTMLElement>("[data-line='folded']") ?? [])]
      .map((n) => n.textContent ?? "")
      .join(" ");
  const blurEditor = async (): Promise<void> => {
    await act(async () => { (document.activeElement as HTMLElement | null)?.blur(); });
  };
  /** The letter later names an outside Reply-To — the late answer that must not move a written audience. */
  async function nameVisitor(s: DraftShell): Promise<void> {
    s.remote.push({
      type: "message", op: "update", id: "m1", seq: 0, updatedAt: NOW.toISOString(),
      entity: { ...letter(), updatedAt: NOW.toISOString(), replyTo: [VISITOR] },
    } as unknown as SyncChange);
    await act(async () => { await s.engine.syncOnce().catch(() => undefined); });
    await waitFor(
      () => s.store.get<EngineMessage>("message", "m1")?.replyTo?.[0]?.address === VISITOR.address,
      "the reply-to on the letter",
    );
  }
  async function lastSend(s: DraftShell): Promise<Extract<EngineMutation, { kind: "mail_send" }>> {
    await press(writing.actionIn(s.el, "Send"), "Send");
    await waitFor(() => s.sent.some((m) => m.kind === "mail_send"), "the send on the wire");
    const [send] = s.sent.filter((m) => m.kind === "mail_send") as Array<Extract<EngineMutation, { kind: "mail_send" }>>;
    return send!;
  }

  it("Reply, words, then Reply all: the colleague stays in To and the friend in Cc when the letter names its Reply-To late", async () => {
    const s = await mountShell("#/ohbox", [letter()]);
    await writing.openReplyOn(s);
    await act(async () => { typeInto(replySurface(s.el)!, "Just the two of us then."); });
    await blurEditor();
    await writing.key("r", { shiftKey: true });
    await waitFor(() => headLines(s).includes(FRIEND.name), "the friend on the head after the switch");
    await nameVisitor(s);
    // The audience was worked out at the switch, from the parent as it then was, and kept.
    expect(headLines(s), "the late Reply-To moved the switched audience's head").toContain(COLLEAGUE_NAME);
    expect(headLines(s)).toContain(FRIEND.name);
    expect(headLines(s)).not.toContain("visitor");
    const send = await lastSend(s);
    expect(send.to?.map((a) => a.address)).toEqual([COLLEAGUE]);
    expect(send.cc?.map((a) => a.address)).toEqual([FRIEND.address]);
    expect(send.bcc).toBeUndefined();
    expect(send.body).toContain("Just the two of us then.");
  }, 30_000);

  it("Reply all, words, then Reply: the colleague stays in To and the friend drops when the letter names its Reply-To late", async () => {
    const s = await mountShell("#/ohbox", [letter()]);
    await waitFor(() => writing.messageRow(s.el, "m1") != null, "the row");
    await press(writing.messageRow(s.el, "m1"), "the row");
    await writing.key("r", { shiftKey: true });
    await waitFor(() => writing.replyText(s.el) != null, "the reply-all editor");
    await act(async () => { typeInto(replySurface(s.el)!, "All of us then."); });
    await blurEditor();
    await writing.key("r");
    await waitFor(() => headLines(s).includes(COLLEAGUE_NAME), "the narrowed head after the switch");
    await nameVisitor(s);
    expect(headLines(s), "the late Reply-To moved the narrowed audience's head").toContain(COLLEAGUE_NAME);
    expect(headLines(s)).not.toContain(FRIEND.name);
    expect(headLines(s)).not.toContain("visitor");
    const send = await lastSend(s);
    expect(send.to?.map((a) => a.address)).toEqual([COLLEAGUE]);
    expect(send.cc).toBeUndefined();
    expect(send.bcc).toBeUndefined();
    expect(send.body).toContain("All of us then.");
  }, 30_000);

  it("the control: switching before anything is written leaves the proposal live, and the first word carries it", async () => {
    const s = await mountShell("#/ohbox", [letter()]);
    await writing.openReplyOn(s);
    await blurEditor();
    await writing.key("r", { shiftKey: true });
    await waitFor(() => headLines(s).includes(FRIEND.name), "the reply-all proposal before any word");
    await act(async () => { typeInto(replySurface(s.el)!, "All of us then."); });
    await nameVisitor(s);
    expect(headLines(s)).toContain(COLLEAGUE_NAME);
    expect(headLines(s)).toContain(FRIEND.name);
    expect(headLines(s)).not.toContain("visitor");
    const send = await lastSend(s);
    expect(send.to?.map((a) => a.address)).toEqual([COLLEAGUE]);
    expect(send.cc?.map((a) => a.address)).toEqual([FRIEND.address]);
    expect(send.bcc).toBeUndefined();
    expect(send.body).toContain("All of us then.");
  }, 30_000);
});

describe("a window writes the envelope of the words it stored", () => {
  const COLLEAGUE = { name: "The colleague", address: "colleague@example.invalid" };
  const FRIEND = { name: "The friend", address: "friend@example.invalid" };
  const THIRD = "third@example.invalid";
  const A_WORDS = "The words tab A typed";
  const B_WORDS = "B's different private words";
  const lane = "m1";
  /** B's plain colleague-only envelope, the shape a save writes. */
  const bEnvelope = (subject: string) => ({
    mailboxId: "mb1", subject, to: [COLLEAGUE], cc: [], bcc: [],
  });
  const headLines = (s: DraftShell): string =>
    [...(openRegion(s.el)?.querySelectorAll<HTMLElement>("[data-line='folded']") ?? [])]
      .map((n) => n.textContent ?? "")
      .join(" ");
  const blurEditor = async (): Promise<void> => {
    await act(async () => { (document.activeElement as HTMLElement | null)?.blur(); });
  };

  it("another window's words own the envelope: the switch leaves the pair alone, and the restore sends B's words to B's people", async () => {
    const s = await mountShell("#/ohbox", [message("m1", { cc: [FRIEND] })]);
    await writing.openReplyOn(s);
    await act(async () => { typeInto(replySurface(s.el)!, A_WORDS); });
    // Tab B writes different words and a plain colleague-only envelope into the same lane.
    writeReplyDraft(lane, { text: B_WORDS, html: "" }, storageOwner());
    writeReplyMeta(lane, { envelope: bEnvelope("Subject m1") }, storageOwner());
    await blurEditor();
    await writing.key("r", { shiftKey: true });
    // The two local keys, snapshotted immediately: B's pair stands, and no account save has happened.
    expect(readReplyDraft(lane, storageOwner()).text, "B's words are the stored ones").toContain(B_WORDS);
    expect(
      readReplyMeta(lane, storageOwner()).envelope?.cc,
      "the switch wrote this window's envelope over the stored words' own",
    ).toEqual([]);
    expect(s.sent.filter((m) => m.kind === "draft_save"), "an account save happened").toEqual([]);
    await unmountAll();
    stubDom();
    // The pair restored into a fresh shell: R opens B's words under B's envelope, and Send copies
    // B's words to B's people — not to the friend this window's switch added.
    const s2 = await mountShell("#/ohbox", [message("m1", { cc: [FRIEND] })]);
    await writing.openReplyOn(s2);
    await waitFor(() => (replySurface(s2.el)?.textContent ?? "").includes(B_WORDS), "B's words in the editor");
    await waitFor(() => headLines(s2).includes(COLLEAGUE.name), "the restored head");
    expect(headLines(s2), "the restored head took the other window's envelope").not.toContain(FRIEND.name);
    await press(writing.actionIn(s2.el, "Send"), "Send");
    await waitFor(() => s2.sent.some((m) => m.kind === "mail_send"), "the send on the wire");
    const [send] = s2.sent.filter((m) => m.kind === "mail_send") as Array<Extract<EngineMutation, { kind: "mail_send" }>>;
    expect(send!.to?.map((a) => a.address)).toEqual([COLLEAGUE.address]);
    expect(send!.cc).toBeUndefined();
    expect(send!.bcc).toBeUndefined();
    expect(send!.body).toContain(B_WORDS);
  }, 30_000);

  it("a manual recipient edit does not write the envelope over another window's words either", async () => {
    const s = await mountShell("#/ohbox", [message("m1", { cc: [FRIEND] })]);
    await writing.openReplyOn(s);
    await act(async () => { typeInto(replySurface(s.el)!, A_WORDS); });
    writeReplyDraft(lane, { text: B_WORDS, html: "" }, storageOwner());
    writeReplyMeta(lane, { envelope: bEnvelope("Subject m1") }, storageOwner());
    // The edit opens the head's rows and adds a Cc recipient: no mode switch, the same key moves.
    const change = [...(openRegion(s.el)?.querySelectorAll<HTMLButtonElement>("button") ?? [])]
      .find((b) => b.getAttribute("aria-label") === "Change recipients");
    expect(change, "the head's Change recipients press").toBeDefined();
    await act(async () => { change!.click(); });
    const ccInput = openRegion(s.el)?.querySelector<HTMLInputElement>(
      '[role="group"][aria-label="Cc"] input[aria-label="Cc"]',
    );
    expect(ccInput, "the Cc row once the head is open").not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(ccInput!, THIRD);
      ccInput!.setSelectionRange(THIRD.length, THIRD.length);
      ccInput!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      ccInput!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(
      readReplyMeta(lane, storageOwner()).envelope?.cc,
      "the manual edit wrote this window's envelope over the stored words' own",
    ).toEqual([]);
    expect(readReplyDraft(lane, storageOwner()).text, "B's words are the stored ones").toContain(B_WORDS);
  }, 30_000);

  it("the control: another window's words for a different parent leave m1's own envelope to its own switch", async () => {
    const s = await mountShell("#/ohbox", [message("m1", { cc: [FRIEND] })]);
    await writing.openReplyOn(s);
    await act(async () => { typeInto(replySurface(s.el)!, A_WORDS); });
    // Tab B writes its pair for a different letter's lane: m1's keys stay this window's own.
    writeReplyDraft("m2", { text: B_WORDS, html: "" }, storageOwner());
    writeReplyMeta("m2", { envelope: bEnvelope("Subject m2") }, storageOwner());
    await blurEditor();
    await writing.key("r", { shiftKey: true });
    expect(readReplyDraft(lane, storageOwner()).text).toContain(A_WORDS);
    expect(readReplyMeta(lane, storageOwner()).envelope?.cc?.map((a) => a.address)).toEqual([FRIEND.address]);
    expect(readReplyMeta("m2", storageOwner()).envelope?.cc, "m2 keeps the envelope B wrote").toEqual([]);
  }, 30_000);
});

describe("who stands in the head when Send is pressed gets the letter", () => {
  const author = message("m1").from;
  const friend = { name: "Friend", address: "friend@example.invalid" };
  const visitor = { name: "Visitor", address: "visitor@example.invalid" };
  const parent = message("m1", { cc: [friend] });

  it.each(["a saved draft", "a typed reply", "a reply after two switches"])("%s, though the letter's sender changes right after", async (which) => {
    const saved = which === "a saved draft";
    const s = await mountShell(saved ? "#/drafts" : "#/ohbox", [parent], saved ? [replyDraft("d1", "m1", DRAFT_TEXT)] : [], { secondMailbox: true });
    if (saved) await openListedDraft(s, "d1");
    else await writing.openReplyOn(s);
    await waitFor(() => replySurface(s.el) !== null, "the reply editor");
    if (!saved) await act(async () => { typeInto(replySurface(s.el)!, DRAFT_TEXT); });
    if (which === "a reply after two switches")
      for (const shiftKey of [true, false]) {
        await act(async () => { (document.activeElement as HTMLElement | null)?.blur(); });
        await writing.key("r", { shiftKey });
      }
    const head = openRegion(s.el)!.querySelector("[data-line=folded]")!.textContent;
    expect(head).toContain(author.name);

    s.remote.push({ type: "message", op: "update", id: "m1", seq: 0, updatedAt: NOW.toISOString(), entity: { ...parent, updatedAt: NOW.toISOString(), from: visitor } } as SyncChange);
    const mails = () => s.sent.filter((m) => m.kind === "mail_send") as Array<EngineMutation & { kind: "mail_send" }>;
    await act(async () => {
      writing.actionIn(s.el, "Send")!.click();
      await s.engine.syncOnce();
      expect(s.store.get<EngineMessage>("message", "m1")!.from.address).toBe(visitor.address);
      expect(mails(), "nothing has left before the sender changed").toEqual([]);
    });
    await waitFor(() => mails().length > 0, "the letter");
    const people = (list: ReadonlyArray<{ address: string }> | undefined) => (list ?? []).map((p) => p.address);
    expect([people(mails()[0]!.to), people(mails()[0]!.cc), people(mails()[0]!.bcc)]).toEqual([[author.address], [], []]);
  }, 30_000);
});
