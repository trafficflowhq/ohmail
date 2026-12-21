/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { letter } from "../reader/support/mail.js";
import { listSeat } from "./list-seat.js";

// React can bail out of a redundant month update in jsdom. Observe the request
// itself while leaving the real state and the search transition in place.
const months = vi.hoisted(() => vi.fn());
vi.mock("react", async (load) => {
  const react = await load<typeof import("react")>();
  return {
    ...react,
    useState(initial: unknown) {
      const [value, set] = react.useState(initial);
      const update = react.useCallback(
        (next: unknown) => {
          if (typeof next === "string" && /^\d{4}-\d{2}$/.test(next)) months(next);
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
