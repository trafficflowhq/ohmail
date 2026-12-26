/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ColumnHandle } from "../../src/mail/Shell/ColumnHandle.js";

afterEach(cleanup);

describe("ColumnHandle with the Command arrows", () => {
  const handle = () => screen.getByRole("separator", { name: "Width" });

  it("lets the Command arrows go to the system and never changes the width", () => {
    const onChange = vi.fn();
    render(<ColumnHandle column="list" label="Width" value={320} min={200} max={500} onChange={onChange} />);
    handle().focus();
    expect(fireEvent.keyDown(handle(), { key: "ArrowLeft", metaKey: true, cancelable: true })).toBe(true);
    expect(fireEvent.keyDown(handle(), { key: "ArrowRight", metaKey: true, cancelable: true })).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps the plain right arrow: it cancels the press and asks for a wider column", () => {
    const onChange = vi.fn();
    render(<ColumnHandle column="list" label="Width" value={320} min={200} max={500} onChange={onChange} />);
    handle().focus();
    expect(fireEvent.keyDown(handle(), { key: "ArrowRight", cancelable: true })).toBe(false);
    expect(onChange.mock.calls.map((c) => c[0])).toEqual([336]);
  });
});
