/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useSeedReview, type SeedReviewWireLike } from "../../src/mailboxes/first-run/use-seed-review.js";

/**
 * A saved name may hide a soft hyphen or a zero-width space; a typed filter must still find that person,
 * while a blank-looking query matches nothing but the row that truly holds the hidden character.
 */
const read = async (): Promise<unknown> => ({
  candidates: [
    { address: "a@example.test", name: "Mar\u00adtin", messages: 2 },
    { address: "b@example.test", name: "Kel\u200bler", messages: 2 },
    { address: "c@example.test", name: "Marta", messages: 2 },
  ],
  excluded: [],
});

afterEach(cleanup);

it("a filter finds a name saved with a hidden character", async () => {
  const confirm = vi.fn(async () => ({}));
  const onDone = vi.fn();
  const wire: SeedReviewWireLike = { read, confirm };
  const { result } = renderHook(() => useSeedReview({ wire, onDone }));
  await act(async () => {});
  expect(result.current.shown).toHaveLength(3);
  const [first, second] = result.current.shown;

  /* Soft hyphen after Mar: the filter typed without it still finds the row. */
  act(() => result.current.setFilter("MARTIN"));
  expect(result.current.shown).toEqual([first]);
  expect(result.current.shown[0]).toBe(first);

  /* Zero-width space after Kel: same. */
  act(() => result.current.setFilter("Keller"));
  expect(result.current.shown).toEqual([second]);
  expect(result.current.shown[0]).toBe(second);
});

it("a filter of only the hidden character matches the one row that holds it", async () => {
  const confirm = vi.fn(async () => ({}));
  const onDone = vi.fn();
  const wire: SeedReviewWireLike = { read, confirm };
  const { result } = renderHook(() => useSeedReview({ wire, onDone }));
  await act(async () => {});
  const [first, second, third] = result.current.shown;

  act(() => result.current.setFilter("\u200b"));
  expect(result.current.shown).toEqual([second]);

  /* Filtering wrote nothing and changed no tick. */
  expect(result.current.checked.has(first.address)).toBe(true);
  expect(result.current.checked.has(second.address)).toBe(true);
  expect(result.current.checked.has(third.address)).toBe(true);
  expect(confirm).not.toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();
});
