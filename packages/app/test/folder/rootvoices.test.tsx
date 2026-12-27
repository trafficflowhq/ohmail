/** @vitest-environment jsdom */
import type { EngineMessage, FolderEntity } from "@ohmail/wire";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FolderRail } from "../../src/folder/index.js";
import { draw } from "../places/lists-world.js";

/**
 * Personal pins the root Café with the accent one letter, Club its own spelling as a root, Travel under Personal.
 * Spoken, the two accents each name their mailbox; Travel names nothing.
 */

const ACCENTED = "Café";
const SEPARATE = "Cafe\u0301";

const folder = (mailboxId: string, mailbox: string, name: string): FolderEntity => ({
  id: `${mailboxId}:${name}`,
  name,
  mailboxId,
  mailbox,
});
/** Personal holds the accented root among nine others, so the shelf stands; Club holds its own spelling. */
const ROOTS = [
  "Archive",
  "Clients",
  "Drafts",
  "Family",
  "Invoices",
  "Notes",
  "Projects",
  ACCENTED,
  "Travel",
  "Zines",
];
const FOLDERS = [...ROOTS.map((name) => folder("p", "Personal", name)), folder("c", "Club", SEPARATE)];

const noop = () => undefined;

function Rail(props: { go: (f: FolderEntity) => void }) {
  return (
    <FolderRail
      folders={FOLDERS}
      messages={[] as EngineMessage[]}
      shelf={{
        pinned: [`p|${ACCENTED}`, `c|${SEPARATE}`, "p|Travel"],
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

describe("pinned roots that name alike under two mailboxes", () => {
  it("speak each pinned root by its mailbox, keeping each spelling as it is pinned", () => {
    const go = vi.fn();
    draw(<Rail go={go} />);
    const personal = screen.getByRole("button", { name: `${ACCENTED}, Personal` });
    const club = screen.getByRole("button", { name: `${SEPARATE}, Club` });
    expect(personal).toBeTruthy();
    expect(club).toBeTruthy();
    fireEvent.click(personal);
    fireEvent.click(club);
    expect(go).toHaveBeenCalledTimes(2);
    expect(go.mock.calls[0]?.[0]).toMatchObject({ mailboxId: "p", name: ACCENTED });
    expect(go.mock.calls[1]?.[0]).toMatchObject({ mailboxId: "c", name: SEPARATE });
  });

  it("leave the root pinned under one mailbox to its name alone", () => {
    const go = vi.fn();
    draw(<Rail go={go} />);
    const travel = screen.getByRole("button", { name: "Travel" });
    fireEvent.click(travel);
    expect(go).toHaveBeenCalledTimes(1);
    expect(go.mock.calls[0]?.[0]).toMatchObject({ mailboxId: "p", name: "Travel" });
  });
});
