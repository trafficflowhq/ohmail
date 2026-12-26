/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useFolderList, type FolderInput } from "../../src/folder/model.js";

vi.mock("../../src/place-list/place-list.js", async (load) => ({
  ...(await load<typeof import("../../src/place-list/place-list.js")>()),
  usePlaceList: (input: unknown) => input,
}));

/** A day of May 2026, as both the date and the arrival instant of the letter. */
const at = (day: number): string => new Date(Date.UTC(2026, 4, day)).toISOString();

function letter(id: string, day: number, unread: boolean): EngineMessage {
  return {
    id,
    accountId: "acct",
    mailboxId: "box",
    threadId: null,
    messageIdHeader: null,
    subject: "",
    from: { name: null, address: "someone@example.org" },
    to: [],
    cc: [],
    date: at(day),
    sortAt: at(day),
    folder: "Box",
    snippet: "",
    unread,
    hasAttachments: false,
    attachmentCount: 0,
    sensitivity: {
      sensitive: false,
      category: null,
      no_ai: false,
      no_forward: false,
      no_kb: false,
      priority: false,
    },
    triage: null,
    labels: [],
    remoteContent: "none",
    updatedAt: at(1),
  };
}

function inputWith(
  messages: readonly EngineMessage[],
  over: { tail?: readonly EngineMessage[]; openId?: string | null } = {},
): FolderInput {
  return {
    folder: { id: "box", name: "Box" },
    folderId: "box",
    folders: [],
    openFolder: () => {},
    messages,
    settled: true,
    owed: false,
    openId: null,
    stamp: (iso: string) => iso,
    ...over,
  } as unknown as FolderInput;
}

it("an older unread letter held from the pages below stays with the unread, above the newer read one", () => {
  const newer = letter("new", 2, false);
  const older = letter("old", 1, true);
  const view = renderHook((props) => useFolderList(props), { initialProps: inputWith([newer, older]) });
  expect(view.result.current.fresh.map((m) => m.id)).toEqual(["old"]);
  expect(view.result.current.earlier.map((m) => m.id)).toEqual(["new"]);
  expect(view.result.current.list.rows.map((m) => m.id)).toEqual(["old", "new"]);
  view.rerender(inputWith([newer], { tail: [older] }));
  expect(view.result.current.fresh.map((m) => m.id)).toEqual(["old"]);
  expect(view.result.current.earlier.map((m) => m.id)).toEqual(["new"]);
  expect(view.result.current.list.rows.map((m) => m.id)).toEqual(["old", "new"]);
});

it("the open letter keeps its group while it is read in place, and files under what came before once left", () => {
  const newer = letter("new", 2, false);
  const older = letter("old", 1, true);
  const readOld = letter("old", 1, false);
  const view = renderHook((props) => useFolderList(props), {
    initialProps: inputWith([newer], { tail: [older], openId: "old" }),
  });
  expect(view.result.current.list.rows.map((m) => m.id)).toEqual(["old", "new"]);
  view.rerender(inputWith([newer], { tail: [readOld], openId: "old" }));
  expect(view.result.current.list.rows.map((m) => m.id)).toEqual(["old", "new"]);
  view.rerender(inputWith([newer], { tail: [readOld], openId: null }));
  expect(view.result.current.fresh).toEqual([]);
  expect(view.result.current.earlier.map((m) => m.id)).toEqual(["new", "old"]);
});
