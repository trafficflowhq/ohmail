/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { gapOffers } from "../../../src/mail-state/mail-state.js";
import { useGapNotices } from "../../../src/mailboxes/pane/notices.js";

type Facts = Parameters<typeof gapOffers>[0];

function rowFor(gapLetters: number | null): Facts {
  return [
    {
      id: "alpha",
      address: "alpha@example.org",
      status: "connected",
      organizerRole: "organizer",
      gapLetters,
    },
  ] as unknown as Facts;
}

afterEach(cleanup);

it("shows the offer again when the counts move after an answer", async () => {
  const refresh = vi.fn();
  const answer = vi.fn(async () => undefined);
  const { result, rerender } = renderHook(({ facts }) => useGapNotices({ facts, answer, refresh }), {
    initialProps: { facts: rowFor(3) },
  });
  await act(async () => {
    result.current[0]!.acts[1]!.press();
  });
  expect(result.current).toEqual([]);

  rerender({ facts: rowFor(5) });
  expect(result.current).toHaveLength(1);
  await act(async () => {
    result.current[0]!.acts[1]!.press();
  });

  rerender({ facts: rowFor(5) });
  expect(result.current).toEqual([]);

  rerender({ facts: rowFor(3) });
  const shown = result.current;
  expect(shown).toHaveLength(1);
  expect(shown[0]!.title).toEqual({
    key: "gapLetters",
    values: { count: 3, address: "alpha@example.org" },
  });
  expect(answer).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenCalledTimes(2);
});
