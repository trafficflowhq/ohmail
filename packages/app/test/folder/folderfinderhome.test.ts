/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/frame/commands.js", async () => {
  const React = await import("react");
  return {
    FrameContext: React.createContext({
      api: {
        host: {
          engine: {
            verbRead: () => ({ get: (_kind: string, id: string) => ({ mailboxId: id, folder: "INBOX" }) }),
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
  useMailboxFacts: () => ["a", "b"].map((id) => ({ id, address: `${id}@studio.example`, junkFolder: null })),
}));
vi.mock("@ohmail/app-logic/folder", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/folder")>()),
  foldersToMoveInto: (_read: unknown, anywhere: { mailboxId: string }) =>
    Array.from({ length: 9 }, (_, i) => ({
      folder: {
        mailboxId: anywhere.mailboxId,
        id: `${anywhere.mailboxId}${i}`,
        name: `${anywhere.mailboxId}${i}`,
      },
      disabled: false,
    })),
}));

import { useFolderMovePicker } from "../../src/folder/move-into.js";

afterEach(() => cleanup());

function opened(initial: readonly string[]) {
  return renderHook(({ ids }: { ids: readonly string[] }) => useFolderMovePicker(ids), {
    initialProps: { ids: initial },
  });
}

describe("the move menu's find line across mailboxes", () => {
  it("clears a typed find when the selection moves to another mailbox", () => {
    const { result, rerender } = opened(["a"]);
    act(() => result.current?.find?.onChange("a8"));
    expect(result.current?.folders.map((f) => f.id)).toEqual(["a8"]);
    rerender({ ids: ["b"] });
    expect(result.current?.find?.value).toBe("");
    expect(result.current?.folders.map((f) => f.id)).toEqual([
      "b0",
      "b1",
      "b2",
      "b3",
      "b4",
      "b5",
      "b6",
      "b7",
    ]);
    rerender({ ids: ["a"] });
    expect(result.current?.find?.value).toBe("");
  });

  it("keeps a typed find across a fresh selection array of the same mailbox", () => {
    const { result, rerender } = opened(["a"]);
    act(() => result.current?.find?.onChange("a8"));
    rerender({ ids: ["a"] });
    expect(result.current?.find?.value).toBe("a8");
    expect(result.current?.folders.map((f) => f.id)).toEqual(["a8"]);
  });
});
