/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useFolderList, type FolderInput } from "../../src/folder/model.js";

vi.mock("../../src/place-list/place-list.js", async (load) => ({
  ...(await load<typeof import("../../src/place-list/place-list.js")>()),
  usePlaceList: (input: unknown) => input,
}));

const isoUtc = (year: number): string => new Date(Date.UTC(year, 0, 1)).toISOString();

function letter(id: string, over: Partial<Pick<EngineMessage, "date" | "sortAt" | "unread">>): EngineMessage {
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
    date: null,
    folder: "Box",
    snippet: "",
    unread: false,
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
    updatedAt: isoUtc(2025),
    ...over,
  };
}

function openFolderWith(messages: readonly EngineMessage[]): ReturnType<typeof useFolderList> {
  const input = {
    folder: { id: "box", name: "Box" },
    folderId: "box",
    folders: [],
    openFolder: () => {},
    messages,
    settled: true,
    owed: false,
    openId: null,
    stamp: (iso: string) => iso,
  } as unknown as FolderInput;
  const { result } = renderHook(() => useFolderList(input));
  return result.current;
}

it("opens a folder by arrival: newest arrivals first, equal arrivals by the newer id, no letter last", () => {
  const undated = letter("u", { date: null, sortAt: isoUtc(2026) });
  const plain = letter("a", { date: isoUtc(2025), sortAt: isoUtc(2025) });
  const twin = letter("b", { date: isoUtc(2025), sortAt: isoUtc(2025) });
  const ahead = letter("f", { date: isoUtc(2030), sortAt: isoUtc(2024) });
  const messages = [undated, plain, twin, ahead];
  const model = openFolderWith(messages);
  expect(model.earlier.map((m) => m.id)).toEqual(["u", "b", "a", "f"]);
  expect(messages.map((m) => m.id)).toEqual(["u", "a", "b", "f"]);
});

it("keeps the unread group first, each still by arrival", () => {
  const undated = letter("u", { date: null, sortAt: isoUtc(2026) });
  const plain = letter("a", { date: isoUtc(2025), sortAt: isoUtc(2025) });
  const twin = letter("b", { date: isoUtc(2025), sortAt: isoUtc(2025) });
  const ahead = letter("f", { date: isoUtc(2030), sortAt: isoUtc(2024), unread: true });
  const model = openFolderWith([undated, plain, twin, ahead]);
  expect(model.fresh.map((m) => m.id)).toEqual(["f"]);
  expect(model.earlier.map((m) => m.id)).toEqual(["u", "b", "a"]);
});
