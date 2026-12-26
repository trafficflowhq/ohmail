/** @vitest-environment jsdom */
import type { EngineMessage, FolderEntity } from "@ohmail/wire";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { folderUnreadDeep } from "@ohmail/app-logic/lists/folders";
import { FolderRail } from "../../src/folder/index.js";
import { draw, msg } from "../places/lists-world.js";

/**
 * A shut branch's badge reads precomputed totals: each folder's own unread is added upwards to
 * every connected parent once, so the full per-branch scan over the mirror never runs for a row.
 */

vi.mock("@ohmail/app-logic/lists/folders", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ohmail/app-logic/lists/folders")>();
  return { ...real, folderUnreadDeep: vi.fn(real.folderUnreadDeep) };
});

const folder = (name: string): FolderEntity => ({
  id: `mb:${name}`,
  name,
  mailboxId: "mb",
  mailbox: "mb@ex.example",
});
const FOLDERS = ["A", "A/B", "A/B/C", "A/Missing/D", "E", "E/F"].map(folder);
const MAIL: EngineMessage[] = ["A", "A/B/C", "A/Missing/D", "E/F"].map((f) =>
  msg({ id: `unread-${f}`, folder: f, unread: true }),
);

const noop = () => undefined;

function Rail() {
  return (
    <FolderRail
      folders={FOLDERS}
      messages={MAIL}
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

describe("the rail's branch totals", () => {
  it("a shut branch adds its connected descendants' unread once, and no scan runs", () => {
    draw(<Rail />);
    // A holds one of its own and one under B; the orphan under the missing parent never joins.
    expect(screen.getByRole("button", { name: "A, 2 unread" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "E, 1 unread" })).toBeTruthy();
    expect(vi.mocked(folderUnreadDeep)).not.toHaveBeenCalled();
  });

  it("opening the branch shows each folder's own count, still with no scan", () => {
    draw(<Rail />);
    fireEvent.click(screen.getByRole("button", { name: "Expand A" }));
    expect(screen.getByRole("button", { name: "A, 1 unread" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "B, 1 unread" })).toBeTruthy();
    expect(vi.mocked(folderUnreadDeep)).not.toHaveBeenCalled();
  });
});
