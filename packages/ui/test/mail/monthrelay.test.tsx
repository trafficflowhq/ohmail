/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MonthRail, type MonthRailEntry } from "../../src/mail/index.js";

afterEach(cleanup);

/* The two shapes the rail takes when the list scrolls from one year into the next. */
const atDecember = [
  { id: "y:2026", label: "2026", year: true },
  { id: "m:2026-12", label: "Dec", title: "December 2026" },
  { id: "y:2025", label: "2025", year: true },
] as const satisfies readonly MonthRailEntry[];
const atJanuary = [
  { id: "y:2026", label: "2026", year: true },
  { id: "y:2025", label: "2025", year: true },
  { id: "m:2025-01", label: "Jan", title: "January 2025" },
] as const satisfies readonly MonthRailEntry[];

describe("MonthRail focus when scrolling replaces the months", () => {
  it("carries the keys from a month step that is gone to the new current month", () => {
    const onPick = vi.fn();
    const { rerender } = render(
      <MonthRail label="Month" entries={atDecember} current="m:2026-12" onPick={onPick}>
        <p>the rows</p>
      </MonthRail>,
    );
    const dec = screen.getByRole("button", { name: "December 2026" });
    dec.focus();
    expect(document.activeElement).toBe(dec);
    rerender(
      <MonthRail label="Month" entries={atJanuary} current="m:2025-01" onPick={onPick}>
        <p>the rows</p>
      </MonthRail>,
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "January 2025" }));
    expect(onPick).not.toHaveBeenCalled();
  });

  it("keeps the keys where the step survives the change", () => {
    const { rerender } = render(
      <MonthRail label="Month" entries={atJanuary} current="m:2025-01">
        <p>the rows</p>
      </MonthRail>,
    );
    const year = screen.getByRole("button", { name: "2025" });
    year.focus();
    rerender(
      <MonthRail label="Month" entries={atDecember} current="m:2026-12">
        <p>the rows</p>
      </MonthRail>,
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "2025" }));
  });

  it("leaves focus alone when no step is current", () => {
    const { rerender } = render(
      <MonthRail label="Month" entries={atDecember} current="m:2026-12">
        <p>the rows</p>
      </MonthRail>,
    );
    const year = screen.getByRole("button", { name: "2025" });
    year.focus();
    rerender(
      <MonthRail label="Month" entries={atJanuary}>
        <p>the rows</p>
      </MonthRail>,
    );
    expect(document.activeElement).toBe(year);
  });
});
