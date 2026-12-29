/** @vitest-environment jsdom */
/** The batch move ask builds its offer once for the whole selection, not once per letter. */
import { Fragment, createElement, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PaneProps } from "../../src/frame/contract.js";
import { FolderList } from "../../src/folder/FolderList.js";
import { letter } from "../reader/support/mail.js";

type Offer = { id: string; name: string; path: string; disabled: boolean };
const world = vi.hoisted(() => ({
  rows: [] as { id: string; mailboxId: string; folder: string }[],
  into: vi.fn(),
  send: vi.fn(),
  folders: undefined as Offer[] | undefined,
}));
vi.mock("@ohmail/app-logic/folder", () => ({
  useFolderModel: () => ({
    folder: { id: "orders" },
    path: ["Orders"],
    goneName: null,
    older: null,
    find: { pending: false },
    list: { rows: world.rows, cursor: null },
    move: { into: world.into, send: world.send },
  }),
}));
vi.mock("@ohmail/app-logic/lists/quick-find", () => ({ useQuickState: () => ({ words: "" }) }));
vi.mock("../../src/text/index.js", async (load) => ({
  ...(await load<typeof import("../../src/text/index.js")>()),
  useText: () => (word: string) => word,
}));
vi.mock("../../src/frame/commands.js", async (load) => ({
  ...(await load<typeof import("../../src/frame/commands.js")>()),
  useFrame: () => ({ host: {} }),
}));
vi.mock("../../src/place-list/index.js", () => ({
  ListColumn: ({ foot, children }: { foot: ReactNode; children: ReactNode }) =>
    createElement(Fragment, null, foot, children),
  LetterRows: () => null,
  ListMenu: () => null,
}));
vi.mock("../../src/place-list/cursor-window.js", () => ({
  useCursorWindow: () => ({ window: { start: 0, end: 0 } }),
}));
vi.mock("../../src/place-list/QuickFind.js", () => ({ useListFind: () => ({ filtering: false }) }));
vi.mock("../../src/place-list/use-row-contact.js", () => ({ useRowContact: () => ({}) }));
vi.mock("../../src/place-list/use-row-selection.js", () => ({
  useMailRowSelection: () => ({ active: true, rowProps: () => ({ picked: true }) }),
}));
vi.mock("../../src/place-list/MailSelectionFoot.js", () => ({
  MailSelectionFoot: ({ moveToFolder }: { moveToFolder?: (anchor: HTMLElement) => void }) =>
    moveToFolder ? <button onClick={(event) => moveToFolder(event.currentTarget)}>Batch</button> : null,
}));
vi.mock("@ohmail/ui/mail", async (load) => ({
  ...(await load<typeof import("@ohmail/ui/mail")>()),
  MovePicker: ({ folders }: { folders: Offer[] }) => ((world.folders = folders), null),
}));
const orders = "Orders" as ReturnType<typeof letter>["folder"];
const arc = { folder: { id: "arc", name: "Archive", mailboxId: "mail-a" }, disabled: false };
const tax = { folder: { id: "tax", name: "Work/Tax", mailboxId: "mail-a" }, disabled: true };
const same = (mailboxId: string) => [
  letter("kiln one", { mailboxId, folder: orders }),
  letter("kiln two", { mailboxId, folder: orders }),
  letter("kiln three", { mailboxId, folder: orders }),
];
afterEach(cleanup);
beforeEach(() => {
  world.rows = [];
  world.folders = undefined;
  world.into.mockReset();
  world.send.mockReset();
});
it("asks the folders once for letters that share a mailbox and a path", () => {
  world.rows = same("mail-a");
  world.into.mockReturnValue([arc, tax]);
  render(<FolderList {...({ plan: {}, route: {} } as PaneProps)} />);
  fireEvent.click(screen.getByRole("button", { name: "Batch" }));
  expect(world.into).toHaveBeenCalledTimes(1);
  expect(world.into).toHaveBeenCalledWith(world.rows[0]);
  expect(world.folders).toEqual([
    { id: "arc", name: "Archive", path: "Archive", disabled: false },
    { id: "tax", name: "Tax", path: "Work/Tax", disabled: true },
  ]);
});

it("keeps the walk for mixed mailboxes: disjoint folders leave no choice", () => {
  world.rows = [
    letter("kiln one", { mailboxId: "mail-a", folder: orders }),
    letter("kiln two", { mailboxId: "mail-b", folder: orders }),
  ];
  world.into.mockImplementation((m: { mailboxId: string }) => (m.mailboxId === "mail-a" ? [arc] : [tax]));
  render(<FolderList {...({ plan: {}, route: {} } as PaneProps)} />);
  fireEvent.click(screen.getByRole("button", { name: "Batch" }));
  expect(world.into).toHaveBeenCalledTimes(2);
  expect(world.folders).toEqual([]);
});
