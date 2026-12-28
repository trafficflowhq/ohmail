/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MovePickerFolders } from "../../src/mail/index.js";

afterEach(cleanup);

const find = { label: "Find", value: "Tax", onChange: () => undefined };

describe("MovePickerFolders filing compass", () => {
  it("describes the folder Enter will take, and follows the first enabled one", () => {
    const onChange = vi.fn();
    const onMove = vi.fn();
    const { rerender } = render(
      <MovePickerFolders
        folders={[
          { id: "home", name: "Tax", path: "Home/Tax", disabled: true },
          { id: "work", name: "Tax", path: "Work/Tax" },
        ]}
        find={{ ...find, onChange }}
        onMove={onMove}
      />,
    );
    const line = screen.getByRole("textbox", { name: "Find", description: "Work/Tax" });
    line.focus();
    fireEvent.keyDown(line, { key: "Enter" });
    expect(onMove).toHaveBeenCalledWith("work");
    rerender(
      <MovePickerFolders
        folders={[
          { id: "home", name: "Tax", path: "Home/Tax" },
          { id: "work", name: "Tax", path: "Work/Tax" },
        ]}
        find={{ ...find, onChange }}
        onMove={onMove}
      />,
    );
    const again = screen.getByRole("textbox", { name: "Find", description: "Home/Tax" });
    expect(document.activeElement).toBe(again);
    fireEvent.keyDown(again, { key: "Enter" });
    expect(onMove).toHaveBeenCalledTimes(2);
    expect(onMove).toHaveBeenLastCalledWith("home");
  });

  it("carries no description and moves nowhere while every folder is disabled", () => {
    const onChange = vi.fn();
    const onMove = vi.fn();
    render(
      <MovePickerFolders
        folders={[
          { id: "home", name: "Tax", path: "Home/Tax", disabled: true },
          { id: "work", name: "Tax", path: "Work/Tax", disabled: true },
        ]}
        find={{ ...find, onChange }}
        onMove={onMove}
      />,
    );
    const line = screen.getByRole("textbox", { name: "Find" });
    expect(line.getAttribute("aria-describedby")).toBeNull();
    expect(line.getAttribute("aria-description")).toBeNull();
    fireEvent.keyDown(line, { key: "Enter" });
    expect(onMove).not.toHaveBeenCalled();
  });
});
