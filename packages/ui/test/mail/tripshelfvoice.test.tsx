/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FolderFold } from "../../src/mail/index.js";

afterEach(cleanup);

function trips(id: string, title?: string) {
  return { id, name: "Trips", title, branch: { expanded: false, label: "Expand Trips" } };
}

function describedBy(button: HTMLElement): HTMLElement | null {
  const id = button.getAttribute("aria-describedby");
  return id ? document.getElementById(id) : null;
}

describe("FolderFold tells matching folders apart by mailbox", () => {
  it("gives each Expand button its own mailbox as description and opens only its own folder", () => {
    const onBranch = vi.fn();
    render(
      <FolderFold
        label="All folders"
        onBranch={onBranch}
        groups={[
          { mailbox: "Home", folders: [trips("home-trips")] },
          { mailbox: "Work", folders: [trips("work-trips")] },
        ]}
      />,
    );
    const tree = screen.getByRole("tree", { name: "All folders" });
    const buttons = within(tree).getAllByRole("button", { name: "Expand Trips" });
    expect(buttons).toHaveLength(2);
    expect(buttons.every((button) => button.getAttribute("aria-expanded") === "false")).toBe(true);
    expect(buttons.map((button) => describedBy(button)?.textContent)).toEqual(["Home", "Work"]);
    expect(new Set(buttons.map((button) => button.getAttribute("aria-describedby"))).size).toBe(2);
    fireEvent.click(buttons[1]!);
    expect(onBranch).toHaveBeenCalledTimes(1);
    expect(onBranch).toHaveBeenCalledWith("work-trips");
  });

  it("keeps a changed title after the mailbox and says nothing without a mailbox", () => {
    const { rerender } = render(
      <FolderFold
        label="All folders"
        groups={[
          { mailbox: "Home", folders: [trips("home-trips")] },
          { mailbox: "Work", folders: [trips("work-trips")] },
        ]}
      />,
    );
    rerender(
      <FolderFold
        label="All folders"
        groups={[
          { folders: [trips("home-trips")] },
          { mailbox: "Work", folders: [trips("work-trips", "Renaming")] },
        ]}
      />,
    );
    const tree = screen.getByRole("tree", { name: "All folders" });
    const opens = within(tree).getAllByRole("button", { name: "Trips" });
    expect(opens).toHaveLength(2);
    expect(describedBy(opens[1]!)?.textContent).toBe("Work, Renaming");
    const branches = within(tree).getAllByRole("button", { name: "Expand Trips" });
    expect(branches[0]!.getAttribute("aria-describedby")).toBeNull();
    expect(opens[0]!.getAttribute("aria-describedby")).toBeNull();
  });
});
