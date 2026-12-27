/** @vitest-environment jsdom */
import type { EngineMessage, FolderEntity } from "@ohmail/wire";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FolderRail } from "../../src/folder/index.js";
import { draw } from "../places/lists-world.js";

/**
 * Personal pins "Café/Bills" with the accent one letter, Club the same path with a separate accent. Spoken, both
 * see the twin and name their mailbox; a third pin under Travel names nothing.
 */

const ACCENTED = "Café";
const SEPARATE = "Cafe\u0301";

const folder = (mailboxId: string, mailbox: string, name: string): FolderEntity => ({
  id: `${mailboxId}:${name}`,
  name,
  mailboxId,
  mailbox,
});
/** Personal holds the accented root and nine others, so the shelf stands; Club holds its own spelling. */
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
const FOLDERS = [
  ...ROOTS.map((name) => folder("p", "Personal", name)),
  folder("p", "Personal", `${ACCENTED}/Bills`),
  folder("p", "Personal", "Travel/Bills"),
  folder("c", "Club", SEPARATE),
  folder("c", "Club", `${SEPARATE}/Bills`),
];

const noop = () => undefined;

function Rail(props: { go: (f: FolderEntity) => void }) {
  return (
    <FolderRail
      folders={FOLDERS}
      messages={[] as EngineMessage[]}
      shelf={{
        pinned: [`p|${ACCENTED}/Bills`, `c|${SEPARATE}/Bills`, "p|Travel/Bills"],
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

describe("two pinned folders whose accents differ in form", () => {
  it("speak the twin by mailbox, keeping each spelling as it is pinned", () => {
    const go = vi.fn();
    draw(<Rail go={go} />);
    const personal = screen.getByRole("button", { name: `Bills, ${ACCENTED}, Personal` });
    const club = screen.getByRole("button", { name: `Bills, ${SEPARATE}, Club` });
    expect(personal).toBeTruthy();
    expect(club).toBeTruthy();
    fireEvent.click(personal);
    fireEvent.click(club);
    expect(go).toHaveBeenCalledTimes(2);
    expect(go.mock.calls[0]?.[0]).toMatchObject({ mailboxId: "p", name: `${ACCENTED}/Bills` });
    expect(go.mock.calls[1]?.[0]).toMatchObject({ mailboxId: "c", name: `${SEPARATE}/Bills` });
  });

  it("leave the folder pinned under one mailbox to its visible parent", () => {
    const go = vi.fn();
    draw(<Rail go={go} />);
    const travel = screen.getByRole("button", { name: "Bills, Travel" });
    expect(within(travel).getByText("Travel")).toBeTruthy();
    fireEvent.click(travel);
    expect(go).toHaveBeenCalledTimes(1);
    expect(go.mock.calls[0]?.[0]).toMatchObject({ mailboxId: "p", name: "Travel/Bills" });
  });
});
