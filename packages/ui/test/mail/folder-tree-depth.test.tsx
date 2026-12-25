/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FolderFold } from "../../src/mail/index.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("FolderFold treeitem states", () => {
  const folders = [
    { id: "work", name: "Work", branch: { expanded: true, label: "Shut Work" } },
    { id: "notes", name: "Notes", depth: 1 },
    { id: "archive", name: "Archive", depth: 6 },
  ];

  it("names every folder a treeitem at its level, with only a branch saying whether it stands", () => {
    render(<FolderFold label="All folders" groups={[{ mailbox: "lichtgrat.example", folders }]} />);
    const tree = screen.getByRole("tree", { name: "All folders" });
    const items = within(tree).getAllByRole("treeitem");
    expect(items.map((item) => item.getAttribute("aria-label"))).toEqual(["Work", "Notes", "Archive"]);
    expect(items.map((item) => item.getAttribute("aria-level"))).toEqual(["1", "2", "7"]);
    expect(items.map((item) => item.getAttribute("aria-expanded"))).toEqual(["true", null, null]);
  });

  it("says a shut branch is shut, opens a folder by its button, and keeps the find and adding lines out of the treeitems", () => {
    const onOpen = vi.fn();
    const onAdd = vi.fn();
    const find = { label: "Find a folder", value: "" };
    const shut = [{ ...folders[0]!, branch: { expanded: false, label: "Open Work" } }, folders[2]!];
    const { rerender } = render(
      <FolderFold
        label="All folders"
        find={find}
        groups={[{ mailbox: "lichtgrat.example", folders, add: { label: "New folder", onPress: onAdd } }]}
        onOpen={onOpen}
      />,
    );
    rerender(
      <FolderFold
        label="All folders"
        find={find}
        groups={[
          { mailbox: "lichtgrat.example", folders: shut, add: { label: "New folder", onPress: onAdd } },
        ]}
        onOpen={onOpen}
      />,
    );
    const tree = screen.getByRole("tree", { name: "All folders" });
    expect(within(tree).getByRole("treeitem", { name: "Work" }).getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(within(tree).getByRole("button", { name: "Archive" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith("archive");
    const line = screen.getByRole("textbox", { name: "Find a folder" });
    const add = within(tree).getByRole("button", { name: "New folder" });
    expect(
      within(tree)
        .getAllByRole("treeitem")
        .some((item) => item.contains(line) || item.contains(add)),
    ).toBe(false);
  });
});
