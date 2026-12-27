/** @vitest-environment jsdom */
import type { EngineMessage, FolderEntity } from "@ohmail/wire";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FolderRail } from "../../src/folder/index.js";
import { draw } from "../places/lists-world.js";

/**
 * Two mailboxes pin the same path ("Trips/Bills"): the folder menu buttons and their menus must say which is
 * which by the folder's whole path and mailbox, while the tip keeps the old leaf-only words.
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

function Rail() {
  return (
    <FolderRail
      tapMenus
      folders={FOLDERS}
      messages={[] as EngineMessage[]}
      shelf={{
        pinned: ["p|Trips/Bills", "c|Trips/Bills"],
        recent: [],
        pin: noop,
        unpin: noop,
      }}
      open={null}
      go={noop}
      drag={null}
    />
  );
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("identical folder menu buttons under two mailboxes", () => {
  it("name each menu button and the menu it opens by path and mailbox", async () => {
    draw(<Rail />);
    const club = screen.getAllByRole("button", { name: "Folder menu for Trips/Bills, Club" });
    const personal = screen.getAllByRole("button", { name: "Folder menu for Trips/Bills, Personal" });
    expect(club.length).toBeGreaterThan(0);
    expect(personal.length).toBeGreaterThan(0);
    const first = club[0];
    expect(first).toBeDefined();
    fireEvent.click(first as Element);
    await vi.waitFor(() => {
      expect(screen.getByRole("menu", { name: "Folder menu for Trips/Bills, Club" })).toBeTruthy();
    });
  });

  it("keep the leaf-only tip on both triggers, and the shelf button stands", () => {
    draw(<Rail />);
    for (const mailbox of ["Club", "Personal"]) {
      const triggers = screen.getAllByRole("button", {
        name: `Folder menu for Trips/Bills, ${mailbox}`,
      });
      expect(triggers.length).toBeGreaterThan(0);
      for (const trigger of triggers) {
        expect(trigger.getAttribute("data-tip")).toBe("Folder menu for Bills");
      }
    }
    expect(screen.getByRole("button", { name: "Bills, Trips, Personal" })).toBeTruthy();
  });
});
