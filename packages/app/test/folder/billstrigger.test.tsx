/** @vitest-environment jsdom */
import type { EngineMessage, FolderEntity } from "@ohmail/wire";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FolderRail } from "../../src/folder/index.js";
import { draw } from "../places/lists-world.js";

/**
 * A press on the folder's menu button that does not move the keys first (a tap): the menu must still owe the
 * keys to the very button it came out of, not to whatever held them before — a neighbouring button, say.
 */

const folder = (mailboxId: string, mailbox: string, name: string): FolderEntity => ({
  id: `${mailboxId}:${name}`,
  name,
  mailboxId,
  mailbox,
});
const ROOTS = ["Archive", "Clients", "Drafts", "Family", "Invoices", "Notes", "Projects", "Travel", "Zines"];
const FOLDERS = [
  folder("p", "Personal", "Trips"),
  folder("p", "Personal", "Trips/Bills"),
  ...ROOTS.map((name) => folder("p", "Personal", name)),
  folder("c", "Club", "Trips"),
  folder("c", "Club", "Trips/Bills"),
];

const noop = () => undefined;

function RailWithPrevious() {
  return (
    <>
      <button type="button">Previous</button>
      <FolderRail
        tapMenus
        folders={FOLDERS}
        messages={[] as EngineMessage[]}
        shelf={{ pinned: ["p|Trips/Bills", "c|Trips/Bills"], recent: [], pin: noop, unpin: noop }}
        open={null}
        go={noop}
        drag={null}
      />
    </>
  );
}

async function menuFor(name: string): Promise<HTMLElement> {
  await vi.waitFor(() => {
    expect(screen.getByRole("menu", { name: `Folder menu for ${name}` })).toBeTruthy();
  });
  return screen.getByRole("menu", { name: `Folder menu for ${name}` });
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("keys after a press that did not focus the menu button", () => {
  it("send Escape back to the Club trigger the press opened, not to Previous", async () => {
    draw(<RailWithPrevious />);
    screen.getByRole("button", { name: "Previous" }).focus();
    const triggers = screen.getAllByRole("button", { name: "Folder menu for Trips/Bills, Club" });
    expect(triggers.length).toBeGreaterThan(0);
    const club = triggers[0] as Element;
    fireEvent.click(club);
    const menu = await menuFor("Trips/Bills, Club");
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "Folder menu for Trips/Bills, Club" })).toBeNull();
    expect(document.activeElement).toBe(club);
  });

  it("send Escape back to the Personal trigger that already held the keys", async () => {
    draw(<RailWithPrevious />);
    const triggers = screen.getAllByRole("button", { name: "Folder menu for Trips/Bills, Personal" });
    expect(triggers.length).toBeGreaterThan(0);
    const personal = triggers[0] as Element;
    personal.focus();
    fireEvent.click(personal);
    const menu = await menuFor("Trips/Bills, Personal");
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(document.activeElement).toBe(personal);
  });
});
