/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ColumnHandle } from "@ohmail/ui/mail";

afterEach(cleanup);

describe("ColumnHandle with the Alt arrows", () => {
  const handle = () => screen.getByRole("separator", { name: "Width" });

  it("lets the Alt arrows go to the browser and never changes the width", () => {
    const onChange = vi.fn();
    render(<ColumnHandle column="list" label="Width" value={320} min={200} max={500} onChange={onChange} />);
    handle().focus();
    expect(fireEvent.keyDown(handle(), { key: "ArrowLeft", altKey: true, cancelable: true })).toBe(true);
    expect(fireEvent.keyDown(handle(), { key: "ArrowRight", altKey: true, cancelable: true })).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps the plain keys: each cancels the press and asks for its width", () => {
    const onChange = vi.fn();
    render(<ColumnHandle column="list" label="Width" value={320} min={200} max={500} onChange={onChange} />);
    handle().focus();
    expect(fireEvent.keyDown(handle(), { key: "ArrowLeft", cancelable: true })).toBe(false);
    expect(fireEvent.keyDown(handle(), { key: "ArrowRight", cancelable: true })).toBe(false);
    expect(fireEvent.keyDown(handle(), { key: "Home", cancelable: true })).toBe(false);
    expect(fireEvent.keyDown(handle(), { key: "End", cancelable: true })).toBe(false);
    // A quick second press steps from the width the first one asked for.
    expect(onChange.mock.calls.map((c) => c[0])).toEqual([304, 320, 200, 500]);
  });
});
