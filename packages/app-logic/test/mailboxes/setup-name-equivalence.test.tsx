/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useSeedReview, type SeedReviewWireLike } from "../../src/mailboxes/first-run/use-seed-review.js";

/**
 * A pasted name may spell an accent two ways: precomposed, or a base letter with a combining mark. The filter must
 * answer with the stored person whichever way the typed text was built, still over the same stored address.
 */
const read = async (): Promise<unknown> => ({
  candidates: [
    { address: "a@example.test", name: "Jose\u0301", messages: 1 },
    { address: "b@example.test", name: "Zoë", messages: 1 },
  ],
  excluded: [],
});

afterEach(cleanup);

it("a combining accent in the filter finds the person stored the other way", async () => {
  const confirm = vi.fn(async () => ({}));
  const onDone = vi.fn();
  const wire: SeedReviewWireLike = { read, confirm };
  const { result } = renderHook(() => useSeedReview({ wire, onDone }));
  await act(async () => {});
  expect(result.current.shown).toHaveLength(2);
  const [first, second] = result.current.shown;

  /* Typed with a combining acute over the e: finds the name stored with it. */
  act(() => result.current.setFilter("JOSÉ"));
  expect(result.current.shown).toEqual([first]);
  expect(result.current.shown[0]).toBe(first);

  /* Typed with a combining diaeresis: finds the name stored precomposed, and the same candidate object. */
  act(() => result.current.setFilter("Zoe\u0308"));
  expect(result.current.shown).toEqual([second]);
  expect(result.current.shown[0]).toBe(second);

  /* The precomposed spelling still matches only its own row, and nothing was written. */
  act(() => result.current.setFilter("Zoë"));
  expect(result.current.shown).toEqual([second]);
  expect(result.current.checked.has("a@example.test")).toBe(true);
  expect(result.current.checked.has("b@example.test")).toBe(true);
  expect(confirm).not.toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();
});
