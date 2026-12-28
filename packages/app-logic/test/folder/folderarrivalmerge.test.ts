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
  } as unknown as EngineMessage;
}

function inputWith(
  messages: readonly EngineMessage[],
  over: { tail?: readonly EngineMessage[] } = {},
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

it("an older letter returning to the mirror sorts with the held page, not above it", () => {
  const c = letter("c", 3, false);
  const b = letter("b", 2, false);
  const z = letter("z", 1, false);
  const a = letter("a", 1, false);
  const view = renderHook((props) => useFolderList(props), {
    initialProps: inputWith([c], { tail: [b, z, a] }),
  });
  expect(view.result.current.earlier.map((m) => m.id)).toEqual(["c", "b", "z", "a"]);
  view.rerender(inputWith([c, a], { tail: [b, z] }));
  expect(view.result.current.earlier.map((m) => m.id)).toEqual(["c", "b", "z", "a"]);
  expect(view.result.current.list.rows.map((m) => m.id)).toEqual(["c", "b", "z", "a"]);
  expect(view.result.current.list.rows[3]).toBe(a);
});

it("a returning older letter that is unread stays with the unread, in arrival order below", () => {
  const c = letter("c", 3, false);
  const b = letter("b", 2, true);
  const z = letter("z", 1, false);
  const a = letter("a", 1, false);
  const messages = [c, a];
  const tail = [b, z];
  const view = renderHook((props) => useFolderList(props), { initialProps: inputWith(messages, { tail }) });
  expect(view.result.current.fresh.map((m) => m.id)).toEqual(["b"]);
  expect(view.result.current.earlier.map((m) => m.id)).toEqual(["c", "z", "a"]);
  /* The hook reads both sources; neither input array is reordered. */
  expect(messages.map((m) => m.id)).toEqual(["c", "a"]);
  expect(tail.map((m) => m.id)).toEqual(["b", "z"]);
});
