/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, mountShell, stubDom, unmountAll, waitFor } from "./_draft-shell.js";

/**
 * ═══ A BLANK LETTER STARTED FROM DRAFTS ENDS WHERE IT STARTED ════════════════════════════
 *
 * The empty Drafts panel offers Write. Pressing it opens the composer; pressing Escape — or
 * the letter's Close — leaves it again with nothing written. The exit named Ohbox whoever
 * opened the letter: a person at empty Drafts who changed their mind was moved to another list,
 * and the Drafts screen they were on was gone from the address bar.
 *
 * The guard measures the exit's place, not the letter: with the composer's close back to `go`
 * as it came (the place the frame stood on before write), the walk stays on Drafts.
 *
 * Mutation: restore `closeCompose`'s unconditional `go("ohbox")`. Real failure text:
 *   AssertionError: the blank letter left the place it started on: expected '#/ohbox' to be
 *   '#/drafts'
 */

beforeEach(() => {
  localStorage.clear();
  stubDom();
});
afterEach(unmountAll);

/** Write, the only action the empty Drafts panel offers. */
const writeAct = (el: HTMLElement): HTMLButtonElement | null =>
  [...el.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Write",
  ) ?? null;

const escape = async (): Promise<void> => {
  await act(async () => {
    (document.activeElement ?? document).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
  for (let i = 0; i < 8; i += 1) await act(async () => { await Promise.resolve(); });
};

describe("closing the blank letter opened from empty Drafts", () => {
  it("lands back on the empty Drafts screen Escape was pressed from", async () => {
    const shell = await mountShell("#/drafts", [], []);
    await waitFor(() => writeAct(shell.el) !== null, "the empty Drafts panel");
    expect(shell.el.textContent, "the panel that offers Write says there are no drafts")
      .toContain("No drafts");

    await act(async () => { writeAct(shell.el)!.click(); });
    await waitFor(
      () => shell.el.querySelector('[role="region"][aria-label="New message"]') !== null,
      "the blank editor",
    );

    await escape();

    expect(window.location.hash, "the blank letter left the place it started on")
      .toBe("#/drafts");
    await waitFor(
      () => writeAct(shell.el) !== null,
      "the Drafts screen the person started on",
    );
    expect(shell.el.querySelector('[role="option"]'), "the untouched editor wrote a draft row")
      .toBeNull();
  }, 30000);
});
