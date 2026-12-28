/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Seg } from "../../src/base/index.js";

afterEach(cleanup);

/** Three recent years, newest first, the way history's head lists them. */
const ALL_YEARS = [2026, 2025, 2024].map((year) => ({ value: `y:${year}`, label: `${year}` }));
const WITHOUT_OLDEST = ALL_YEARS.slice(0, 2);

describe("Seg keeps the keyboard place when a year drops out of history", () => {
  it("moves to the pressed year when the focused one goes away", () => {
    const onChange = vi.fn();
    const { rerender } = render(<Seg label="Years" options={ALL_YEARS} value="y:2024" onChange={onChange} />);
    screen.getByRole("button", { name: "2024" }).focus();
    rerender(<Seg label="Years" options={WITHOUT_OLDEST} value="y:2025" onChange={onChange} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "2025" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("falls to the newest year when the undated selection presses none", () => {
    const onChange = vi.fn();
    const { rerender } = render(<Seg label="Years" options={ALL_YEARS} value="y:2024" onChange={onChange} />);
    screen.getByRole("button", { name: "2024" }).focus();
    rerender(<Seg label="Years" options={WITHOUT_OLDEST} value="y:" onChange={onChange} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "2026" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("leaves the focus where it stands when the focused year survives", () => {
    const onChange = vi.fn();
    const { rerender } = render(<Seg label="Years" options={ALL_YEARS} value="y:2026" onChange={onChange} />);
    screen.getByRole("button", { name: "2026" }).focus();
    rerender(<Seg label="Years" options={WITHOUT_OLDEST} value="y:2025" onChange={onChange} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "2026" }));
    expect(onChange).not.toHaveBeenCalled();
  });
});
