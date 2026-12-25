/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { gapOffers } from "../../../src/mail-state/mail-state.js";
import { useGapNotices } from "../../../src/mailboxes/pane/notices.js";
import type { PaneNotice } from "../../../src/mailboxes/pane/notices.js";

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

function noticesFor(result: { current: PaneNotice[] }, id: string): PaneNotice[] {
  return result.current.filter((n) => n.id === id);
}

afterEach(cleanup);

it("holds the answer while the facts are unchanged, missing, or restored", async () => {
  const refresh = vi.fn();
  const answer = vi.fn(async () => undefined);
  const { result, rerender } = renderHook(({ facts }) => useGapNotices({ facts, answer, refresh }), {
    initialProps: { facts: rowFor(3) },
  });
  await act(async () => {
    result.current[0]!.acts[0]!.press();
  });
  expect(result.current).toEqual([]);

  rerender({ facts: rowFor(3) });
  expect(noticesFor(result, "alpha")).toEqual([]);
  rerender({ facts: null });
  expect(noticesFor(result, "alpha")).toEqual([]);
  rerender({ facts: rowFor(3) });
  expect(noticesFor(result, "alpha")).toEqual([]);
  expect(answer).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("retires the answer when the row reports no offer, and shows the offer again", async () => {
  const refresh = vi.fn();
  const answer = vi.fn(async () => undefined);
  const { result, rerender } = renderHook(({ facts }) => useGapNotices({ facts, answer, refresh }), {
    initialProps: { facts: rowFor(3) },
  });
  await act(async () => {
    result.current[0]!.acts[0]!.press();
  });
  expect(result.current).toEqual([]);

  rerender({ facts: rowFor(null) });
  expect(noticesFor(result, "alpha")).toEqual([]);
  rerender({ facts: rowFor(3) });
  const shown = noticesFor(result, "alpha");
  expect(shown).toHaveLength(1);
  expect(shown[0]!.title).toEqual({
    key: "gapLetters",
    values: { count: 3, address: "alpha@example.org" },
  });
  expect(answer).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(1);
});
