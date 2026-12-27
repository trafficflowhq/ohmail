/** @vitest-environment jsdom */
import type { FolderEntity } from "@ohmail/wire";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shelfInPlace } from "@ohmail/app-logic/folder";
import { FolderRail } from "../../src/folder/index.js";
import { draw } from "../places/lists-world.js";

/**
 * While every folder stands as its tree, the shelf stays unbuilt: typing in the tree must not
 * rebuild it on each keystroke.
 */

vi.mock("@ohmail/app-logic/folder", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ohmail/app-logic/folder")>();
  return { ...real, shelfInPlace: vi.fn(real.shelfInPlace) };
});

const folder = (name: string): FolderEntity => ({
  id: `mb:${name}`,
  name,
  mailboxId: "mb",
  mailbox: "mb@ex.example",
});
const FOLDERS: FolderEntity[] = [
  folder("Travel"),
  ...Array.from({ length: 13 }, (_, i) => folder(`Project ${i + 1}`)),
];

const noop = () => undefined;

function Rail() {
  return (
    <FolderRail
      folders={FOLDERS}
      messages={[]}
      shelf={{ pinned: [], recent: [], pin: noop, unpin: noop }}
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

describe("the rail's shelf while searching all folders", () => {
  it("typing in the tree builds no shelf", () => {
    draw(<Rail />);
    fireEvent.click(screen.getByRole("button", { name: "Show all 14 folders" }));
    vi.mocked(shelfInPlace).mockClear();
    const field = screen.getByRole("textbox", { name: "Find a folder" });
    fireEvent.change(field, { target: { value: "tr" } });
    expect(screen.getByRole("button", { name: "Travel" })).toBeTruthy();
    fireEvent.change(field, { target: { value: "travel" } });
    expect(screen.getByRole("button", { name: "Travel" })).toBeTruthy();
    expect(vi.mocked(shelfInPlace)).not.toHaveBeenCalled();
  });

  it("fewer folders builds the shelf back", () => {
    draw(<Rail />);
    fireEvent.click(screen.getByRole("button", { name: "Show all 14 folders" }));
    vi.mocked(shelfInPlace).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Show fewer folders" }));
    expect(vi.mocked(shelfInPlace)).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Show all 14 folders" })).toBeTruthy();
  });
});
