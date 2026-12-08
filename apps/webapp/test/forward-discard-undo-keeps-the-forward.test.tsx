/** @vitest-environment jsdom */
/**
 * UNDO PUTS A DISCARDED FORWARD BACK AS IT STOOD. A forward with a recipient, a note and one of the
 * original's files removed was discarded; Undo brought the note back, but the reopened forward
 * started from its defaults: an empty To line and every file of the original, the removed one
 * included. Undo now reopens it with the same recipient and the same files.
 */
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { IndexedDbMirrorStore, OhmailEngine } from "@ohmail/client-engine";
import type { EngineDraft, EngineMutation } from "@ohmail/wire";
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

it.each([false, true])(
  "recovers the unfinished recipient and filename after offline Undo replay (headless=%s)",
  async (headless) => {
    const { screen, within } = await import("@testing-library/react");
    const { attach } = await import("./_handoff-steps.js");
    const { DraftServer, NOW, openForward, storeWith, typeForwardTo } = await import("./_draft-shell.js");
    const server = new DraftServer();
    const db = { owner: OWNER, factory: new IDBFactory() };
    const note = "Please carry the supplies to the front desk.";
    const unfinished = "morgan";
    const filename = "supplies.txt";
    const store = new IndexedDbMirrorStore(db);
    onTestFinished(() => store.close());
    const letters = [message("m1")];
    await storeWith(letters, [], store);
    const first = await mountShell("#/ohbox", letters, [], { server, store, parts: true });
    await fillForward(first, TO, note);
    await typeForwardTo(first, unfinished);
    await attach(forwardDock(first.el)!, filename);
    await waitFor(() => dockButton("Remove " + filename) !== null, "picked attachment");
    const recipient = within(forwardDock(first.el)!).getByRole<HTMLInputElement>("combobox", { name: "To" });
    expect(recipient.value).toBe(unfinished);
    expect(server.rows.size, "the original create has not yet reached the server").toBe(0);

    await press(dockButton("Discard"), "discard forward");
    await waitFor(() => !forwardDock(first.el), "discard closed editor");
    await openForward(first);
    await waitFor(() => forwardDock(first.el) !== null, "reopened empty forward");
    first.offline.on = true;
    await press(reportUndo(), "Undo offline");
    await waitFor(
      () =>
        first.engine
          .pendingMutations()
          .some(({ mutation }) => mutation.kind === "draft_save" && mutation.draftId === null),
      "persisted offline create",
      260,
    );
    // Undo keeps a separate copy when another forward is already open. Verify the queued
    // create, then inspect that copy after the original callback is gone.
    const queued = first.engine
      .pendingMutations()
      .find(({ mutation }) => mutation.kind === "draft_save" && mutation.draftId === null);
    expect(queued?.mutation).toMatchObject({ body: note });
    await unmountAll();
    store.close();
    resetComposerForTest();
    const reopened = new IndexedDbMirrorStore(db);
    onTestFinished(() => reopened.close());
    await reopened.load();
    let mountedDrafts: HTMLElement | undefined;
    if (headless) {
      const replay = new OhmailEngine({
        store: reopened,
        now: () => NOW,
        adapter: {
          mutate: async (mutation: EngineMutation) => server.answer(mutation),
        } as never,
      });
      await replay.hydrate();
      expect(replay.pendingMutations().map(({ key }) => key)).toContain(queued?.key);
      await replay.flushPending();
    } else {
      const after = await mountShell("#/drafts", letters, [], { server, store: reopened, parts: true });
      mountedDrafts = after.el;
      await act(async () => {
        await after.engine.flushPending();
      });
    }
    await waitFor(() => server.rows.size === 1, "replayed draft", 250);
    const [row] = server.rows.values();
    expect(row?.body).toContain(note);
    const selector = `[role=option][data-id="${row!.id}"]`;
    const liveDrafts = mountedDrafts;
    if (liveDrafts) await waitFor(() => liveDrafts.querySelector(selector) !== null, "replayed row in mounted Drafts");
    await unmountAll();
    reopened.close();
    resetComposerForTest();
    const saved = new IndexedDbMirrorStore(db);
    onTestFinished(() => saved.close());
    await saved.load();
    const restarted = await mountShell("#/drafts", letters, [], {
      server,
      store: saved,
      parts: true,
      ...(headless && {
        prepareEngine: (engine) => {
          engine.draftCreatedBy = async () => new Promise(() => undefined);
        },
      }),
    });
    const option = () => restarted.el.querySelector<HTMLElement>(selector);
    await waitFor(() => option() !== null, "saved row after another restart");
    await press(option(), "replayed draft");
    const editor = within(await screen.findByRole("region", { name: "New message" }));
    const body = await editor.findByRole("textbox", { name: "Message" });
    expect(body.textContent).toContain(note);
    expect
      .soft(
        editor.getByRole<HTMLInputElement>("combobox", { name: "To" }).value,
        "unfinished recipient after replay",
      )
      .toBe(unfinished);
    expect(
      editor.queryByText("Attach " + filename + " again before sending."),
      "missing attachment name after replay",
    ).toBeTruthy();
  },
  60_000,
);

