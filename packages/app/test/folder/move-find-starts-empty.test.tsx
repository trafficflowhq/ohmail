/** @vitest-environment jsdom */
/**
 * THE WORDS TYPED IN THE FIND LINE OF THE MOVE MENU BELONG TO ONE SELECTION: picking another letter, or the menu
 * closed and opened again, starts the line empty with every folder. The same letters keep their words, and Enter
 * files into the folder the words found.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MovePickerFolders } from "@ohmail/ui/mail";
import { moveLettersIntoFolder } from "@ohmail/app-logic/folder";

const names = vi.hoisted(() => [
  "Archive",
  "Drafts",
  "Notes",
  "Receipts",
  "Reading",
  "Saved",
  "Sent",
  "Travel",
  "Work",
]);

const store = vi.hoisted(() => ({
  letters: [] as { id: string; mailboxId: string; folder: string; threadId: string }[],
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
              list: (kind: string) => (kind === "message" ? [...store.letters] : []),
            }),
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
  useMailboxFacts: () => [{ id: "desk", address: "desk@studio.example", junkFolder: null }],
}));
vi.mock("@ohmail/app-logic/folder", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/folder")>()),
  foldersToMoveInto: (_reader: unknown, anywhere: { mailboxId: string }) =>
    names.map((name, index) => ({
      folder: { mailboxId: anywhere.mailboxId, id: `f${index}`, name },
      disabled: false,
    })),
  moveLettersIntoFolder: vi.fn(async () => true),
}));

import { movePickerFolders, useConversationMovePicker } from "../../src/folder/move-into.js";

afterEach(() => {
  cleanup();
  vi.mocked(moveLettersIntoFolder).mockClear();
});

beforeEach(() => {
  store.letters = [
    { id: "one", mailboxId: "desk", folder: "Inbox", threadId: "one thread" },
    { id: "two", mailboxId: "desk", folder: "Inbox", threadId: "two thread" },
  ];
});

/** The folder half of a Move menu for one letter's conversation, as the reader stands it. */
function Menu({ id }: { id: string | null }) {
  const folders = useConversationMovePicker(id, () => undefined);
  return <MovePickerFolders {...movePickerFolders(folders, () => undefined)} />;
}

function line(): HTMLInputElement {
  return screen.getByRole("textbox", { name: "rail.find" }) as HTMLInputElement;
}

function typed(value: string) {
  fireEvent.change(line(), { target: { value } });
}

describe("the words in the Move menu's find line", () => {
  it("start empty when another letter is picked while the menu stands", () => {
    const view = render(<Menu id="one" />);
    typed("Receipts");
    expect(screen.getAllByRole("menuitem")).toHaveLength(1);
    view.rerender(<Menu id="two" />);
    expect(line().value).toBe("");
    expect(screen.getAllByRole("menuitem")).toHaveLength(8);
  });

  it("start empty when the menu is closed and opened again for the same letter", () => {
    const view = render(<Menu id="one" />);
    typed("Receipts");
    view.rerender(<Menu id={null} />);
    view.rerender(<Menu id="one" />);
    expect(line().value).toBe("");
    expect(screen.getAllByRole("menuitem")).toHaveLength(8);
  });

  it("stay when a new letter arrives in the list beside the menu", () => {
    const view = render(<Menu id="one" />);
    typed("Receipts");
    store.letters.push({ id: "three", mailboxId: "desk", folder: "Inbox", threadId: "three thread" });
    view.rerender(<Menu id="one" />);
    expect(line().value).toBe("Receipts");
    expect(screen.getAllByRole("menuitem")).toHaveLength(1);
  });

  it("file into the folder the words found when Enter is pressed", () => {
    render(<Menu id="one" />);
    typed("Receipts");
    fireEvent.keyDown(line(), { key: "Enter" });
    expect(vi.mocked(moveLettersIntoFolder)).toHaveBeenCalledTimes(1);
    const args = vi.mocked(moveLettersIntoFolder).mock.calls[0]!;
    expect(args[3]).toEqual(["one"]);
    expect(args[4]).toMatchObject({ mailboxId: "desk", name: "Receipts" });
  });
});
