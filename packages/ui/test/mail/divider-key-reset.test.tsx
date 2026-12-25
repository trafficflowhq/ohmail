/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ColumnHandle } from "../../src/mail/index.js";

afterEach(cleanup);

const WIDTHS = { column: "rail" as const, label: "Sidebar width", value: 290, min: 200, max: 500 };

describe("a divider's reset from the keyboard", () => {
  it("gives the theme's own width from a lone Enter, once, and keeps the focus", () => {
    const onChange = vi.fn();
    const onReset = vi.fn();
    render(<ColumnHandle {...WIDTHS} onChange={onChange} onReset={onReset} />);
    const handle = screen.getByRole("separator", { name: "Sidebar width" });
    expect(handle.getAttribute("aria-keyshortcuts")).toBe("Enter");
    handle.focus();
    /* Consume the press, then hold the key down: the reset happens once, not again. */
    expect(fireEvent.keyDown(handle, { key: "Enter" })).toBe(false);
    fireEvent.keyDown(handle, { key: "Enter", repeat: true });
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(handle);
    fireEvent.doubleClick(handle);
    expect(onReset).toHaveBeenCalledTimes(2);
  });

  it("takes a modified, composing, held or already refused press as none of its own", () => {
    const onChange = vi.fn();
    const onReset = vi.fn();
    render(<ColumnHandle {...WIDTHS} onChange={onChange} onReset={onReset} />);
    const handle = screen.getByRole("separator", { name: "Sidebar width" });
    expect(fireEvent.keyDown(handle, { key: "Enter", ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(handle, { key: "Enter", isComposing: true })).toBe(true);
    expect(fireEvent.keyDown(handle, { key: "229" })).toBe(true);
    /* A press someone else already refused is not this handle's either. */
    const refused = (event: Event) => event.preventDefault();
    handle.addEventListener("keydown", refused);
    fireEvent.keyDown(handle, { key: "Enter" });
    handle.removeEventListener("keydown", refused);
    expect(onReset).not.toHaveBeenCalled();
    /* The width keys carry on. */
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(onChange.mock.calls.map((call) => call[0])).toEqual([306]);
  });

  it("consumes no Enter and names no shortcut when there is no reset to give", () => {
    const onChange = vi.fn();
    render(<ColumnHandle {...WIDTHS} onChange={onChange} />);
    const handle = screen.getByRole("separator", { name: "Sidebar width" });
    expect(handle.getAttribute("aria-keyshortcuts")).toBe(null);
    expect(fireEvent.keyDown(handle, { key: "Enter" })).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });
});
