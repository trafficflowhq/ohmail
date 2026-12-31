/** @vitest-environment jsdom */
/**
 * A REFUSED MOVE FROM THE MOVE MENU GIVES THE SELECTION BACK, to be tried again on another folder. The picks go at the
 * press and stay gone once the move is taken; picks made since, or another list opened since, are left alone.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useMemo, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { moveLettersIntoFolder } from "@ohmail/app-logic/folder";
import { useListSelection } from "@ohmail/app-logic/lists/selection";

const store = vi.hoisted(() => ({
  letters: [] as { id: string; mailboxId: string; folder: string }[],
  folders: [] as { id: string; mailboxId: string; name: string; op: null | { kind: "delete" } }[],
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
              list: (kind: string) => (kind === "folder" ? [...store.folders] : []),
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
  useMailboxFacts: () => [
    { id: "desk", address: "desk@example.org", status: "ok", errorCode: null, junkFolder: "Junk" },
  ],
}));
/* The real `foldersToMoveInto` runs against the store; only the act is watched. */
vi.mock("@ohmail/app-logic/folder", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/folder")>()),
  moveLettersIntoFolder: vi.fn(async () => true),
}));

import { useFolderMovePicker } from "../../src/folder/move-into.js";

type Picks = ReturnType<typeof useListSelection<{ id: string }>>;

/** The menu's `done`: it closes the menu at the press. */
const done = vi.fn<() => void>();

/** The bar over the picks: it leaves with them, as the list's own does, while a move may still wait for its answer. */
function Bar({ picks }: { picks: Picks }) {
  const folders = useFolderMovePicker(picks.pickedIds, (stay) => {
    done();
    return picks.letGo(stay);
  });
  return (
    <>
      <button type="button" onClick={() => folders?.choose("f1")}>
        move
      </button>
      <button type="button" onClick={() => folders?.choose("f2")}>
        move to blocked
      </button>
    </>
  );
}

function Surface({ ids }: { ids: string[] }) {
  const [scope, open] = useState("ohbox");
  const rows = useMemo(() => [...ids, "new one"].map((id) => ({ members: [{ id }] })), [ids]);
  const picks = useListSelection(rows, { scope });
  return (
    <>
      <button type="button" onClick={() => ids.forEach((id) => picks.togglePick(id))}>
        pick all
      </button>
      {picks.pickedIds.length > 0 ? <Bar picks={picks} /> : null}
      <button type="button" onClick={() => picks.togglePick("new one")}>
        pick another
      </button>
      <button type="button" onClick={() => open("news")}>
        another list
      </button>
      <output aria-label="picks">{[...picks.picked].sort().join(",")}</output>
    </>
  );
}

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

/** The list with these letters picked, and the move to the first folder pressed. */
async function moveAll(ids: string[], button = "move") {
  render(<Surface ids={ids} />);
  press("pick all");
  expect(picksNow()).toBe([...ids].sort().join(","));
  press(button);
  await act(async () => {});
  expect(done, "the menu closes at the press").toHaveBeenCalledTimes(1);
}

const picksNow = () => screen.getByLabelText("picks").textContent;

/** A move whose answer the test gives, so nothing depends on a moment passing. */
function gatedMove() {
  let answer!: (stands: boolean) => void;
  const gate = new Promise<boolean>((resolve) => {
    answer = resolve;
  });
  vi.mocked(moveLettersIntoFolder).mockImplementation(() => gate);
  return answer;
}

beforeEach(() => {
  store.letters = [
    { id: "one", mailboxId: "desk", folder: "Inbox" },
    { id: "two", mailboxId: "desk", folder: "Inbox" },
    { id: "three", mailboxId: "home", folder: "Inbox" },
  ];
  store.folders = [
    { id: "f1", mailboxId: "desk", name: "Archive", op: null },
    { id: "f2", mailboxId: "desk", name: "Blocked", op: { kind: "delete" } },
    { id: "f3", mailboxId: "home", name: "Work", op: null },
  ];
  vi.mocked(moveLettersIntoFolder).mockClear();
  done.mockClear();
});

afterEach(() => {
  cleanup();
  vi.mocked(moveLettersIntoFolder).mockReset();
  vi.mocked(moveLettersIntoFolder).mockImplementation(async () => true);
});

describe("a move from the Move menu of the selection", () => {
  it("gives the picks back when the move is refused", async () => {
    const answer = gatedMove();
    await moveAll(["one", "two"]);
    expect(picksNow(), "the picks go at the press").toBe("");
    await act(async () => answer(false));
    expect(picksNow(), "the refusal gives them back").toBe("one,two");
  });

  it("leaves the picks gone once the move is taken", async () => {
    const answer = gatedMove();
    await moveAll(["one", "two"]);
    await act(async () => answer(true));
    expect(picksNow()).toBe("");
  });

  it("gives the picks back when the move throws, and nothing is left unhandled", async () => {
    vi.mocked(moveLettersIntoFolder).mockImplementation(async () => {
      throw new Error("the engine went away");
    });
    await moveAll(["one", "two"]);
    expect(picksNow()).toBe("one,two");
  });

  it.each([true, false])(
    "leaves a letter picked since alone, whether the move is taken (%s) or not",
    async (taken) => {
      const answer = gatedMove();
      await moveAll(["one", "two"]);
      press("pick another");
      await act(async () => answer(taken));
      expect(picksNow()).toBe("new one");
    },
  );

  it("picks nothing in a list opened since", async () => {
    const answer = gatedMove();
    await moveAll(["one", "two"]);
    press("another list");
    await act(async () => answer(false));
    expect(picksNow()).toBe("");
  });

  it("leaves the other mailbox's letter picked, and gives the rest back to it after a refusal", async () => {
    const answer = gatedMove();
    await moveAll(["one", "three", "two"]);
    expect(picksNow(), "the letter of the other mailbox does not move").toBe("three");
    await act(async () => answer(false));
    expect(picksNow()).toBe("one,three,two");
  });

  it("moves nothing on a press on a blocked folder and keeps the picks", async () => {
    await moveAll(["one", "two"], "move to blocked");
    expect(moveLettersIntoFolder, "no move was sent").not.toHaveBeenCalled();
    expect(picksNow(), "the picks are unchanged").toBe("one,two");
  });
});
