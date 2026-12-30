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
            verbRead: () => ({
              get: (kind: string, id: string) =>
                kind === "message" && (id === "a" || id === "b")
                  ? { mailboxId: "a", folder: id === "a" ? "INBOX" : "Box8" }
                  : undefined,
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
  useMailboxFacts: () => [{ id: "a", address: "a@studio.example", junkFolder: null }],
}));
vi.mock("@ohmail/app-logic/folder", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/folder")>()),
  foldersToMoveInto: () =>
    Array.from({ length: 9 }, (_, i) => ({
      folder: { mailboxId: "a", id: String(i), name: `Box${i}` },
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

describe("the move menu when the selection shrinks below the find line", () => {
  it("keeps the folders after a letter that no longer leaves any", () => {
    const { result, rerender } = opened(["a", "b"]);
    expect(result.current?.folders.map((f) => f.id)).toEqual(["0", "1", "2", "3", "4", "5", "6", "7"]);
    act(() => result.current?.find?.onChange("Box8"));
    expect(result.current?.folders.map((f) => f.id)).toEqual(["8"]);
    rerender({ ids: ["a", "b"] });
    expect(result.current?.find?.value).toBe("Box8");
    expect(result.current?.folders.map((f) => f.id)).toEqual(["8"]);
    rerender({ ids: ["b"] });
    expect(result.current?.folders.map((f) => f.id)).toEqual(["0", "1", "2", "3", "4", "5", "6", "7"]);
    expect(result.current?.find).toBeUndefined();
    rerender({ ids: ["a", "b"] });
    expect(result.current?.find?.value).toBe("");
    expect(result.current?.folders.map((f) => f.id)).toEqual(["0", "1", "2", "3", "4", "5", "6", "7"]);
  });
});
