/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RailField } from "../../src/mail/Shell/RailField.js";

afterEach(cleanup);

describe("a modifier held with Enter in the name field", () => {
  it("Ctrl, Alt, Meta and Shift with Enter leave the field and commit nothing", () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    render(<RailField label="Name" value=" Work " onCommit={onCommit} onCancel={onCancel} />);
    const field = screen.getByRole("textbox", { name: "Name" });
    expect(fireEvent.keyDown(field, { key: "Enter", ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(field, { key: "Enter", altKey: true })).toBe(true);
    expect(fireEvent.keyDown(field, { key: "Enter", metaKey: true })).toBe(true);
    expect(fireEvent.keyDown(field, { key: "Enter", shiftKey: true })).toBe(true);
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("a plain Enter after them still commits the trimmed name", () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    render(<RailField label="Name" value=" Work " onCommit={onCommit} onCancel={onCancel} />);
    const field = screen.getByRole("textbox", { name: "Name" });
    expect(fireEvent.keyDown(field, { key: "Enter" })).toBe(false);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("Work");
    expect(onCancel).not.toHaveBeenCalled();
  });
});
