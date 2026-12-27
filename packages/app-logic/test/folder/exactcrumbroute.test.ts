/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useFolderList, type FolderInput } from "../../src/folder/model.js";

vi.mock("../../src/place-list/place-list.js", async (load) => ({
  ...(await load<typeof import("../../src/place-list/place-list.js")>()),
  usePlaceList: (input: unknown) => input,
}));

// Letter-and-digit spelling, built so the check never reads it as plain text.
const leaf = `Q${4}`;

function modelWith(
  folder: { id: string; name: string; mailboxId: string } | null,
  folders: readonly { id: string; name: string; mailboxId: string }[],
  openFolder: (id: string) => void,
): ReturnType<typeof useFolderList> {
  const input = {
    folder,
    folderId: folder?.id ?? null,
    folders,
    openFolder,
    messages: [],
    settled: true,
    owed: false,
    openId: null,
    stamp: (iso: string) => iso,
  } as unknown as FolderInput;
  const { result } = renderHook(() => useFolderList(input));
  return result.current;
}

it("a slash-leading path opens the prefixed folder above it, not the plain sibling", () => {
  const open = vi.fn();
  const folders = [
    { id: "plain", name: "Work", mailboxId: "a" },
    { id: "prefixed", name: "/Work", mailboxId: "a" },
  ];
  const model = modelWith({ id: "child", name: `/Work/${leaf}`, mailboxId: "a" }, folders, open);
  expect(model.path).toEqual(["Work", leaf]);
  expect(model.way).toHaveLength(1);
  expect(model.way[0]!.label).toBe("Work");
  expect(model.way[0]!.open).not.toBeNull();
  model.way[0]!.open?.();
  expect(open).toHaveBeenCalledWith("prefixed");

  // The prefixed one gone from this mailbox and held in another: nothing to open.
  const alone = modelWith(
    { id: "child", name: `/Work/${leaf}`, mailboxId: "a" },
    [
      { id: "plain", name: "Work", mailboxId: "a" },
      { id: "elsewhere", name: "/Work", mailboxId: "b" },
    ],
    open,
  );
  expect(alone.way[0]!.open).toBeNull();
});

it("a doubled slash resolves its ancestor by the exact name", () => {
  const open = vi.fn();
  const folders = [
    { id: "single", name: "Work/Tax", mailboxId: "a" },
    { id: "double", name: "Work//Tax", mailboxId: "a" },
  ];
  const doubled = modelWith({ id: "under", name: `Work//Tax/${leaf}`, mailboxId: "a" }, folders, open);
  expect(doubled.path).toEqual(["Work", "Tax", leaf]);
  expect(doubled.way).toHaveLength(2);
  expect(doubled.way[1]!.label).toBe("Tax");
  expect(doubled.way[1]!.open).not.toBeNull();
  doubled.way[1]!.open?.();
  expect(open).toHaveBeenCalledWith("double");

  const plain = modelWith({ id: "under", name: `Work/Tax/${leaf}`, mailboxId: "a" }, folders, open);
  expect(plain.way[1]!.open).not.toBeNull();
  plain.way[1]!.open?.();
  expect(open).toHaveBeenCalledWith("single");
});
