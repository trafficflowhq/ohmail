/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { TodayList, type TodayListRow } from "@ohmail/ui/calendar";

afterEach(cleanup);

function listOf(
  titles: readonly string[],
  kind: "today" | "coming",
  press: (id: string) => () => void,
): TodayListRow[] {
  return titles.map((title) => ({
    id: title.toLowerCase(),
    mark: { kind: "outlined" } as const,
    time: "10:00",
    title,
    onPress: press(title.toLowerCase()),
  }));
}

describe("when a meeting disappears from the day's list", () => {
  for (const kind of ["today", "coming"] as const) {
    it(`in ${kind} the place stays on the row that survives, and nothing is pressed`, () => {
      const presses = { lunch: vi.fn(), train: vi.fn() };
      const rowsOf = (titles: readonly string[]) =>
        listOf(titles, kind, (id) => (id === "lunch" ? presses.lunch : presses.train));
      const { rerender } = render(<TodayList kind={kind} label="Plans" rows={rowsOf(["Lunch", "Train"])} />);
      const lunch = screen.getByRole("button", { name: /Lunch/ });
      lunch.focus();
      expect(document.activeElement).toBe(lunch);
      rerender(<TodayList kind={kind} label="Plans" rows={rowsOf(["Train"])} />);
      const train = screen.getByRole("button", { name: /Train/ });
      expect(train).toBe(document.activeElement);
      expect(presses.lunch).not.toHaveBeenCalled();
      expect(presses.train).not.toHaveBeenCalled();
    });
  }

  it("a place taken outside the list keeps it while a row leaves", () => {
    const rows = () => listOf(["Lunch"], "today", () => vi.fn());
    const { rerender } = render(
      <>
        <TodayList kind="today" label="Plans" heading={{ title: "Plans" }} rows={rows()} />
        <button type="button">Elsewhere</button>
      </>,
    );
    const other = screen.getByRole("button", { name: "Elsewhere" });
    screen.getByRole("button", { name: /Lunch/ }).focus();
    other.focus();
    expect(document.activeElement).toBe(other);
    rerender(
      <>
        <TodayList kind="today" label="Plans" heading={{ title: "Plans" }} rows={[]} />
        <button type="button">Elsewhere</button>
      </>,
    );
    expect(document.activeElement).toBe(other);
  });
});
