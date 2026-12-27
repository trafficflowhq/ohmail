/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MonthRail, type MonthRailEntry } from "../../src/mail/index.js";

afterEach(cleanup);

/* The rail with months and the undated tail, and the same rail once it steps by years alone. */
const months = [
  { id: "y:2026", label: "2026", year: true },
  { id: "y:2025", label: "2025", year: true },
  { id: "m:none", label: "No date" },
] as const satisfies readonly MonthRailEntry[];
const yearsOnly = [
  { id: "y:2026", label: "2026", year: true },
  { id: "y:2025", label: "2025", year: true },
] as const satisfies readonly MonthRailEntry[];

describe("MonthRail focus when the undated step gives way to years", () => {
  it("carries the keys from the undated tail to the last remaining year", () => {
    const onPick = vi.fn();
    const { rerender } = render(
      <MonthRail label="Year" entries={months} current="m:none" onPick={onPick}>
        <p>the rows</p>
      </MonthRail>,
    );
    const undated = screen.getByRole("button", { name: "No date" });
    undated.focus();
    expect(document.activeElement).toBe(undated);
    rerender(
      <MonthRail label="Year" entries={yearsOnly} onPick={onPick}>
        <p>the rows</p>
      </MonthRail>,
    );
    const last = screen.getByRole("button", { name: "2025" });
    expect(document.activeElement).toBe(last);
    expect(last.getAttribute("aria-current")).toBeNull();
    expect(onPick).not.toHaveBeenCalled();
  });

  it("keeps the keys where the year step survives the change", () => {
    const onPick = vi.fn();
    const { rerender } = render(
      <MonthRail label="Year" entries={months} current="m:none" onPick={onPick}>
        <p>the rows</p>
      </MonthRail>,
    );
    const year = screen.getByRole("button", { name: "2026" });
    year.focus();
    rerender(
      <MonthRail label="Year" entries={yearsOnly} onPick={onPick}>
        <p>the rows</p>
      </MonthRail>,
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "2026" }));
    expect(onPick).not.toHaveBeenCalled();
  });
});
