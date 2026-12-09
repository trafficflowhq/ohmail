/** @vitest-environment jsdom */
/**
 * THE RECOVERY OFFER NAMES THE LETTER IT OFFERS. Two tabs of this browser closed with a letter half
 * written: one held "Garden delivery", the other "Window box". Each fresh Ohbox is then offered one of
 * them with Restore draft, and the sentence beside the press has to say which letter that press opens —
 * otherwise every tab shows the same offer and the person cannot tell what they are taking back. The
 * offer then opens exactly the letter it named, and the next fresh tab names the other closed tab's.
 */
import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import messages from "../messages/en.json";
import {
  COMPOSER_KEY, EMPTY_COMPOSE, composeSessionId, handOffComposer, resetComposerForTest, writeComposeDraft,
} from "@ohmail/app-logic/writing/compose";
import { resetStorageOwnerForTest, setStorageOwner } from "@ohmail/app-logic/storage/storage-owner";
import { mountShell, press, stubDom, unmountAll, waitFor } from "./_draft-shell.js";
import { composeSubject, toasts } from "./_handoff-steps.js";

const OWNER = "offer-names-the-letter";
const FIRST = "Garden delivery";
const SECOND = "Window box";

/** The subject the standing offer names, as its sentence writes it. */
const namedLetter = (offer: string): string => offer.match(/“([^”]+)”/)?.[1] ?? "";

/** A tab of this browser that closed with a letter half written, leaving it in its handoff slot. */
function closedTabWith(subject: string, id: string): void {
  window.sessionStorage.setItem(COMPOSER_KEY, id);
  composeSessionId(OWNER);
  writeComposeDraft({ ...EMPTY_COMPOSE, subject, body: `Words about ${subject}.`, fromMailboxId: "mb1" }, OWNER);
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

describe("the offer of a closed tab's letter", () => {
  it("names the letter it offers, and opens that letter", async () => {
    closedTabWith(FIRST, "closed-one");
    closedTabWith(SECOND, "closed-two");
    /* A new page: its own composer module knows nothing of the tabs that went before it. */
    resetComposerForTest();
    window.sessionStorage.setItem(COMPOSER_KEY, "reader");
    const shell = await mountShell("#/drafts", []);

    const restore = await screen.findByRole("button", { name: messages.compose.restoreDraft });
    const named = namedLetter(toasts());
    expect([FIRST, SECOND], "the offer names which closed tab's letter it holds").toContain(named);

    await press(restore, "Restore draft");
    await waitFor(() => composeSubject(shell.el) === named, "the offer opens the letter it named");

    /* The other closed tab's letter is still waiting: the next fresh tab names that one. */
    await unmountAll();
    resetComposerForTest();
    stubDom();
    window.sessionStorage.setItem(COMPOSER_KEY, "reader-two");
    await mountShell("#/drafts", []);
    await screen.findByRole("button", { name: messages.compose.restoreDraft });
    expect(toasts(), "the next tab names the other closed tab's letter").toContain(
      named === FIRST ? SECOND : FIRST,
    );
  }, 90_000);
});
