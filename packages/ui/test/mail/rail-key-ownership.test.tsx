/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FolderFold } from "../../src/mail/Lists/FolderFold.js";
import { RailField } from "../../src/mail/Shell/RailField.js";
import { ColumnHandle } from "../../src/mail/Shell/ColumnHandle.js";

afterEach(cleanup);

describe("keys the page has already taken", () => {
  it("a refused Enter or Home commits, opens and resizes nothing", () => {
    const onOpen = vi.fn();
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const onChange = vi.fn();
    render(
      <div
        onKeyDownCapture={(event) => {
          if (event.key === "Enter" || event.key === "Home") event.preventDefault();
        }}
      >
        <FolderFold
          label="Folders"
          groups={[{ folders: [{ id: "work", name: "Work" }] }]}
          onOpen={onOpen}
          find={{ label: "Find", value: "w" }}
        />
        <RailField label="Name" value="Work" onCommit={onCommit} onCancel={onCancel} />
        <ColumnHandle column="list" label="Width" min={200} max={500} value={320} onChange={onChange} />
      </div>,
    );
    fireEvent.keyDown(screen.getByLabelText("Find"), { key: "Enter" });
    fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Enter" });
    fireEvent.keyDown(screen.getByRole("separator", { name: "Width" }), { key: "Home" });
    expect(onOpen).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("composition keys pass the divider on, a held arrow still moves it", () => {
    const onChange = vi.fn();
    render(<ColumnHandle column="list" label="Width" min={200} max={500} value={320} onChange={onChange} />);
    const handle = screen.getByRole("separator", { name: "Width" });
    expect(fireEvent.keyDown(handle, { key: "ArrowRight", isComposing: true })).toBe(true);
    expect(fireEvent.keyDown(handle, { key: "End", keyCode: 229 })).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(handle, { key: "ArrowRight", repeat: true })).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(336);
  });
});
