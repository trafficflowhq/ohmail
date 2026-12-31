/** @vitest-environment jsdom */
/**
 * THE MOVE MENU OF A SELECTION THAT SPANS TWO MAILBOXES. The Ohbox gathers the mailboxes' letters into one list, so a
 * selection of it spans them every day. The menu offers the folders of the first letter's mailbox, says whose they are,
 * and a move takes that mailbox's letters: what a drop on one of those folders has always done. The others stay picked.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { moveLettersIntoFolder } from "@ohmail/app-logic/folder";
import type { DragSource, RailDropTarget } from "@ohmail/app-logic/lists/drag-source";

const store = vi.hoisted(() => ({
  letters: [] as { id: string; mailboxId: string; folder: string; threadId: string }[],
  folders: [] as { id: string; mailboxId: string; name: string; op: null }[],
  told: [] as string[],
}));

vi.mock("../../src/frame/commands.js", async () => {
  const React = await import("react");
  return {
    FrameContext: React.createContext({
      api: {
        report: () => undefined,
        host: {
          engine: {
            verbRead: () => ({
              get: (kind: string, id: string) =>
                kind === "message" ? store.letters.find((m) => m.id === id) : undefined,
              list: (kind: string) =>
                kind === "folder" ? [...store.folders] : kind === "message" ? [...store.letters] : [],
            }),
            subscribe: () => () => undefined,
          },
        },
      },
    }),
  };
});
vi.mock("../../src/frame/room.js", () => ({ usePressWhereOn: () => ({}) }));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("../../src/folder/move-words.js", () => ({ useFolderMoveWords: () => ({}) }));
vi.mock("@ohmail/app-logic/mail-state/mail-state-binding", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/mail-state/mail-state-binding")>()),
  useMailboxFacts: () =>
    store.told.map((id) => ({
      id,
      address: `${id}@example.org`,
      status: "ok",
      errorCode: null,
      junkFolder: "Junk",
    })),
}));
/* The real `foldersToMoveInto` and `matchingFolders` run against the store; only the act is watched. */
vi.mock("@ohmail/app-logic/folder", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/folder")>()),
  moveLettersIntoFolder: vi.fn(async () => true),
}));

import { useFolderDrop, useFolderMovePicker } from "../../src/folder/move-into.js";

/** What the menu's folder half answered for the last rendered selection. */
let seen: ReturnType<typeof useFolderMovePicker>;

/** The selection bar's Move menu, as OhboxMoveAsk stands it over the picked ids. */
const done = vi.fn<(stay: readonly string[]) => void>();
function Menu({ ids }: { ids: string[] }) {
  seen = useFolderMovePicker(ids, done);
  return null;
}

const archiveTarget: RailDropTarget = { kind: "folder", folderId: "f1", mailboxId: "desk", name: "Archive" };

function Dropper({ source }: { source: DragSource }) {
  const handle = useFolderDrop(() => undefined, {
    picked: new Set(source.ids),
    clearPicked: () => undefined,
    restorePicked: () => undefined,
  });
  return (
    <button type="button" onClick={() => handle(archiveTarget, source)}>
      drop
    </button>
  );
}

beforeEach(() => {
  store.told = ["desk", "home"];
  store.letters = [
    { id: "one", mailboxId: "desk", folder: "Inbox", threadId: "one thread" },
    { id: "two", mailboxId: "desk", folder: "Inbox", threadId: "two thread" },
    { id: "three", mailboxId: "home", folder: "Inbox", threadId: "three thread" },
  ];
  store.folders = [
    { id: "f1", mailboxId: "desk", name: "Archive", op: null },
    { id: "f2", mailboxId: "desk", name: "Notes", op: null },
    { id: "f3", mailboxId: "home", name: "Work", op: null },
  ];
  vi.mocked(moveLettersIntoFolder).mockClear();
  done.mockClear();
});

afterEach(() => {
  cleanup();
});

describe("the Move menu of a selection across mailboxes", () => {
  it("one mailbox's selection gets that mailbox's folders, and nobody has to say whose they are", () => {
    render(<Menu ids={["one", "two"]} />);
    expect(seen?.folders?.map((folder) => folder.name)).toEqual(["Archive", "Notes"]);
    expect(seen?.mailbox).toBeUndefined();
    seen?.choose("f1");
    expect(done.mock.calls).toEqual([[[]]]);
  });

  it("two mailboxes: the first letter's folders under its address, and the other mailbox's letters stay picked", () => {
    render(<Menu ids={["one", "three", "two"]} />);
    expect(seen?.folders?.map((folder) => folder.name)).toEqual(["Archive", "Notes"]);
    expect(seen?.mailbox).toBe("desk@example.org");
    expect(seen?.choose("f3")).toBe(false);
    expect(seen?.choose("f1")).toBe(true);
    expect(done.mock.calls).toEqual([[["three"]]]);
    const [, , , ids, folder] = vi.mocked(moveLettersIntoFolder).mock.calls[0]!;
    expect([ids, folder.name]).toEqual([["one", "three", "two"], "Archive"]);
  });

  it("a picked letter this device cannot read stays picked, and does not move unseen", () => {
    render(<Menu ids={["far away", "one", "two"]} />);
    seen?.choose("f1");
    expect(done.mock.calls).toEqual([[["far away"]]]);
  });

  it("until the first letter's mailbox is known, no folder is offered and nothing can be chosen", () => {
    store.told = ["home"];
    render(<Menu ids={["one", "three"]} />);
    expect(seen).toBeUndefined();
  });

  it("the letters left over are offered their own mailbox's folders next", () => {
    render(<Menu ids={["three"]} />);
    expect([seen?.folders?.map((folder) => folder.name), seen?.mailbox]).toEqual([["Work"], undefined]);
  });

  it("the same selection dropped on a folder moves with its ids whole", () => {
    const source: DragSource = {
      ids: ["one", "three"],
      rows: 2,
      messages: [] as EngineMessage[],
      label: { from: "post@example.org", subject: "hello" },
      selection: true,
    };
    render(<Dropper source={source} />);
    fireEvent.click(screen.getByRole("button", { name: "drop" }));
    const call = vi.mocked(moveLettersIntoFolder).mock.calls[0];
    expect(call?.[3]).toEqual(["one", "three"]);
    expect(call?.[4]).toEqual({ mailboxId: "desk", name: "Archive" });
  });
});
