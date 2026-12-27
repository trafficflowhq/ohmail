/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FolderFold } from "../../src/mail/Lists/FolderFold.js";

afterEach(cleanup);

describe("find line with the key held down", () => {
  it("only the first press opens, even when the match changes", () => {
    const onOpen = vi.fn();
    const change = vi.fn();
    const tree = (id: string, name: string) => (
      <FolderFold
        label="Folders"
        groups={[{ folders: [{ id, name }] }]}
        onOpen={onOpen}
        find={{ label: "Find", value: "w", onChange: change }}
      />
    );
    const { rerender } = render(tree("work", "Work"));
    const line = screen.getByLabelText("Find");
    line.focus();
    const first = fireEvent.keyDown(line, { key: "Enter" });
    const second = fireEvent.keyDown(line, { key: "Enter", repeat: true });
    // The list changes under a held key: still only the first press counts.
    rerender(tree("water", "Water"));
    const third = fireEvent.keyDown(line, { key: "Enter", repeat: true });
    expect(first).toBe(false);
    expect(second).toBe(false);
    expect(third).toBe(false);
    expect(onOpen.mock.calls).toEqual([["work"]]);
    // A fresh, non-repeating press opens the new match once.
    fireEvent.keyDown(line, { key: "Enter" });
    expect(onOpen.mock.calls).toEqual([["work"], ["water"]]);
  });
});
