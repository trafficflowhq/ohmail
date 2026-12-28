/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useSeedReview, type SeedReviewWireLike } from "../../src/mailboxes/first-run/use-seed-review.js";

/**
 * The folder finder folds ß into ss and a final sigma into the plain one; the review's filter must compare names the
 * same way, so a plain-ASCII typing of a folded name still finds its person.
 */
const read = async (): Promise<unknown> => ({
  candidates: [
    { address: "a@example.test", name: "Straße", messages: 1 },
    { address: "b@example.test", name: "ΚΟΣΜΟΣ", messages: 1 },
    { address: "c@example.test", name: "Büro", messages: 1 },
  ],
  excluded: [],
});

afterEach(cleanup);

it("the filter finds a name written with folded letters, each plain typing alone", async () => {
  const confirm = vi.fn(async () => ({}));
  const onDone = vi.fn();
  const wire: SeedReviewWireLike = { read, confirm };
  const { result } = renderHook(() => useSeedReview({ wire, onDone }));
  await act(async () => {});
  expect(result.current.shown).toHaveLength(3);
  const [first, second, third] = result.current.shown;

  /* Plain ASCII typing of the ß-name: only its own row. */
  act(() => result.current.setFilter("STRASSE"));
  expect(result.current.shown).toEqual([first]);
  expect(result.current.shown[0]).toBe(first);

  /* The Greek prefix with a word-final sigma in the query: only the row whose name holds it. */
  act(() => result.current.setFilter("ΚΟΣ"));
  expect(result.current.shown).toEqual([second]);
  expect(result.current.shown[0]).toBe(second);

  /* The umlaut typing still matches only its own row, and nothing was written. */
  act(() => result.current.setFilter("BÜ"));
  expect(result.current.shown).toEqual([third]);
  expect(result.current.shown[0]).toBe(third);

  expect(confirm).not.toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();
});
