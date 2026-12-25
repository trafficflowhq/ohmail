/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AgendaRow } from "@ohmail/ui/calendar";

afterEach(cleanup);

describe("the Space scroll and the agenda row", () => {
  it("leaves Shift+Space to the page scroll: it reaches onKeyDown once and opens nothing", () => {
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
    const notCancelled = fireEvent.keyDown(row, { key: " ", shiftKey: true });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(notCancelled).toBe(true);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("still opens by plain Space and by Enter, each cancelling the press once", () => {
    const onOpen = vi.fn();
    render(<AgendaRow mark={{ kind: "outlined" }} title="Visit" time="10:00" onOpen={onOpen} />);
    const row = screen.getByRole("button", { name: /Visit/ });
    expect(fireEvent.keyDown(row, { key: " " })).toBe(false);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(fireEvent.keyDown(row, { key: "Enter" })).toBe(false);
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it("lets a onKeyDown that cancels Space keep the opening away", () => {
    const onOpen = vi.fn(),
      onKeyDown = vi.fn((event) => event.preventDefault());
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
    expect(fireEvent.keyDown(row, { key: " " })).toBe(false);
    expect(onOpen).not.toHaveBeenCalled();
  });
});
