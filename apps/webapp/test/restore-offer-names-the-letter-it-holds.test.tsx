/** @vitest-environment jsdom */
import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import messages from "../messages/en.json";
import {
  COMPOSER_KEY, EMPTY_COMPOSE, composeSessionId, handOffComposer, resetComposerForTest, writeComposeDraft,
} from "@ohmail/app-logic/writing/compose";
import { resetStorageOwnerForTest, setStorageOwner } from "@ohmail/app-logic/storage/storage-owner";
import { claimSendLock } from "@ohmail/app-logic/writing/send-lock";
import { forgetUnsentWordsOf } from "../app/sign-out";
import { act, mountShell, press, stubDom, unmountAll, waitFor } from "./_draft-shell.js";
import { composeSubject, rounds, toasts } from "./_handoff-steps.js";

const OWNER = "offer-names-the-letter";
const FIRST = "Garden delivery";
const SECOND = "Window box";
/** A tab of this browser that closed with a letter half written, leaving it in its handoff slot. */
function closedTabWith(subject: string, id: string): void {
  resetComposerForTest();
  window.sessionStorage.setItem(COMPOSER_KEY, id);
  writeComposeDraft({ ...EMPTY_COMPOSE, subject, body: `Words about ${subject}.`, fromMailboxId: "mb1" }, OWNER);
  composeSessionId(OWNER);
  handOffComposer();
}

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

function freshTab(id = "reader") {
  resetComposerForTest();
  window.sessionStorage.setItem(COMPOSER_KEY, id);
}

async function blankWrite(shell: Awaited<ReturnType<typeof mountShell>>) {
  expect(toasts()).toBe("");
  expect(screen.queryByRole("button", {name: messages.compose.restoreDraft})).toBeNull();
  await press(screen.getAllByRole("button", { name: "Write" })[0]!, "Write");
  await waitFor(() => composeSubject(shell.el) === "", "a blank composer");
  expect(toasts()).toBe("");
}

describe("quiet recovery in Drafts", () => {
  it.each([false,true])("lists both letters by subject and opens each without a notice, no mailbox %s", async noMailbox => {
    closedTabWith(FIRST, "closed-one");
    closedTabWith(SECOND, "closed-two");
    freshTab();
    const shell = await mountShell("#/drafts", [], [], {noMailbox});
    await rounds(30);
    for (const subject of [FIRST, SECOND]) {
      expect((screen.queryByRole("button", {name: new RegExp(subject)})?.parentElement ?? null)).toBeTruthy();
    }
    if(noMailbox) expect(shell.el.textContent).toContain(messages.drafts.localOnly);
    else expect(shell.store.list("draft")).toHaveLength(2);
    await blankWrite(shell);
    for (const subject of [FIRST, SECOND]) {
      await press(screen.getByRole("button", {name: new RegExp(subject)}).parentElement!, subject);
      await waitFor(() => composeSubject(shell.el) === subject, "opens the named letter");
    }
  }, 90000);

  it("rechecks the incoming session when a send becomes held during opening", async () => {
    freshTab("left");
    writeComposeDraft({ ...EMPTY_COMPOSE, subject: FIRST }, OWNER);
    const session = composeSessionId(OWNER);
    if (!session) throw new Error("The closing editor has no session.");
    handOffComposer();
    freshTab();
    const shell = await mountShell("#/drafts", [], [], { noMailbox: true });
    await rounds(30);
    const row = screen.getByRole("button", { name: new RegExp(FIRST) }).parentElement!;
    await act(async () => {
      row.click();
      claimSendLock({
        v: 1, lane: "compose", key: "pending", at: Date.now(),
        draftId: null, subject: "compose:" + session, session, fp: "pending", unverified: true,
      }, () => false, OWNER);
    });
    await rounds(20);
    expect(composeSubject(shell.el)).toBeNull();
    expect(Object.values(localStorage).some(value => value.includes(FIRST))).toBe(true);
  }, 60000);

  it("distinguishes local letters by their body before opening or discarding", async () => {
    for (const [id, body] of [["first", FIRST], ["second", SECOND]] as const) {
      freshTab(id);
      writeComposeDraft({ ...EMPTY_COMPOSE, body }, OWNER);
      composeSessionId(OWNER);
      handOffComposer();
    }
    freshTab();
    const shell = await mountShell("#/drafts", [], [], { noMailbox: true });
    await rounds(30);
    const rows = [...shell.el.querySelectorAll(".dr-row")];
    expect(rows).toHaveLength(2);
    for (const text of [FIRST, SECOND]) {
      const matching = rows.filter(row => row.textContent?.includes(text));
      expect(matching).toHaveLength(1);
      expect(matching[0]?.textContent).toContain(messages.drafts.localOnly);
    }
  }, 60000);

  it("drops a recipient with only whitespace and a signature", async () => {
    writeComposeDraft({...EMPTY_COMPOSE, to: "Mila", body: "   ", sig: {kind:"edited", text:"Regards"}}, OWNER);
    handOffComposer();
    freshTab();
    const shell = await mountShell("#/drafts", [], []);
    await rounds(20);
    expect(Object.values(localStorage).some(v => v.includes("Mila"))).toBe(false);
    await blankWrite(shell);
    expect(shell.store.list("draft")).toHaveLength(0);
  }, 60000);

  it("leaves a live tab alone while filing a closed tab's letter", async () => {
    freshTab("still-open");
    writeComposeDraft({...EMPTY_COMPOSE, subject: SECOND}, OWNER);
    closedTabWith(FIRST,"closed");
    freshTab();
    const shell = await mountShell("#/drafts", [], []);
    await rounds(30);
    expect(screen.queryByRole("button", {name: new RegExp(SECOND)})).toBeNull();
    expect((screen.queryByRole("button", {name: new RegExp(FIRST)})?.parentElement ?? null)).toBeTruthy();
    await blankWrite(shell);
  }, 60000);

  it("reloads this tab's letter and quietly files the other one", async () => {
    closedTabWith(FIRST, "same");
    closedTabWith(SECOND, "other");
    freshTab("same");
    const shell = await mountShell("#/compose", [], []);
    await rounds(30);
    expect(composeSubject(shell.el)).toBe(FIRST);
    expect(toasts()).toBe("");
    expect((screen.queryByRole("button", {name: new RegExp(SECOND)})?.parentElement ?? null)).toBeTruthy();
  }, 60000);

  it.each([true, false])("keeps recovery separate across sign-out and sign-in with local sweep %s", async sweep => {
    closedTabWith(FIRST, "closed");
    if (sweep) forgetUnsentWordsOf(OWNER, () => true);
    expect(Object.values(localStorage).some(value => value.includes(FIRST))).toBe(!sweep);
    setStorageOwner(null);
    setStorageOwner("another");
    freshTab();
    const other = await mountShell("#/drafts", [], []);
    await rounds(20);
    expect(other.el.textContent).not.toContain(FIRST);
    await blankWrite(other);
    await unmountAll();
    setStorageOwner(OWNER);
    freshTab("back");
    stubDom();
    const back = await mountShell("#/drafts", [], []);
    await rounds(30);
    if (sweep) expect(back.el.textContent).not.toContain(FIRST);
    else expect((screen.queryByRole("button", {name: new RegExp(FIRST)})?.parentElement ?? null)).toBeTruthy();
    await blankWrite(back);
  }, 60000);
});
