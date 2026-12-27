/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../../src/text/index.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/text/index.js")>();
  return {
    ...real,
    useText: () => (key: string, values?: Record<string, number>) =>
      key === "peopleTo"
        ? `${values?.count} to`
        : key === "peopleFrom"
          ? `${values?.count} from`
          : key === "peopleBoth"
            ? `${values?.from} from · ${values?.to} to`
            : key,
  };
});
import { SearchPeople } from "../../src/search/SearchPeople.js";

afterEach(cleanup);

const alex = { name: "alex", address: "alex@example.invalid", count: 7, lastAt: 0 };
const ben = { name: "ben", address: "ben@example.invalid", count: 9, lastAt: 0 };

function rendered(
  sideMatches: () => (typeof ben)[],
  onPick: (p: unknown, dir: string) => void,
  key: "from" | "to",
) {
  return render(
    <SearchPeople
      {...({
        model: {
          person: null,
          addressOnly: false,
          resting: true,
          restingPeople: [{ person: alex, from: 4, to: 2 }],
        },
        beside: { people: () => [alex, ben] },
        open: { key, value: "be" },
        words: "",
        sideMatches,
        onPick,
      } as unknown as Parameters<typeof SearchPeople>[0])}
    />,
  );
}

it("a side being typed shows the live match, not the resting people", () => {
  const onPick = vi.fn();
  rendered(() => [ben], onPick, "from");
  const items = screen.getAllByRole("listitem");
  expect(items).toHaveLength(1);
  expect(items[0].textContent).toContain("ben");
  expect(items[0].textContent).not.toContain("alex");
  fireEvent.click(within(items[0]).getByRole("button"));
  expect(onPick).toHaveBeenCalledWith(ben, "from");
});

it("with no side open the resting people stay, and the match supplier is never asked", () => {
  const sideMatches = vi.fn(() => [ben]);
  render(
    <SearchPeople
      {...({
        model: {
          person: null,
          addressOnly: false,
          resting: true,
          restingPeople: [{ person: alex, from: 4, to: 2 }],
        },
        beside: { people: () => [alex, ben] },
        open: null,
        words: "",
        sideMatches,
        onPick: vi.fn(),
      } as unknown as Parameters<typeof SearchPeople>[0])}
    />,
  );
  const items = screen.getAllByRole("listitem");
  expect(items).toHaveLength(1);
  expect(items[0].textContent).toContain("alex");
  expect(sideMatches).not.toHaveBeenCalled();
});
