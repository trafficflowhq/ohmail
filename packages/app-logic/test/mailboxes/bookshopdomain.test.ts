/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useSeedReview, type SeedReviewWireLike } from "../../src/mailboxes/first-run/use-seed-review.js";

/**
 * The stored domain is punycode; the shown one is Unicode. Typed with a combining accent on the U-umlaut ("BU" plus
 * a combining diaeresis), the filter must still find the one row, keep the stored address and write nothing.
 */
const STORED = "a@xn--bcher-kva.test";
/* One stable read: the review is read once and every later check narrows what it already holds. */
const read = async (): Promise<unknown> => ({
  candidates: [{ address: STORED, name: null, messages: 1 }],
  excluded: [],
});

afterEach(cleanup);

it("the combining-accent spelling finds the stored row and keeps it as the same object", async () => {
  const confirm = vi.fn(async () => ({}));
  const onDone = vi.fn();
  const wire: SeedReviewWireLike = { read, confirm };
  const { result } = renderHook(() => useSeedReview({ wire, onDone }));
  await act(async () => {});
  expect(result.current.shown).toHaveLength(1);
  const before = result.current.shown[0];
  act(() => result.current.setFilter("BU\u0308CHER"));
  expect(result.current.shown).toHaveLength(1);
  expect(result.current.shown[0]).toBe(before);
  expect(before!.address).toBe(STORED);
  expect(confirm).not.toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();
});

it("the punycode spelling still finds the stored address, and nothing is written", async () => {
  const confirm = vi.fn(async () => ({}));
  const onDone = vi.fn();
  const wire: SeedReviewWireLike = { read, confirm };
  const { result } = renderHook(() => useSeedReview({ wire, onDone }));
  await act(async () => {});
  expect(result.current.shown).toHaveLength(1);
  act(() => result.current.setFilter("xn--bcher-kva"));
  expect(result.current.shown).toHaveLength(1);
  expect(result.current.shown[0]!.address).toBe(STORED);
  expect(confirm).not.toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();
});
