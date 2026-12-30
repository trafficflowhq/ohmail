/** @vitest-environment jsdom */
/**
 * A DROP OF PICKED LETTERS ON A FOLDER KEEPS THE PICKS until the move is taken: a refusal leaves the picks to be
 * tried again, a taken move lets them go, and a letter dragged with no pick clears nothing.
 */
import type { EngineMessage } from "@ohmail/wire";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { moveLettersIntoFolder } from "@ohmail/app-logic/folder";
import type { DragSource, RailDropTarget } from "@ohmail/app-logic/lists/drag-source";

vi.mock("../../src/frame/commands.js", async () => {
  const React = await import("react");
  return {
    FrameContext: React.createContext({
      api: {
        report: () => undefined,
        host: {
          engine: {
            verbRead: () => ({
              get: (_kind: string, id: string) => ({ id, mailboxId: "desk" }),
              list: () => [],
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
  useMailboxFacts: () => [],
}));
vi.mock("@ohmail/app-logic/folder", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/folder")>()),
  moveLettersIntoFolder: vi.fn(async () => true),
}));

import { useFolderDrop } from "../../src/folder/move-into.js";

const folderTarget: RailDropTarget = { kind: "folder", folderId: "f1", mailboxId: "desk", name: "Archive" };

/** The picks the drop carries: two letters, in a live selection. */
const picks = (): DragSource => ({
  ids: ["one", "two"],
  rows: 2,
  messages: [] as EngineMessage[],
  label: { from: "post@example.org", subject: "hello" },
  selection: true,
});

/** One letter, no selection: the ghost of a lone row. */
const loneLetter = (): DragSource => ({ ...picks(), ids: ["one"], rows: 1, selection: false });

let cleared = 0;
const clearPicked = () => {
  cleared += 1;
};

function Surface({ source }: { source: DragSource }) {
  const [picked, pick] = useState<ReadonlySet<string>>(new Set(source.selection ? source.ids : []));
  const handle = useFolderDrop(() => undefined, { picked, clearPicked, restorePicked: () => undefined });
  return (
    <>
      <button type="button" onClick={() => handle(folderTarget, source)}>
        drop
      </button>
      <button type="button" onClick={() => pick(new Set(["three"]))}>
        pick another
      </button>
    </>
  );
}

const drop = () => fireEvent.click(screen.getByRole("button", { name: "drop" }));

/** A move whose answer the test gives, so nothing depends on a moment passing. */
function gatedMove() {
  let answer!: (stands: boolean) => void;
  const gate = new Promise<boolean>((resolve) => {
    answer = resolve;
  });
  vi.mocked(moveLettersIntoFolder).mockImplementation(() => gate);
  return answer;
}

describe("a drop of picked letters on a folder", () => {
  afterEach(() => {
    cleanup();
    cleared = 0;
    vi.mocked(moveLettersIntoFolder).mockReset();
    vi.mocked(moveLettersIntoFolder).mockImplementation(async () => true);
  });

  it("keeps the picks when the folder refuses the move", async () => {
    const answer = gatedMove();
    render(<Surface source={picks()} />);
    drop();
    await vi.waitFor(() => expect(moveLettersIntoFolder).toHaveBeenCalledTimes(1));
    await act(async () => {
      answer(false);
    });
    expect(cleared, "the refusal keeps the picks").toBe(0);
  });

  it("lets the picks go once the move is taken", async () => {
    vi.mocked(moveLettersIntoFolder).mockImplementation(async () => true);
    render(<Surface source={picks()} />);
    drop();
    await vi.waitFor(() => expect(cleared).toBe(1));
    expect(moveLettersIntoFolder).toHaveBeenCalledTimes(1);
  });

  it("keeps the letters picked while the first ones were on their way", async () => {
    const answer = gatedMove();
    render(<Surface source={picks()} />);
    drop();
    await vi.waitFor(() => expect(moveLettersIntoFolder).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "pick another" }));
    await act(async () => {
      answer(true);
    });
    expect(cleared, "the newer picks are not the drop's to clear").toBe(0);
  });

  it("moves a single letter with no pick and clears nothing", async () => {
    vi.mocked(moveLettersIntoFolder).mockImplementation(async () => true);
    render(<Surface source={loneLetter()} />);
    drop();
    await vi.waitFor(() => expect(moveLettersIntoFolder).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(cleared, "nothing was picked").toBe(0);
  });

  it("keeps the picks when the move throws, and nothing is left unhandled", async () => {
    vi.mocked(moveLettersIntoFolder).mockImplementation(async () => {
      throw new Error("the engine went away");
    });
    render(<Surface source={picks()} />);
    drop();
    await vi.waitFor(() => expect(moveLettersIntoFolder).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(cleared, "a thrown move keeps the picks").toBe(0);
  });
});
