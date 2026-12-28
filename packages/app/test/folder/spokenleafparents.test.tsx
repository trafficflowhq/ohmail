/** @vitest-environment jsdom */
import type { EngineMessage, FolderEntity } from "@ohmail/wire";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FolderRail } from "../../src/folder/index.js";
import { draw } from "../places/lists-world.js";

/**
 * Personal pins "Work/Café" with the accent one letter and "Home/Cafe\u0301" with a separate one. Spoken, each keeps
 * its own spelling and gains its parent; "Travel/Receipts" names no twin and says only its leaf.
 */

const ACCENTED = "Café";
const SEPARATE = "Cafe\u0301";

const folder = (mailboxId: string, mailbox: string, name: string): FolderEntity => ({
  id: `${mailboxId}:${name}`,
  name,
  mailboxId,
  mailbox,
});
/** Work and Home hold a child each, plus enough roots to stand the shelf. */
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
  "Travel",
];
const FOLDERS = [
  ...ROOTS.map((name) => folder("p", "Personal", name)),
  folder("p", "Personal", `Work/${ACCENTED}`),
  folder("p", "Personal", `Home/${SEPARATE}`),
  folder("p", "Personal", "Travel/Receipts"),
];

const noop = () => undefined;

function Rail(props: { go: (f: FolderEntity) => void }) {
  return (
    <FolderRail
      folders={FOLDERS}
      messages={[] as EngineMessage[]}
      shelf={{
        pinned: [`p|Work/${ACCENTED}`, `p|Home/${SEPARATE}`, "p|Travel/Receipts"],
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

describe("two pinned leaves whose accents differ in form", () => {
  it("tell the twins apart by the folder above them, keeping each mark as it is pinned", () => {
    const go = vi.fn();
    draw(<Rail go={go} />);
    const work = screen.getByRole("button", { name: `${ACCENTED}, Work` });
    const home = screen.getByRole("button", { name: `${SEPARATE}, Home` });
    expect(work).toBeTruthy();
    expect(home).toBeTruthy();
    fireEvent.click(home);
    expect(go).toHaveBeenCalledTimes(1);
    expect(go.mock.calls[0]?.[0]).toMatchObject({ mailboxId: "p", name: `Home/${SEPARATE}` });
  });

  it("leave a folder whose leaf stands alone to its leaf", () => {
    const go = vi.fn();
    draw(<Rail go={go} />);
    expect(screen.getByRole("button", { name: "Receipts" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Receipts, Travel" })).toBeNull();
  });
});
