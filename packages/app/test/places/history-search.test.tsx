/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { letter } from "../reader/support/mail.js";
import { listSeat } from "./list-seat.js";

// Observe the month a list asks to show, in the shape it is asked in today: the month
// wrapped in a fresh object, so a press commits even where the month stands. The real
// state and the search transition stay in place.
const months = vi.hoisted(() => vi.fn());
vi.mock("react", async (load) => {
  const react = await load<typeof import("react")>();
  return {
    ...react,
    useState(initial: unknown) {
      const [value, set] = react.useState(initial);
      const update = react.useCallback(
        (next: unknown) => {
          if (next !== null && typeof next === "object" && "month" in next) {
            const month = (next as { month: unknown }).month;
            if (typeof month === "string" && /^\d{4}-\d{2}$/.test(month)) months(month);
          }
          set(next);
        },
        [set],
      );
      return [value, update];
    },
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("keeps the visible month steady through a History search transition", async () => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return new DOMRect(0, 0, 300, this.matches(".oh-row") ? 60 : 0);
  });
  listSeat({
    first: "#/history",
    letters: [letter("one", { subject: "Oranges" }), letter("two", { subject: "Lemons" })],
  });
  const field = await screen.findByRole("textbox", { name: "Search History" });
  expect(screen.getByText("Lemons")).toBeTruthy();
  expect(months).toHaveBeenCalledWith("2026-11");
  months.mockClear();
  fireEvent.change(field, { target: { value: "Orange" } });
  await waitFor(() => expect(screen.queryByText("Lemons")).toBeNull());
  expect(document.querySelector('.oh-row[data-id="one"]')).not.toBeNull();
  expect(months).not.toHaveBeenCalled();
});
