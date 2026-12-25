/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { gapOffers } from "../../../src/mail-state/mail-state.js";
import { useGapNotices } from "../../../src/mailboxes/pane/notices.js";
import type { PaneNotice } from "../../../src/mailboxes/pane/notices.js";

type Facts = Parameters<typeof gapOffers>[0];

function factsFor(gapAlpha: number, gapBravo: number): Facts {
  return [
    {
      id: "alpha",
      address: "alpha@example.org",
      status: "connected",
      organizerRole: "organizer",
      gapLetters: gapAlpha,
    },
    {
      id: "bravo",
      address: "bravo@example.org",
      status: "connected",
      organizerRole: "organizer",
      gapLetters: gapBravo,
    },
  ] as unknown as Facts;
}

function noticeOf(notices: readonly PaneNotice[], id: string): PaneNotice {
  const found = notices.find((n) => n.id === id);
  expect(found, `notice for ${id}`).toBeDefined();
  return found!;
}

afterEach(cleanup);

it("holds a refusal with the mailbox whose answer met it", async () => {
  const refresh = vi.fn();
  const gates = new Map<string, { settle(): void; fail(err: unknown): void }>();
  const answer = vi.fn((mailboxId: string) => {
    return new Promise<unknown>((resolve, reject) => {
      gates.set(mailboxId, { settle: () => resolve(undefined), fail: reject });
    });
  });
  const { result, rerender } = renderHook(
    ({ gapAlpha }) => {
      return useGapNotices({ facts: factsFor(gapAlpha, 3), answer, refresh });
    },
    { initialProps: { gapAlpha: 3 } },
  );

  /* Only alpha's first act fails, with the changed-offer code. */
  await act(async () => {
    noticeOf(result.current, "alpha").acts[0]!.press();
  });
  await act(async () => {
    gates.get("alpha")!.fail({ status: 409 });
  });
  expect(noticeOf(result.current, "alpha").line).toEqual({ key: "gapChanged" });
  expect(noticeOf(result.current, "bravo").line).toBeUndefined();

  /* Bravo's own act fails another way; alpha keeps its own word. */
  await act(async () => {
    noticeOf(result.current, "bravo").acts[0]!.press();
  });
  await act(async () => {
    gates.get("bravo")!.fail(new TypeError("offline"));
  });
  expect(noticeOf(result.current, "bravo").line).toEqual({ key: "gapOffline" });
  expect(noticeOf(result.current, "alpha").line).toEqual({ key: "gapChanged" });

  /* Bravo's second act settles: its offer leaves, alpha's error stays. */
  await act(async () => {
    noticeOf(result.current, "bravo").acts[0]!.press();
  });
  await act(async () => {
    gates.get("bravo")!.settle();
  });
  expect(result.current.map((n) => n.id)).toEqual(["alpha"]);
  expect(noticeOf(result.current, "alpha").line).toEqual({ key: "gapChanged" });
  expect(refresh).toHaveBeenCalledTimes(3);

  /* The new numbers are why the answer was refused: the word stays beside them. */
  rerender({ gapAlpha: 4 });
  expect(noticeOf(result.current, "alpha").line).toEqual({ key: "gapChanged" });
});
