/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useFolderList, type FolderInput } from "../../src/folder/model.js";

vi.mock("../../src/place-list/place-list.js", async (load) => ({
  ...(await load<typeof import("../../src/place-list/place-list.js")>()),
  usePlaceList: (input: unknown) => input,
}));

/** A folder with no letter here, while the mailbox's first sync runs and its letters are still being filed. */
function empty(older: { available: boolean; exhausted: boolean; readToEnd: boolean }) {
  const input = {
    folder: { id: "box", name: "Box" },
    folderId: "box",
    folders: [],
    openFolder: () => {},
    messages: [],
    older: { items: [], loading: false, error: null, loadMore: () => {}, ...older },
    settled: false,
    owed: true,
    openId: null,
    stamp: (iso: string) => iso,
  } as unknown as FolderInput;
  const { loading, empty } = renderHook(() => useFolderList(input)).result.current;
  return { loading, empty };
}

it("a folder the mail server read to its end is empty, and no longer loading", () => {
  expect(empty({ available: true, exhausted: true, readToEnd: true })).toEqual({
    loading: false,
    empty: true,
  });
});

it("a folder the mail server gave no answer about is still loading", () => {
  expect(empty({ available: true, exhausted: true, readToEnd: false })).toEqual({
    loading: true,
    empty: false,
  });
});

it("a folder the mail server has not read to its end is still loading", () => {
  expect(empty({ available: true, exhausted: false, readToEnd: false })).toEqual({
    loading: true,
    empty: false,
  });
});

it("a client that asks no server waits for its own sync", () => {
  expect(empty({ available: false, exhausted: true, readToEnd: true })).toEqual({
    loading: true,
    empty: false,
  });
});
