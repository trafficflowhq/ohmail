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

function rendered(props: Record<string, unknown>) {
  return render(
    <SearchPeople
      {...({
        model: {
          person: null,
          addressOnly: false,
          resting: true,
          restingPeople: [{ person: { ...alex, name: "Lena West" }, from: 4, to: 2 }],
        },
        beside: { people: () => [] },
        open: null,
        words: "",
        sideMatches: () => [],
        onPick: vi.fn(),
        ...props,
      } as unknown as Parameters<typeof SearchPeople>[0])}
    />,
  );
}

it("a live side match shows its own name, taking only the counts from the resting row", () => {
  const north = { ...alex, name: "Lena North" };
  const onPick = vi.fn();
  rendered({
    model: {
      person: null,
      addressOnly: false,
      resting: true,
      restingPeople: [{ person: { ...alex, name: "Lena West" }, from: 4, to: 2 }],
    },
    open: { key: "from", value: "north" },
    sideMatches: () => [north],
    onPick,
  });
  const items = screen.getAllByRole("listitem");
  expect(items).toHaveLength(1);
  expect(items[0].textContent).toContain("Lena North");
  expect(items[0].textContent).toContain("4 from · 2 to");
  fireEvent.click(within(items[0]).getByRole("button"));
  expect(onPick.mock.calls[0][0]).toBe(north);
  expect(onPick.mock.calls[0][1]).toBe("from");
});

it("with no open operator the resting people stay, and the match supplier is never asked", () => {
  const sideMatches = vi.fn(() => []);
  rendered({ open: null, words: "", sideMatches });
  const items = screen.getAllByRole("listitem");
  expect(items).toHaveLength(1);
  expect(items[0].textContent).toContain("Lena West");
  expect(items[0].textContent).toContain("4 from · 2 to");
  expect(sideMatches).not.toHaveBeenCalled();
});

it("does not reinterpret a pasted name list in the free-text people suggestions", () => {
  rendered({
    model: { person: null, addressOnly: false, resting: false, restingPeople: [] },
    words: "Anna, Bob;",
    beside: { people: () => [{ ...alex, name: "Anna, Bob" }] },
  });
  expect(screen.queryByRole("listitem")).toBeNull();
});
