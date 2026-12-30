/** @vitest-environment jsdom */
import type { EngineMessage, FolderEntity } from "@ohmail/wire";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FolderRail } from "../../src/folder/index.js";
import { draw, msg } from "../places/lists-world.js";

/** A folder's unread count at four figures is written as the person's language writes it, like every other count. */

const folder: FolderEntity = { id: "mb:A", name: "A", mailboxId: "mb", mailbox: "mb@ex.example" };
const MAIL: EngineMessage[] = Array.from({ length: 1042 }, (_, i) =>
  msg({ id: `unread-${i}`, folder: "A", unread: true }),
);

const noop = () => undefined;

function Rail({ folders = [folder] }: { folders?: FolderEntity[] }) {
  return (
    <FolderRail
      folders={folders}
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

describe("a folder's unread count at four figures", () => {
  it("is grouped in the badge and in what is said, in English", () => {
    draw(<Rail />);
    expect(screen.getByRole("button", { name: "A, 1,042 unread" })).toBeTruthy();
    expect(screen.getAllByText("1,042").length).toBeGreaterThan(0);
  });

  it("is grouped in German with its own sign", () => {
    draw(<Rail />, "de");
    expect(screen.getByRole("button", { name: "A, 1.042 ungelesen" })).toBeTruthy();
    expect(screen.getAllByText("1.042").length).toBeGreaterThan(0);
  });

  it("is grouped on the line under a long shelf, for the folders it leaves out", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ ...folder, id: `mb:0${i}`, name: `0${i}` }));
    draw(<Rail folders={[...many, folder]} />);
    expect(screen.getByRole("button", { name: "Show all 31 folders, 1,042 unread" })).toBeTruthy();
    expect(screen.getAllByText("1,042").length).toBeGreaterThan(0);
  });
});
