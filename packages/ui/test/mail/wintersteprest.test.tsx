/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MonthRail, type MonthRailEntry } from "../../src/mail/index.js";

afterEach(cleanup);

const december = [
  { id: "y:2026", label: "2026", year: true },
  { id: "m:2026-12", label: "Dec", title: "December 2026" },
] as const satisfies readonly MonthRailEntry[];

describe("the rail keeps the keyboard when the last month steps vanish", () => {
  it("moves the place from the vanished step to the tabbable row", () => {
    const onPick = vi.fn();
    const rows = (
      <div className="holder">
        <div className="oh-row-open" tabIndex={-1} />
        <div className="oh-row-open" tabIndex={0} />
      </div>
    );
    const { rerender } = render(
      <MonthRail label="Month" entries={december} current="m:2026-12" onPick={onPick}>
        {rows}
      </MonthRail>,
    );
    screen.getByRole("button", { name: "December 2026" }).focus();
    rerender(
      <MonthRail label="Month" entries={[]} onPick={onPick}>
        {rows}
      </MonthRail>,
    );
    const found = document.querySelectorAll<HTMLElement>(".oh-row-open");
    expect(document.activeElement).toBe(found[1]);
    expect(onPick).not.toHaveBeenCalled();
  });

  it("falls back to the untabbable row when it is the only one left", () => {
    const { rerender } = render(
      <MonthRail label="Month" entries={december} current="m:2026-12">
        <div className="oh-row-open" tabIndex={-1} />
      </MonthRail>,
    );
    screen.getByRole("button", { name: "December 2026" }).focus();
    rerender(
      <MonthRail label="Month" entries={[]}>
        <div className="oh-row-open" tabIndex={-1} />
      </MonthRail>,
    );
    expect(document.activeElement).toBe(document.querySelector<HTMLElement>(".oh-row-open"));
  });

  it("keeps the keys on the row that had them, whatever its tab order", () => {
    const { rerender } = render(
      <MonthRail label="Month" entries={december} current="m:2026-12">
        <div className="oh-row-open" tabIndex={-1} />
        <div className="oh-row-open" tabIndex={0} />
      </MonthRail>,
    );
    const before = document.querySelectorAll<HTMLElement>(".oh-row-open");
    expect(before[0].tabIndex).toBe(-1);
    expect(before[1].tabIndex).toBe(0);
    before[0].focus();
    expect(document.activeElement).toBe(before[0]);
    rerender(
      <MonthRail label="Month" entries={[]}>
        <div className="oh-row-open" tabIndex={-1} />
        <div className="oh-row-open" tabIndex={0} />
      </MonthRail>,
    );
    expect(document.activeElement).toBe(before[0]);
  });
});
