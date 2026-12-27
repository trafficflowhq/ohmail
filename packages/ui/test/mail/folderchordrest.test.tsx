/** @vitest-environment jsdom */
// MODIFIED ENTER STAYS WITH THE BROWSER: Ctrl, Command, Alt and Shift with Enter belong to the browser, not the app.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MovePickerFolders } from "../../src/mail/Lists/MovePicker.js";
import { FolderFold } from "../../src/mail/Lists/FolderFold.js";

afterEach(cleanup);

const work = { id: "work", name: "work" };

const chords = [
  ["control held", { ctrlKey: true }],
  ["command held", { metaKey: true }],
  ["alt held", { altKey: true }],
  ["shift held", { shiftKey: true }],
] as const;

describe("the Move menu's find line", () => {
  it.each(chords)("an Enter with %s moves nothing and stays with the browser", (_situation, chord) => {
    const onMove = vi.fn();
    render(
      <MovePickerFolders
        find={{ label: "Move find line", value: "w" }}
        folders={[{ id: "past", name: "past", disabled: true }, work]}
        onMove={onMove}
      />,
    );
    const line = screen.getByRole("textbox", { name: "Move find line" });
    expect(fireEvent.keyDown(line, { key: "Enter", ...chord })).toBe(true);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("a plain Enter moves to the work folder once, a repeat moves nothing more", () => {
    const onMove = vi.fn();
    render(
      <MovePickerFolders
        find={{ label: "Move find line", value: "w" }}
        folders={[{ id: "past", name: "past", disabled: true }, work]}
        onMove={onMove}
      />,
    );
    const line = screen.getByRole("textbox", { name: "Move find line" });
    expect(fireEvent.keyDown(line, { key: "Enter" })).toBe(false);
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove).toHaveBeenCalledWith("work");
    expect(fireEvent.keyDown(line, { key: "Enter", repeat: true })).toBe(false);
    expect(onMove).toHaveBeenCalledTimes(1);
  });
});

describe("the sidebar fold's find line", () => {
  it.each(chords)("an Enter with %s opens nothing and stays with the browser", (_situation, chord) => {
    const onOpen = vi.fn();
    render(
      <FolderFold
        label="All folders"
        find={{ label: "Fold find line", value: "w" }}
        groups={[{ folders: [work] }]}
        onOpen={onOpen}
      />,
    );
    const line = screen.getByRole("textbox", { name: "Fold find line" });
    expect(fireEvent.keyDown(line, { key: "Enter", ...chord })).toBe(true);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("a plain Enter opens the work folder once, a repeat opens nothing more", () => {
    const onOpen = vi.fn();
    render(
      <FolderFold
        label="All folders"
        find={{ label: "Fold find line", value: "w" }}
        groups={[{ folders: [work] }]}
        onOpen={onOpen}
      />,
    );
    const line = screen.getByRole("textbox", { name: "Fold find line" });
    expect(fireEvent.keyDown(line, { key: "Enter" })).toBe(false);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith("work");
    expect(fireEvent.keyDown(line, { key: "Enter", repeat: true })).toBe(false);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("Escape still empties the line", () => {
    const onChange = vi.fn();
    render(
      <FolderFold
        label="All folders"
        find={{ label: "Fold find line", value: "w", onChange }}
        groups={[{ folders: [work] }]}
      />,
    );
    const line = screen.getByRole("textbox", { name: "Fold find line" });
    expect(fireEvent.keyDown(line, { key: "Escape" })).toBe(false);
    expect(onChange).toHaveBeenCalledWith("");
  });
});
