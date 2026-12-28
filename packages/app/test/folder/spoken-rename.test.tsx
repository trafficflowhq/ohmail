/** @vitest-environment jsdom */
import type { EngineMessage, FolderEntity } from "@ohmail/wire";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FolderRail } from "../../src/folder/index.js";
import { draw, msg } from "../places/lists-world.js";

/**
 * While a rename is pending the row already speaks the new name; when the rename is refused the old name
 * stays, in the unread label and the branch button alike.
 */

const noop = () => undefined;

const folder = (name: string, op?: FolderEntity["op"]): FolderEntity => ({
  id: `mb:${name}`,
  name,
  mailboxId: "mb",
  mailbox: "mb@ex.example",
  op,
});

const MAIL: EngineMessage[] = [msg({ id: "unread-one", folder: "Projects", unread: true })];

function Rail({ op }: { op?: FolderEntity["op"] }) {
  return (
    <FolderRail
      folders={[folder("Projects", op), folder("Projects/Plans")]}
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

describe("the folder name spoken while a rename is pending", () => {
  it("a pending rename says Work in the unread label and the branch button", () => {
    draw(<Rail op={{ kind: "rename", to: "Work" }} />);
    expect(screen.getByRole("button", { name: "Work, 1 unread" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Expand Work" })).toBeTruthy();
  });

  it("a refused rename keeps Projects everywhere", () => {
    draw(<Rail op={{ kind: "rename", to: "Work", error: "exists" }} />);
    expect(screen.getByRole("button", { name: "Projects, 1 unread" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Expand Projects" })).toBeTruthy();
  });
});
