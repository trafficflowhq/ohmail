/** @vitest-environment jsdom */
import type { EngineMessage, FolderEntity } from "@ohmail/wire";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FolderRail } from "../../src/folder/index.js";
import { draw } from "../places/lists-world.js";

/**
 * Two Travel folders, one with a zero width space inside its name: they read alike on screen, and the shelf
 * must name the parents for both, yet each stays its own folder. Bills stands alone, leaf only.
 */

const SPLIT = "Tra\u200bvel";
const WHOLE = "Travel";

const folder = (name: string): FolderEntity => ({
  id: `p:${name}`,
  name,
  mailboxId: "p",
  mailbox: "Personal",
});
/** Same roots as the spoken-leaf test, plus Club for the lone leaf. */
const ROOTS = [
  "Archive",
  "Clients",
  "Drafts",
  "Family",
  "Home",
  "Invoices",
  "Letters",
  "Notes",
  "Projects",
  "Work",
  "Zines",
  "Club",
];
const FOLDERS = [
  ...ROOTS.map((name) => folder(name)),
  folder("Work/Travel"),
  folder(`Home/${SPLIT}`),
  folder("Club/Bills"),
];

const noop = () => undefined;

function Rail(props: { go: (f: FolderEntity) => void }) {
  return (
    <FolderRail
      folders={FOLDERS}
      messages={[] as EngineMessage[]}
      shelf={{
        pinned: [`p|Work/Travel`, `p|Home/${SPLIT}`, "p|Club/Bills"],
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

describe("pinned leaves that differ only by an invisible break", () => {
  it("name the parents for both Travel spellings", () => {
    const go = vi.fn();
    draw(<Rail go={go} />);
    expect(screen.getByRole("button", { name: "Travel, Work" })).toBeTruthy();
    expect(screen.getByRole("button", { name: `${SPLIT}, Home` })).toBeTruthy();
  });

  it("open the hidden-break folder as its own entity when its button is clicked", () => {
    const go = vi.fn();
    draw(<Rail go={go} />);
    fireEvent.click(screen.getByRole("button", { name: `${SPLIT}, Home` }));
    expect(go).toHaveBeenCalledTimes(1);
    expect(go.mock.calls[0]?.[0]).toMatchObject({ mailboxId: "p", name: `Home/${SPLIT}` });
  });

  it("leave the folder with no twin to its leaf alone", () => {
    const go = vi.fn();
    draw(<Rail go={go} />);
    expect(screen.getByRole("button", { name: "Bills" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Bills, Club" })).toBeNull();
  });
});
