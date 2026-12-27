/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RailField } from "../../src/mail/Shell/RailField.js";

afterEach(cleanup);

describe("a held key and the fresh name field", () => {
  it("Enter and Escape held from opening the field commit and cancel nothing", () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    render(<RailField label="Name" value=" Work " onCommit={onCommit} onCancel={onCancel} />);
    const field = screen.getByRole("textbox", { name: "Name" });
    expect(fireEvent.keyDown(field, { key: "Enter", repeat: true })).toBe(false);
    expect(fireEvent.keyDown(field, { key: "Escape", repeat: true })).toBe(false);
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("a plain Enter commits the trimmed name and cancels nothing", () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    render(<RailField label="Name" value=" Work " onCommit={onCommit} onCancel={onCancel} />);
    const field = screen.getByRole("textbox", { name: "Name" });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("Work");
    expect(onCancel).not.toHaveBeenCalled();
  });
});
