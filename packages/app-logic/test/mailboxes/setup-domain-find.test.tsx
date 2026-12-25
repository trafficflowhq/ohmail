/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useSeedReview, type SeedReviewWireLike } from "../../src/mailboxes/first-run/use-seed-review.js";

/**
 * The first-run list stores the domain in punycode but shows it in Unicode. Someone typed into the field reads the
 * shown spelling ("BÜCHER"); the filter answers with the stored address, unchanged, and nothing is written.
 */
const STORED = "a@xn--bcher-kva.test";
/* One stable read: the review is read once and every later check narrows what it already holds. */
const read = async (): Promise<unknown> => ({
  candidates: [{ address: STORED, name: null, messages: 1 }],
  excluded: [],
});

afterEach(cleanup);

it("the shown row is found by the domain as displayed, and keeps the stored address", async () => {
  const confirm = vi.fn(async () => ({}));
  const onDone = vi.fn();
  const wire: SeedReviewWireLike = { read, confirm };
  const { result } = renderHook(() => useSeedReview({ wire, onDone }));
  await act(async () => {});
  expect(result.current.shown).toHaveLength(1);
  const before = result.current.shown[0];
  act(() => result.current.setFilter("BÜCHER"));
  expect(result.current.shown).toHaveLength(1);
  /* The same candidate object: the display spelling never reaches identity, ticks or the wire. */
  expect(result.current.shown[0]).toBe(before);
  expect(before.address).toBe(STORED);
  expect(confirm).not.toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();
});

it("the stored spelling still finds the same row, and nothing is written", async () => {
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
