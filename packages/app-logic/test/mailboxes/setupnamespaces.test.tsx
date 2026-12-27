/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useSeedReview, type SeedReviewWireLike } from "../../src/mailboxes/first-run/use-seed-review.js";

/**
 * A saved name may hold a nonbreaking space; a filter typed with ordinary spaces — or a doubled one — must still
 * answer with that person, and never a second row.
 */
const read = async (): Promise<unknown> => ({
  candidates: [
    { address: "a@example.test", name: "Mia\u00a0Keller", messages: 2 },
    { address: "b@example.test", name: "Mia Koch", messages: 2 },
  ],
  excluded: [],
});

afterEach(cleanup);

it("a filter with ordinary spaces finds the name saved with a nonbreaking space", async () => {
  const confirm = vi.fn(async () => ({}));
  const onDone = vi.fn();
  const wire: SeedReviewWireLike = { read, confirm };
  const { result } = renderHook(() => useSeedReview({ wire, onDone }));
  await act(async () => {});
  expect(result.current.shown).toHaveLength(2);
  const [first] = result.current.shown;

  /* Single ordinary space where the name holds a nonbreaking one. */
  act(() => result.current.setFilter("mia keller"));
  expect(result.current.shown).toEqual([first]);
  expect(result.current.shown[0]).toBe(first);

  /* Doubled space, upper case: still that one row, the same stored object. */
  act(() => result.current.setFilter("MIA  KELLER"));
  expect(result.current.shown).toEqual([first]);
  expect(result.current.shown[0]).toBe(first);

  /* A plain word of the name still finds just that row. */
  act(() => result.current.setFilter("Keller"));
  expect(result.current.shown).toEqual([first]);

  /* Filtering wrote nothing and changed no tick. */
  expect(result.current.checked.has("a@example.test")).toBe(true);
  expect(result.current.checked.has("b@example.test")).toBe(true);
  expect(confirm).not.toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();
});
