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

const first = { name: "sam a", address: "a@example.invalid", count: 7, lastAt: 0 };
const second = { name: "sam b", address: "b@example.invalid", count: 9, lastAt: 0 };

function rendered(onPick: (p: unknown, dir: string) => void) {
  return render(
    <SearchPeople
      {...({
        model: {
          person: null,
          addressOnly: false,
          resting: false,
          restingPeople: [{ person: second, from: 2, to: 0 }],
        },
        beside: { people: () => [first, second] },
        open: { key: "from", value: "sam" },
        words: "",
        sideMatches: () => [first, second],
        onPick,
      } as unknown as Parameters<typeof SearchPeople>[0])}
    />,
  );
}

it("a typed match missing from the overview shows no invented 0 to and picks with the typed side", () => {
  const onPick = vi.fn();
  rendered(onPick);
  const items = screen.getAllByRole("listitem");
  const uncounted = items.find((item) => item.textContent?.includes("sam a"));
  expect(uncounted).toBeDefined();
  expect(uncounted?.textContent).not.toContain("0 to");
  fireEvent.click(within(uncounted!).getByRole("button"));
  expect(onPick).toHaveBeenCalledWith(first, "from");
});

it("a typed match with counts still says the from total", () => {
  rendered(vi.fn());
  const counted = screen.getAllByRole("listitem").find((item) => item.textContent?.includes("sam b"));
  expect(counted?.textContent).toContain("2 from");
});
