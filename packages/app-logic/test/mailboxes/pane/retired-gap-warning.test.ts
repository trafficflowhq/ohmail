/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { gapOffers } from "../../../src/mail-state/mail-state.js";
import { useGapNotices } from "../../../src/mailboxes/pane/notices.js";
import type { PaneNotice } from "../../../src/mailboxes/pane/notices.js";

type Facts = Parameters<typeof gapOffers>[0];

function factsFor(gapAlpha: number | null): Facts {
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
      gapLetters: 2,
    },
  ] as unknown as Facts;
}

function noticeOf(notices: readonly PaneNotice[], id: string): PaneNotice {
  const found = notices.find((n) => n.id === id);
  expect(found, `notice for ${id}`).toBeDefined();
  return found!;
}

afterEach(cleanup);

it("retires the refusal when the offer is gone and a new one arrives", async () => {
  const refresh = vi.fn();
  const answer = vi.fn(() => Promise.reject({ status: 409 }));
  const { result, rerender } = renderHook(
    ({ gapAlpha }) => {
      return useGapNotices({ facts: factsFor(gapAlpha), answer, refresh });
    },
    { initialProps: { gapAlpha: 3 as number | null } },
  );

  /* The first offer's act fails with the changed-offer code. */
  await act(async () => {
    noticeOf(result.current, "alpha").acts[0]!.press();
  });
  expect(noticeOf(result.current, "alpha").line).toEqual({ key: "gapChanged" });

  /* New counts: the refusal stays beside them. */
  rerender({ gapAlpha: 4 });
  expect(noticeOf(result.current, "alpha").line).toEqual({ key: "gapChanged" });

  /* The offer is gone; the refusal leaves with it. */
  rerender({ gapAlpha: null });
  expect(result.current.find((n) => n.id === "alpha")).toBeUndefined();

  /* A new offer shows no refusal; it is answered afresh, once. */
  rerender({ gapAlpha: 3 });
  const fresh = noticeOf(result.current, "alpha");
  expect(fresh.line).toBeUndefined();
  expect(answer).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(1);
});
