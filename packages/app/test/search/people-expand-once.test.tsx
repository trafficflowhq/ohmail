/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../../src/text/index.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/text/index.js")>();
  return { ...real, useText: () => (key: string) => key };
});
import { SearchPeople } from "../../src/search/SearchPeople.js";

afterEach(cleanup);

function lumenEntry(tag: string) {
  return { name: `Lumen ${tag}`, address: `lumen-${tag}@lumen.invalid`, count: 1, lastAt: 0 };
}

const four = ["first", "second", "third", "fourth"].map(lumenEntry);

function props(people: () => unknown, words: string): Parameters<typeof SearchPeople>[0] {
  return {
    model: { person: null, addressOnly: false, resting: false, restingPeople: [] },
    beside: { people },
    open: null,
    words,
    onPick: vi.fn(),
  } as unknown as Parameters<typeof SearchPeople>[0];
}

it("expanding to all and back reuses the already-ranked matches, reading the book not again", () => {
  const people = vi.fn(() => four);
  const view = render(<SearchPeople {...props(people, "lumen")} />);
  expect(screen.getAllByRole("listitem").length).toBe(3);
  people.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "all" }));
  expect(screen.getAllByRole("listitem").length).toBe(4);
  fireEvent.click(screen.getByRole("button", { name: "fewer" }));
  expect(screen.getAllByRole("listitem").length).toBe(3);
  expect(people).not.toHaveBeenCalled();
  view.unmount();
});

it("words that match nothing render no rows and the book is read afresh", () => {
  const people = vi.fn(() => four);
  const view = render(<SearchPeople {...props(people, "lumen")} />);
  expect(screen.getAllByRole("listitem").length).toBe(3);
  people.mockClear();
  view.rerender(<SearchPeople {...props(people, "nobody")} />);
  expect(screen.queryAllByRole("listitem").length).toBe(0);
  expect(people).toHaveBeenCalledTimes(1);
});
