/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AgendaRow } from "@ohmail/ui/calendar";

afterEach(cleanup);

describe("modifier presses on the agenda row", () => {
  it("leaves Alt, Control and Meta presses to the browser: no opening, onKeyDown each time", () => {
    const onOpen = vi.fn(),
      onKeyDown = vi.fn();
    render(
      <AgendaRow
        mark={{ kind: "outlined" }}
        title="Visit"
        time="10:00"
        onOpen={onOpen}
        onKeyDown={onKeyDown}
      />,
    );
    const row = screen.getByRole("button", { name: /Visit/ });
    expect(fireEvent.keyDown(row, { key: " ", altKey: true })).toBe(true);
    expect(fireEvent.keyDown(row, { key: " ", ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(row, { key: "Enter", altKey: true })).toBe(true);
    expect(fireEvent.keyDown(row, { key: "Enter", metaKey: true })).toBe(true);
    expect(onKeyDown).toHaveBeenCalledTimes(4);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("still opens by a plain Enter", () => {
    const onOpen = vi.fn(),
      onKeyDown = vi.fn();
    render(
      <AgendaRow
        mark={{ kind: "outlined" }}
        title="Visit"
        time="10:00"
        onOpen={onOpen}
        onKeyDown={onKeyDown}
      />,
    );
    const row = screen.getByRole("button", { name: /Visit/ });
    expect(fireEvent.keyDown(row, { key: "Enter" })).toBe(false);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
