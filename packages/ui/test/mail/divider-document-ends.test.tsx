/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ColumnHandle } from "@ohmail/ui/mail";

afterEach(cleanup);

describe("ColumnHandle with Ctrl or Meta on Home and End", () => {
  const handle = () => screen.getByRole("separator", { name: "Width" });

  it("leaves Ctrl and Meta presses on Home and End to the document", () => {
    const onChange = vi.fn();
    render(<ColumnHandle column="list" label="Width" value={320} min={200} max={500} onChange={onChange} />);
    handle().focus();
    expect(fireEvent.keyDown(handle(), { key: "Home", ctrlKey: true, cancelable: true })).toBe(true);
    expect(fireEvent.keyDown(handle(), { key: "End", ctrlKey: true, cancelable: true })).toBe(true);
    expect(fireEvent.keyDown(handle(), { key: "Home", metaKey: true, cancelable: true })).toBe(true);
    expect(fireEvent.keyDown(handle(), { key: "End", metaKey: true, cancelable: true })).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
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
