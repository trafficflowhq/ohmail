/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ColumnHandle } from "@ohmail/ui/mail";

afterEach(cleanup);

describe("ColumnHandle with Alt held on Home and End", () => {
  const handle = () => screen.getByRole("separator", { name: "Width" });

  it("leaves Alt presses on Home and End to the browser", () => {
    const onChange = vi.fn();
    render(<ColumnHandle column="list" label="Width" value={320} min={200} max={500} onChange={onChange} />);
    handle().focus();
    expect(fireEvent.keyDown(handle(), { key: "Home", altKey: true, cancelable: true })).toBe(true);
    handle().focus();
    expect(fireEvent.keyDown(handle(), { key: "End", altKey: true, cancelable: true })).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(handle());
  });

  it("still answers the plain End with the far edge", () => {
    const onChange = vi.fn();
    render(<ColumnHandle column="list" label="Width" value={320} min={200} max={500} onChange={onChange} />);
    handle().focus();
    expect(fireEvent.keyDown(handle(), { key: "End", cancelable: true })).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toBe(500);
  });
});
