/** @vitest-environment jsdom */
/**
 * A SENT LETTER LEAVES DRAFTS WHEN ITS SEND IS CONFIRMED, NOT WHEN SYNC CATCHES UP. The send route
 * answers with the delivered row and its version, and no change; the row's `sent` state reaches
 * this browser only on a later `/sync`, which on the Cloud can come late. Drafts kept listing the
 * sent letter in that gap, under a reload and a recipient added after the first save.
 * Sync is held here for the whole case, so only the send's own answer can take the row away.
 */
import { fireEvent, screen, within } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { IndexedDbMirrorStore, OUTBOX_TYPE } from "@ohmail/client-engine";
import messages from "../messages/en.json";
import { resetComposerForTest } from "@ohmail/app-logic/writing/compose";
import { AUTOSAVE_DELAY_MS } from "@ohmail/app-logic/writing/compose-autosave";
import { resetStorageOwnerForTest, setStorageOwner } from "@ohmail/app-logic/storage/storage-owner";
import { act, DraftServer, mountShell, press, stubDom, unmountAll, waitFor } from "./_draft-shell.js";
import { letter, navigate } from "./_handoff-steps.js";

const OWNER = "account-sent-leaves";
const SUBJECT = "Garden delivery";
const WORDS = "The seedlings are ready.";
const RECIPIENT = { name: "Ben", address: "ben@example.invalid" };

const form = async () => within(await screen.findByRole("region", { name: messages.write.letter }));
/** Drafts as a person reads it: the list, or its empty state. */
const listedInDrafts = async (): Promise<boolean> => {
  await navigate("#/drafts");
  await waitFor(() => screen.queryByRole("list", { name: messages.drafts.title }) !== null
    || document.querySelector(".drafts-empty") !== null, "Drafts");
  const list = screen.queryByRole("list", { name: messages.drafts.title });
  return list !== null && within(list).queryByRole("button", { name: new RegExp(SUBJECT) }) !== null;
};
const pause = async (ms: number): Promise<void> => {
  await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
};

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

