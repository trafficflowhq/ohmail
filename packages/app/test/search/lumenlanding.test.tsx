/** @vitest-environment jsdom */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../../src/text/index.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/text/index.js")>();
  return { ...real, useText: () => (key: string) => key };
});
import { SearchPeople } from "../../src/search/SearchPeople.js";

afterEach(cleanup);

const picked = vi.fn();

function lumenEntry(tag: string) {
  return { name: `Lumen ${tag}`, address: `lumen-${tag}@lumen.invalid`, count: 1, lastAt: 0 };
}

const four = ["first", "second", "third", "fourth"].map(lumenEntry);
const three = () => four.slice(0, 3);

function props(people: () => unknown, words: string): Parameters<typeof SearchPeople>[0] {
  return {
    model: { person: null, addressOnly: false, resting: false, restingPeople: [] },
    beside: { people },
    open: null,
    words,
    onPick: picked,
  } as unknown as Parameters<typeof SearchPeople>[0];
}

it("refreshing four to three drops the button that held focus onto the first person left", () => {
  const view = render(<SearchPeople {...props(() => four, "lumen")} />);
  screen.getByRole("button", { name: "all" }).focus();
  view.rerender(<SearchPeople {...props(three, "lumen")} />);
  const first = within(screen.getAllByRole("listitem")[0]!).getByRole("button");
  expect(document.activeElement).toBe(first);
  expect(picked).not.toHaveBeenCalled();
  view.unmount();
});

it("a person that stays after the refresh keeps the focus it already had", () => {
  const view = render(<SearchPeople {...props(() => four, "lumen")} />);
  const second = screen.getByRole("button", { name: /Lumen second/ });
  second.focus();
  view.rerender(<SearchPeople {...props(three, "lumen")} />);
  expect(document.activeElement).toBe(second);
  view.unmount();
});
