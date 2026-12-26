/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MovePickerFolders } from "../../src/mail/index.js";

afterEach(cleanup);

const work = [{ id: "work", name: "Work" }];

describe("MovePickerFolders announcement", () => {
  it("says a missing folder in a status that stays put, and Enter moves nothing there", () => {
    const onMove = vi.fn();
    const onChange = vi.fn();
    const { rerender } = render(
      <MovePickerFolders folders={work} find={{ label: "Find", value: "", onChange }} onMove={onMove} />,
    );
    const line = screen.getByRole("textbox", { name: "Find" });
    line.focus();
    rerender(
      <MovePickerFolders
        folders={[]}
        find={{ label: "Find", value: "zz", onChange, none: "No folder of that name" }}
        onMove={onMove}
      />,
    );
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("No folder of that name");
    expect(screen.getAllByText("No folder of that name")).toHaveLength(1);
    expect(document.activeElement).toBe(line);
    fireEvent.keyDown(line, { key: "Enter" });
    expect(onMove).not.toHaveBeenCalled();
  });

  it("empties the same status once folders return, and Enter then takes the first", () => {
    const onMove = vi.fn();
    const onChange = vi.fn();
    const find = { label: "Find", value: "zz", onChange, none: "No folder of that name" };
    const { rerender } = render(<MovePickerFolders folders={[]} find={find} onMove={onMove} />);
    expect(screen.getByRole("status").textContent).toContain("No folder of that name");
    rerender(<MovePickerFolders folders={work} find={{ ...find, value: "W" }} onMove={onMove} />);
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Find" }), { key: "Enter" });
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove).toHaveBeenCalledWith("work");
  });

  it("has no status wrapper where no no-match copy was given", () => {
    const onMove = vi.fn();
    const onChange = vi.fn();
    render(
      <MovePickerFolders folders={work} find={{ label: "Find", value: "", onChange }} onMove={onMove} />,
    );
    expect(screen.queryByRole("status")).toBeNull();
  });
});
