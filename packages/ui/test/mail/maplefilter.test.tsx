/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MovePicker } from "../../src/mail/Lists/MovePicker.js";

afterEach(cleanup);

describe("MovePicker keyboard", () => {
  const places = [{ id: "news", label: "News" }];
  const folders = [{ id: "a", name: "A" }];

  it("reaches the find line with Tab from a row, and Tab from the line closes", () => {
    const onClose = vi.fn();
    const onMove = vi.fn();
    render(
      <MovePicker
        open
        onClose={onClose}
        label="Move"
        title="Move"
        places={places}
        folders={folders}
        find={{ label: "Find", value: "", onChange: vi.fn() }}
        onMove={onMove}
      />,
    );
    const menu = screen.getByRole("menu", { name: "Move" });
    const news = within(menu).getByRole("menuitem", { name: "News" });
    news.focus();
    fireEvent.keyDown(news, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Find" }));
    expect(onClose).not.toHaveBeenCalled();
    expect(onMove).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Find" }), { key: "Tab" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("without a find line, an arrow moves on and Tab there closes", () => {
    const onClose = vi.fn();
    render(<MovePicker open onClose={onClose} label="Move" title="Move" places={places} folders={folders} />);
    const menu = screen.getByRole("menu", { name: "Move" });
    const news = within(menu).getByRole("menuitem", { name: "News" });
    news.focus();
    fireEvent.keyDown(news, { key: "ArrowDown" });
    expect(document.activeElement).toBe(within(menu).getByRole("menuitem", { name: "A" }));
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
