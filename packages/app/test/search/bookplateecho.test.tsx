/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../../src/text/index.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/text/index.js")>();
  return { ...real, useText: () => (key: string) => key };
});
import { SearchPeople } from "../../src/search/SearchPeople.js";

afterEach(cleanup);

const encoded = "desk@xn--bcher-kva.invalid";

function personNamed(name: string) {
  return { name, address: encoded, count: 1, lastAt: 0 };
}

it("a resting row whose name only repeats the encoded address shows one readable line", () => {
  const person = personNamed(encoded);
  const view = render(
    <SearchPeople
      {...({
        model: {
          person: null,
          addressOnly: false,
          resting: true,
          restingPeople: [{ person, from: 1, to: 0 }],
        },
        beside: { people: () => [person] },
        open: null,
        words: "",
        onPick: vi.fn(),
      } as unknown as Parameters<typeof SearchPeople>[0])}
    />,
  );
  const text = screen.getByRole("listitem").textContent ?? "";
  expect(text.split("bücher.invalid")).toHaveLength(2);
  expect(text).not.toContain("xn--");
  view.unmount();
});

it("a typed row with its own name keeps it and picks the stored person", () => {
  const onPick = vi.fn();
  const person = personNamed("Shop");
  const view = render(
    <SearchPeople
      {...({
        model: {
          person: null,
          addressOnly: false,
          resting: false,
          restingPeople: [{ person, from: 1, to: 0 }],
        },
        beside: { people: () => [person] },
        open: null,
        words: "desk",
        onPick,
      } as unknown as Parameters<typeof SearchPeople>[0])}
    />,
  );
  const item = screen.getByRole("listitem");
  expect(item.textContent).toContain("Shop");
  expect(item.textContent).toContain("bücher.invalid");
  expect(item.textContent).not.toContain("xn--");
  fireEvent.click(within(item).getByRole("button"));
  expect(onPick).toHaveBeenCalledWith(person, "any");
  view.unmount();
});
