/** @vitest-environment jsdom */
/**
 * A selection across two mailboxes dropped on a folder: only the folder's own mailbox's letters move, and the others
 * stay picked, as after the Move menu of the same selection.
 */
import type { EngineMessage, EngineMutation } from "@ohmail/wire";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DragSource, RailDropTarget } from "@ohmail/app-logic/lists/drag-source";

const store = vi.hoisted(() => ({
  letters: [] as { id: string; mailboxId: string; folder: string; threadId: string }[],
  folders: [] as { id: string; mailboxId: string; name: string; op: null }[],
  told: [] as string[],
  dispatched: [] as EngineMutation[],
  toasts: [] as string[],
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
/* The press seam — the server — is the only stand-in: every letter, the folder's standing, the move itself and the
   clearing of the picks run as they run on screen. */
vi.mock("../../src/frame/room.js", () => ({
  usePressWhereOn: () => ({
    dispatchPress: (mutation: EngineMutation) => {
      store.dispatched.push(mutation);
      return Promise.resolve({ kind: "applied" } as const);
    },
    fileAndRefresh: <T,>(dispatch: Promise<T>) => dispatch,
    toastWithUndo: (sentence: string) => {
      store.toasts.push(sentence);
    },
  }),
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("../../src/folder/move-words.js", () => ({
  useFolderMoveWords: () => ({
    moved: (name: string) => `moved ${name}`,
    gone: (name: string) => `gone ${name}`,
    busy: (name: string) => `busy ${name}`,
    making: (name: string) => `making ${name}`,
    notMade: (name: string) => `not made ${name}`,
    queued: (by: string | null) => `queued ${by ?? ""}`,
    refused: () => "refused",
    cannot: (name: string) => `cannot ${name}`,
  }),
}));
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

import { useFolderDrop } from "../../src/folder/move-into.js";

const archiveTarget: RailDropTarget = { kind: "folder", folderId: "f1", mailboxId: "desk", name: "Archive" };

/** Two letters of the desk mailbox and one of the home mailbox, in one live selection. */
const across = (): DragSource => ({
  ids: ["one", "three", "two"],
  rows: 3,
  messages: [] as EngineMessage[],
  label: { from: "post@example.org", subject: "hello" },
  selection: true,
});

const ownMailbox = (): DragSource => ({
  ids: ["one", "two"],
  rows: 2,
  messages: [] as EngineMessage[],
  label: { from: "post@example.org", subject: "hello" },
  selection: true,
});

/** The pick as the model holds it: `clearPicked` empties it, the draws show it. */
function Surface({ source }: { source: DragSource }) {
  const [picked, pick] = useState<ReadonlySet<string>>(new Set(source.ids));
  const handle = useFolderDrop(() => undefined, {
    picked,
    clearPicked: () => pick(new Set()),
    restorePicked: (ids) => pick(new Set(ids)),
  });
  return (
    <>
      <button type="button" onClick={() => handle(archiveTarget, source)}>
        drop
      </button>
      <output aria-label="picks">{[...picked].sort().join(",")}</output>
    </>
  );
}

const picksNow = () => screen.getByLabelText("picks").textContent;

/** The drop runs, the move's answer lands, and the clearing after it has run. */
async function dropped() {
  fireEvent.click(screen.getByRole("button", { name: "drop" }));
  await vi.waitFor(() => expect(store.toasts.length).toBe(1));
  await act(async () => {});
}

afterEach(() => {
  cleanup();
  store.dispatched = [];
  store.toasts = [];
});

describe("a selection that spans two mailboxes, dropped on a folder", () => {
  beforeEach(() => {
    store.told = ["desk", "home"];
    store.letters = [
      { id: "one", mailboxId: "desk", folder: "Inbox", threadId: "one thread" },
      { id: "two", mailboxId: "desk", folder: "Inbox", threadId: "two thread" },
      { id: "three", mailboxId: "home", folder: "Inbox", threadId: "three thread" },
    ];
    store.folders = [
      { id: "f1", mailboxId: "desk", name: "Archive", op: null },
      { id: "f3", mailboxId: "home", name: "Work", op: null },
    ];
  });

  it("the drop sends the move for the folder's mailbox's letters and none other", async () => {
    render(<Surface source={across()} />);
    await dropped();
    expect(store.dispatched.map((m) => m.messageId).sort()).toEqual(["one", "two"]);
    expect(store.dispatched.every((m) => m.kind === "move" && m.folder === "Archive")).toBe(true);
    expect(store.toasts).toEqual(["moved Archive"]);
  });

  it("leaves the other mailbox's letter picked, as the Move menu of the same selection does", async () => {
    render(<Surface source={across()} />);
    await dropped();
    expect(picksNow(), "the letter of the other mailbox did not move, and stays picked").toBe("three");
  });

  it("still lets a one mailbox's selection go whole once its move is taken", async () => {
    render(<Surface source={ownMailbox()} />);
    await dropped();
    expect(store.dispatched.map((m) => m.messageId).sort()).toEqual(["one", "two"]);
    expect(picksNow(), "every picked letter moved, so the pick goes").toBe("");
  });
});