it.each([false, true])(
  "a locally available draft opens while a different Undo receipt waits (phone=%s)",
  async (narrow) => {
    const { screen, waitFor: until } = await import("@testing-library/react");
    const { replyMetaKey, writeReplyMeta } = await import("@ohmail/app-logic/writing/mail-send");
    const { replyDraft, storeWith } = await import("./_draft-shell.js");
    stubDom({ narrow });
    const previousWidth = window.innerWidth;
    window.innerWidth = narrow ? 390 : 1440;
    const draft = {
      ...replyDraft("other-row", "missing-parent", "Already on this device"),
      inReplyToMessageId: null,
      subject: "Previously saved draft",
    };
    const disk = new IndexedDbMirrorStore({ owner: OWNER, factory: new IDBFactory() });
    await storeWith([], [draft], disk);
    let release!: () => void;
    const waiting = new Promise<null>((done) => {
      release = () => done(null);
    });
    const asked = vi.fn(() => waiting);
    const checked = vi.fn(async () => null);
    // This is the durable state left when a reload interrupts an offline Undo before its result can be bound.
    writeReplyMeta("undo-create:pending-receipt", { recipientText: { to: "partial" } }, OWNER);
    expect(window.localStorage.getItem(replyMetaKey("undo-create:pending-receipt", OWNER))).not.toBeNull();
    try {
      const s = await mountShell("#/drafts", [], [draft], {
        store: disk,
        prepareEngine: (engine) => {
          engine.draftCreatedBy = asked;
          engine.draftUndoCreateFor = checked;
        },
      });
      expect(asked).toHaveBeenCalledTimes(1);
      const row = s.el.querySelector<HTMLElement>('[role="option"][data-id="other-row"]');
      expect(row).not.toBeNull();
      await press(row, "open unrelated draft that is already on the device");
      const editor = () =>
        screen
          .queryAllByRole("textbox", { name: "Message" })
          .some((element) => element.textContent?.includes("Already on this device"));
      const openedWhileWaiting = editor();
      expect(checked).toHaveBeenCalledWith(draft.id, ["pending-receipt"]);
      await act(async () => {
        release();
      });
      await until(() => expect(editor()).toBe(true));
      expect(openedWhileWaiting, "a known local body must not wait for an unrelated create receipt").toBe(
        true,
      );
    } finally {
      release();
      await unmountAll();
      disk.close();
      window.innerWidth = previousWidth;
    }
  },
  45_000,
);

it("an older replay waits for its own receipt before opening with the unfinished recipient", async () => {
  const { screen, within, waitFor: until } = await import("@testing-library/react");
  const { readReplyMeta, writeReplyMeta } = await import("@ohmail/app-logic/writing/mail-send");
  const { replyDraft, storeWith } = await import("./_draft-shell.js");
  const row = {
    ...replyDraft("legacy-row", "no-parent", "Forward message note"),
    inReplyToMessageId: null,
    subject: "Forward replay",
    contentRevision: "recorded-revision",
  };
  const disk = new IndexedDbMirrorStore({ owner: OWNER, factory: new IDBFactory() });
  await storeWith([], [row], disk);
  const key = "legacy-create";
  // An Undo replay on the prior build had committed its draft row without retaining a local receipt.
  writeReplyMeta("undo-create:" + key, { recipientText: { to: "unfinished-person" } }, OWNER);
  let answer!: (receipt: { id: string; revision: string }) => void;
  const receipt = new Promise<{ id: string; revision: string }>((resolve) => { answer = resolve; });
  const asked = vi.fn(() => receipt);
  const checked = vi.fn(() => receipt.then(({ revision }) => ({ key, revision })));
  try {
    const s = await mountShell("#/drafts", [], [row], {
      store: disk,
      prepareEngine: (engine) => {
        engine.draftCreatedBy = asked;
        engine.draftUndoCreateFor = checked;
      },
    });
    await press(s.el.querySelector('[role="option"][data-id="legacy-row"]'), "open the forward's own row");
    expect(asked).toHaveBeenCalledTimes(1);
    expect(asked).toHaveBeenCalledWith(key);
    expect(checked).toHaveBeenCalledWith(row.id, [key]);
    expect(screen.queryByRole("region", { name: "New message" })).toBeNull();
    await act(async () => { answer({ id: row.id, revision: row.contentRevision }); });
    await until(() => expect(readReplyMeta("draft:" + row.id, OWNER).recipientText?.to).toBe("unfinished-person"));
    const editor = within(await screen.findByRole("region", { name: "New message" }));
    expect((await editor.findByRole("textbox", { name: "Message" })).textContent).toContain("Forward message note");
    expect(editor.getByRole<HTMLInputElement>("combobox", { name: "To" }).value).toBe("unfinished-person");
  } finally {
    await unmountAll();
    disk.close();
  }
}, 45_000);
