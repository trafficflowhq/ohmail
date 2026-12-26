/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FolderFold } from "../../src/mail/index.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("FolderFold adds a new folder where it belongs", () => {
  const studio = vi.fn();
  const home = vi.fn();

  it("names each add after its mailbox and keeps each add to its own mailbox", () => {
    render(
      <FolderFold
        label="All folders"
        groups={[
          { mailbox: "Studio", folders: [], add: { label: "New folder", onPress: studio } },
          { mailbox: "Home", folders: [], add: { label: "New folder", onPress: home } },
        ]}
      />,
    );
    const tree = screen.getByRole("tree", { name: "All folders" });
    // The visible mailbox heading stays; the description repeats it only for a screen reader.
    expect(within(tree).getByText("Studio", { selector: "p.oh-folderfold-mailbox" })).toBeTruthy();
    const adds = within(tree).getAllByRole("button", { name: "New folder" });
    expect(adds).toHaveLength(2);
    expect(adds.map((add) => describedBy(add)?.textContent)).toEqual(["Studio", "Home"]);
    fireEvent.click(adds[1]!);
    expect(home).toHaveBeenCalledTimes(1);
    expect(studio).not.toHaveBeenCalled();
  });

  it("leaves an add of a group without a mailbox without a spoken description", () => {
    render(<FolderFold label="All folders" groups={[{ folders: [], add: { label: "New folder" } }]} />);
    const tree = screen.getByRole("tree", { name: "All folders" });
    const add = within(tree).getByRole("button", { name: "New folder" });
    expect(add.getAttribute("aria-describedby")).toBeNull();
  });
});

function describedBy(button: HTMLElement): HTMLElement | null {
  const id = button.getAttribute("aria-describedby");
  return id ? document.getElementById(id) : null;
}
