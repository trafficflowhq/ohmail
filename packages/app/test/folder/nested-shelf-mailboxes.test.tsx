/** @vitest-environment jsdom */
import type { EngineMessage, FolderEntity } from "@ohmail/wire";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FolderRail } from "../../src/folder/index.js";
import { draw } from "../places/lists-world.js";

/**
 * Two mailboxes each pin the same nested folder ("Trips/Bills"): the shelf says them apart in speech by their
 * mailbox, while the visible hint, the counts and the click stay as they were.
 */

const folder = (mailboxId: string, mailbox: string, name: string): FolderEntity => ({
  id: `${mailboxId}:${name}`,
  name,
  mailboxId,
  mailbox,
});
/** Personal holds a nested Trips and nine other roots, so the shelf stands; Club holds the same Trips/Bills. */
const ROOTS = ["Archive", "Clients", "Drafts", "Family", "Invoices", "Notes", "Projects", "Travel", "Zines"];
const FOLDERS = [
  folder("p", "Personal", "Trips"),
  folder("p", "Personal", "Trips/Bills"),
  ...ROOTS.map((name) => folder("p", "Personal", name)),
  folder("c", "Club", "Trips"),
  folder("c", "Club", "Trips/Bills"),
];

const noop = () => undefined;

function Rail(props: { go: (f: FolderEntity) => void }) {
  return (
    <FolderRail
      folders={FOLDERS}
      messages={[] as EngineMessage[]}
      shelf={{
        pinned: ["p|Trips/Bills", "c|Trips/Bills"],
        recent: [],
        pin: noop,
        unpin: noop,
      }}
      open={null}
      go={props.go}
      drag={null}
    />
  );
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("two pinned folders of the same path under two mailboxes", () => {
  it("speak by their mailbox, and the click still opens the folder it names", () => {
    const go = vi.fn();
    draw(<Rail go={go} />);
    const personal = screen.getByRole("button", { name: "Bills, Trips, Personal" });
    const club = screen.getByRole("button", { name: "Bills, Trips, Club" });
    expect(personal).toBeTruthy();
    expect(club).toBeTruthy();
    fireEvent.click(club);
    expect(go).toHaveBeenCalledTimes(1);
    expect(go.mock.calls[0]?.[0]).toMatchObject({ mailboxId: "c", name: "Trips/Bills" });
    // The visible hint stays the folder above, not the mailbox.
    expect(within(club).getByText("Trips")).toBeTruthy();
  });
});