describe("a sent letter leaves Drafts on the send's answer, with sync held", () => {
  it.each([0, 1, 2, 99])("a saved draft opened from Drafts (%s refused receipt writes)", async (refuseReceiptWrites) => {
    const server = new DraftServer([letter("saved-row", SUBJECT, WORDS, RECIPIENT)]);
    server.sentRowBySync = true;
    const db = { owner: OWNER, factory: new IDBFactory() };
    const store = new IndexedDbMirrorStore(db);
    onTestFinished(() => store.close());
    const commit = store.commitLocal.bind(store);
    let refused = 0;
    if (refuseReceiptWrites > 0) {
      store.commitLocal = async (puts, deletes) => {
        if (refused < refuseReceiptWrites && puts.some(({ type, entity }) => type === OUTBOX_TYPE
          && typeof entity === "object" && entity !== null && "draftDelivery" in entity)) {
          refused++;
          throw new Error("receipt write refused");
        }
        await commit(puts, deletes);
      };
    }
    await store.load();
    await store.applyChanges(server.log);
    const shell = await mountShell("#/drafts", [], [], { server, store, syncHeld: { on: true } });
    expect(await listedInDrafts(), "the saved letter in Drafts").toBe(true);
    const list = await screen.findByRole("list", { name: messages.drafts.title });
    await press(within(list).getByRole("button", { name: new RegExp(SUBJECT) }).parentElement!, "open the saved draft");
    shell.syncHeld.on = true;
    await press((await form()).getByRole("button", { name: messages.write.send }), "Send");
    await waitFor(() => server.rows.get("saved-row")?.status === "sent", "the row sent on the server");
    await pause(50);
    expect(shell.store.get<{ status: string }>("draft", "saved-row")?.status, "sync has not told this mirror").toBe("draft");
    expect(await listedInDrafts(), "the sent letter still listed in Drafts").toBe(false);

    expect(refused).toBeLessThanOrEqual(Math.min(refuseReceiptWrites, 4));
    await unmountAll();
    store.close();
    resetComposerForTest();
    const reopened = new IndexedDbMirrorStore(db);
    onTestFinished(() => reopened.close());
    await reopened.load();
    expect(reopened.get<{ status: string }>("draft", "saved-row")?.status).toBe("draft");
    await mountShell("#/drafts", [], [], { server, store: reopened, syncHeld: { on: true } });
    expect(await listedInDrafts(), "the sent letter stays out of Drafts after reloading").toBe(false);
  }, 30_000);

  it("a new letter saved before its recipient was added, after a reload", async () => {
    const server = new DraftServer();
    server.sentRowBySync = true;
    let shell = await mountShell("#/compose", [], [], { server });
    const editor = await form();
    const body = editor.getByRole("textbox", { name: messages.write.text }) as HTMLElement & { editor: Editor };
    await act(async () => {
      fireEvent.change(editor.getByRole("textbox", { name: messages.write.subject }), { target: { value: SUBJECT } });
      body.editor.commands.insertContent(WORDS);
    });
    await pause(AUTOSAVE_DELAY_MS + 200);
    await waitFor(() => [...server.rows.values()].some((row) => row.subject === SUBJECT), "the first save on the server");

    // The reload: the same tab, its storage kept, a fresh page over the server's rows.
    await unmountAll();
    resetComposerForTest();
    stubDom();
    shell = await mountShell("#/compose", [], [], { server });
    const again = await form();
    await waitFor(() => (again.getByRole("textbox", { name: messages.write.subject }) as HTMLTextAreaElement).value === SUBJECT,
      "the letter back after the reload");
    shell.syncHeld.on = true;
    await act(async () => {
      fireEvent.change(again.getByRole("combobox", { name: messages.write.to }), { target: { value: RECIPIENT.address } });
    });
    await press(again.getByRole("button", { name: messages.write.send }), "Send");
    await waitFor(() => [...server.rows.values()].some((row) => row.status === "sent"), "the row sent on the server");
    await pause(50);
    expect([...server.rows.values()].map((row) => row.status), "one row, sent").toEqual(["sent"]);
    expect(await listedInDrafts(), "the sent letter still listed in Drafts").toBe(false);
  }, 30_000);
});

it("retires a local delivery receipt when sync confirms the sent draft", async () => {
  const server = new DraftServer([letter("saved-row", SUBJECT, WORDS, RECIPIENT)]);
  server.sentRowBySync = true;
  const db = { owner: OWNER, factory: new IDBFactory() };
  const store = new IndexedDbMirrorStore(db);
  onTestFinished(() => store.close());
  await store.load();
  await store.applyChanges(server.log);
  const shell = await mountShell("#/drafts", [], [], { server, store, syncHeld: { on: true } });
  const list = await screen.findByRole("list", { name: messages.drafts.title });
  await press(within(list).getByRole("button", { name: new RegExp(SUBJECT) }).parentElement!, "open the saved draft");
  await press((await form()).getByRole("button", { name: messages.write.send }), "Send");
  await waitFor(() => server.rows.get("saved-row")?.status === "sent", "the row sent on the server");
  expect(await listedInDrafts()).toBe(false);
  expect(store.get<{ status: string }>("draft", "saved-row")?.status).toBe("draft");
  shell.syncHeld.on = false;
  await act(async () => {
    await shell.engine.syncOnce();
    await shell.engine.syncOnce();
  });
  expect(store.get<{ status: string }>("draft", "saved-row")?.status).toBe("sent");
  await unmountAll();
  store.close();
  const reopened = new IndexedDbMirrorStore(db);
  onTestFinished(() => reopened.close());
  await reopened.load();
  expect(reopened.entries("draft_delivery")).toHaveLength(0);
  expect(reopened.list<{ draftDelivery?: unknown }>(OUTBOX_TYPE).filter((entry) => entry.draftDelivery)).toHaveLength(0);
}, 30_000);
