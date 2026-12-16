/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  historyThroughOf,
  seedNotNowKey,
  useSeedOffer,
} from "@ohmail/app-logic/mailboxes/first-run/seed-offer";

/**
 * THE SENT-MAIL REVIEW COMES BACK FOR SENT MAIL THAT ARRIVED AFTER ITS ANSWER: a mailbox connected later, a Sent
 * folder that finished importing after the person answered. It asks only about the people that mail revealed
 * (`fresh`), and what the person answers on this device is kept for that import, so a mailbox imported later asks
 * again and a reload does not. A render of the hook is one page load over what this device's storage holds.
 */
type Input = Parameters<typeof useSeedOffer>[0];
const ANSWERED = "2026-09-25T09:00:00.000Z";
const IMPORTED_BEFORE = "2026-09-25T08:00:00.000Z";
const IMPORTED_AFTER = "2026-09-27T10:00:00.000Z";
const IMPORTED_LATER_STILL = "2026-09-29T10:00:00.000Z";
const FIRST: Input = {
  demo: false,
  known: true,
  supported: true,
  seedConfirmedAt: null,
  hasMailbox: true,
  historyThrough: null,
  scope: "acct-a",
};
const AGAIN: Input = { ...FIRST, seedConfirmedAt: ANSWERED, historyThrough: IMPORTED_AFTER };
const settle = (): Promise<void> => act(async () => {});
/** One page load. */
async function load(input: Input) {
  const hook = renderHook((props: Input) => useSeedOffer(props), { initialProps: input });
  await settle();
  return hook;
}

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe("the seed offer after a mailbox's sent mail arrived later", () => {
  it("is owed again, for the new people only, once an import finished after the answer", async () => {
    const h = await load(AGAIN);
    expect(h.result.current.owed).toBe(true);
    expect(h.result.current.fresh).toBe(true);
  });

  it("is not owed while every import finished before the answer", async () => {
    const h = await load({ ...AGAIN, historyThrough: IMPORTED_BEFORE });
    expect(h.result.current.owed).toBe(false);
  });

  it("the first offer asks about everybody", async () => {
    const h = await load({ ...FIRST, historyThrough: IMPORTED_AFTER });
    expect(h.result.current.owed).toBe(true);
    expect(h.result.current.fresh).toBe(false);
  });

  it("opened from Settings it shows everybody, also while new people wait", async () => {
    const h = await load(AGAIN);
    act(() => h.result.current.reopen());
    expect(h.result.current.fresh).toBe(false);
  });

  it("'Not now' holds for that import across a reload, and a mailbox imported later asks again", async () => {
    const h = await load(AGAIN);
    act(() => h.result.current.later());
    expect(h.result.current.owed).toBe(false);
    expect((await load(AGAIN)).result.current.owed, "the reload asked again about the same import").toBe(
      false,
    );
    const later = await load({ ...AGAIN, historyThrough: IMPORTED_LATER_STILL });
    expect(later.result.current.owed, "a mailbox imported later was not offered").toBe(true);
  });

  it("nobody new is remembered on this device, so the sent mail is not read again at every load", async () => {
    const h = await load(AGAIN);
    act(() => h.result.current.nothingToDecide());
    expect(h.result.current.owed).toBe(false);
    expect((await load(AGAIN)).result.current.owed).toBe(false);
    expect((await load({ ...AGAIN, historyThrough: IMPORTED_LATER_STILL })).result.current.owed).toBe(true);
  });

  it("a first offer handed back with nobody in it asks again in the same tab when an import finishes", async () => {
    const h = await load(FIRST);
    act(() => h.result.current.nothingToDecide());
    expect(h.result.current.owed).toBe(false);
    h.rerender({ ...FIRST, historyThrough: IMPORTED_AFTER });
    await settle();
    expect(h.result.current.owed, "the sent mail arrived and the review stayed away").toBe(true);
  });

  it("a 'Not now' an earlier version kept still holds, and a mailbox imported later asks again", async () => {
    localStorage.setItem(seedNotNowKey("acct-a"), "1");
    expect((await load({ ...FIRST, historyThrough: IMPORTED_AFTER })).result.current.owed).toBe(false);
    expect((await load({ ...FIRST, historyThrough: IMPORTED_AFTER })).result.current.owed).toBe(false);
    expect((await load({ ...FIRST, historyThrough: IMPORTED_LATER_STILL })).result.current.owed).toBe(true);
  });

  it("the confirm settles it before the server's new stamp is read", async () => {
    const h = await load(AGAIN);
    act(() => h.result.current.done());
    expect(h.result.current.owed).toBe(false);
  });
});

describe("when the account's sent mail was last complete", () => {
  const row = (over: Record<string, unknown>) => ({ status: "active", createdAt: IMPORTED_BEFORE, ...over });

  it("is the latest finished first import of a live mailbox", () => {
    expect(
      historyThroughOf([
        row({ initialImportCompletedAt: IMPORTED_AFTER }),
        row({ initialImportCompletedAt: IMPORTED_BEFORE }),
        row({ initialImportCompletedAt: IMPORTED_LATER_STILL, status: "disabled" }),
      ]),
    ).toBe(IMPORTED_AFTER);
  });

  it("is nothing while every import runs or the mailboxes are unread", () => {
    expect(historyThroughOf([row({ initialImportCompletedAt: null })])).toBeNull();
    expect(historyThroughOf(null)).toBeNull();
  });

  it("is the connect where the host cannot say when an import finished", () => {
    expect(historyThroughOf([row({ createdAt: IMPORTED_AFTER })])).toBe(IMPORTED_AFTER);
  });
});

it("keeps Not now through an import in this tab", async () => {
  const h = await load(AGAIN);
  act(() => h.result.current.later());
  h.rerender({ ...AGAIN, historyThrough: IMPORTED_LATER_STILL });
  expect(h.result.current.owed).toBe(false);
});
