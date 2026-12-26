/** @vitest-environment jsdom */
/**
 * WHEN THE FOLDER FIND FILTERS EVERYTHING AWAY, THE WORDS THAT REPLACE THE TREE ARE SAID: the "No matches" line
 * stands as a status the screen reader hears when the result empties, and the find line keeps the typed name.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FolderFold } from "../../src/mail/Lists/FolderFold.js";

afterEach(cleanup);

const WORK = { id: "w", name: "Work" };

function tree(value: string, folders: readonly { id: string; name: string }[]) {
  return (
    <FolderFold
      label="Folders"
      find={{ label: "Find", value, onChange: () => {} }}
      groups={[{ folders }]}
      none="No matches"
    />
  );
}

describe("the folder fold when the find leaves nothing", () => {
  it("says the empty result as a status while the find line keeps focus", async () => {
    const { rerender } = render(tree("W", [WORK]));
    const line = screen.getByRole("textbox", { name: "Find" });
    line.focus();
    rerender(tree("Wz", []));
    await vi.waitFor(() => {
      const status = screen.getByRole("status");
      expect(status.textContent).toBe("No matches");
      expect(status.querySelector('[aria-hidden="true"]')).toBeNull();
    });
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Find" }));
  });

  it("is gone again once a folder matches the name", () => {
    const { rerender } = render(tree("W", [WORK]));
    rerender(tree("Wz", []));
    rerender(tree("W", [WORK]));
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("treeitem", { name: "Work" })).toBeTruthy();
  });
});
