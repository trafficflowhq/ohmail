/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../../src/text/index.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/text/index.js")>();
  return {
    ...real,
    useText: () => (key: string, params?: Record<string, unknown>) =>
      params === undefined ? key : `${key} ${Object.values(params).join(" ")}`,
  };
});
import { SearchPeople } from "../../src/search/SearchPeople.js";

afterEach(cleanup);

const first = { name: "Lumen first", address: "lumen-first@lumen.invalid", count: 1, lastAt: 0 };
const second = { name: "Lumen second", address: "lumen-second@lumen.invalid", count: 1, lastAt: 0 };
const counted = [{ person: first, from: 79, to: 0 }];

function props(people: () => unknown, words: string, narrowed: boolean): Parameters<typeof SearchPeople>[0] {
  return {
    model: {
      person: null,
      addressOnly: false,
      resting: false,
      restingPeople: counted,
      narrowed,
    },
    beside: { people },
    open: null,
    words,
    onPick: vi.fn(),
  } as unknown as Parameters<typeof SearchPeople>[0];
}

function amounts(): (string | null)[] {
  return screen
    .getAllByRole("listitem")
    .map((item) => item.querySelector(".oh-row-amount")?.textContent ?? null);
}

it("under a filter the rows stand and none says a number", () => {
  render(<SearchPeople {...props(() => [first, second], "lumen", true)} />);
  expect(screen.getAllByRole("listitem").length).toBe(2);
  expect(amounts().every((amount) => amount === null)).toBe(true);
});

it("without a filter the counted person says their number", () => {
  render(<SearchPeople {...props(() => [first], "lumen", false)} />);
  expect(screen.getAllByRole("listitem").length).toBe(1);
  expect(screen.getByRole("listitem").textContent).toContain("peopleFrom 79");
});

it("the narrowing taken away brings the number back while the rows stand", () => {
  const view = render(<SearchPeople {...props(() => [first], "lumen", true)} />);
  expect(amounts().every((amount) => amount === null)).toBe(true);
  view.rerender(<SearchPeople {...props(() => [first], "lumen", false)} />);
  expect(screen.getByRole("listitem").textContent).toContain("peopleFrom 79");
});
