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
  } as EngineMessage;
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

it("parses each arrival instant once per open: earlier ids newest arrival first, older id last", () => {
  const instants = new Set([isoUtc(2024), isoUtc(2025), isoUtc(2026)]);
  const a = letter("a", { date: isoUtc(2024), sortAt: isoUtc(2024) });
  const b = letter("b", { date: isoUtc(2026), sortAt: isoUtc(2026) });
  const c = letter("c", { date: isoUtc(2025), sortAt: isoUtc(2025) });
  const d = letter("d", { date: isoUtc(2025), sortAt: isoUtc(2025) });
  const messages = [a, b, c, d];
  const realParse = Date.parse;
  const seen: string[] = [];
  const spy = vi.spyOn(Date, "parse").mockImplementation((value: string) => {
    if (typeof value === "string" && instants.has(value)) seen.push(value);
    return realParse(value);
  });
  try {
    const model = openFolderWith(messages);
    expect(model.earlier.map((m) => m.id)).toEqual(["b", "d", "c", "a"]);
    expect(seen.length).toBe(4);
  } finally {
    spy.mockRestore();
  }
});

it("keeps the input order and hands back the original letter objects", () => {
  const a = letter("a", { date: isoUtc(2024), sortAt: isoUtc(2024) });
  const b = letter("b", { date: isoUtc(2026), sortAt: isoUtc(2026) });
  const c = letter("c", { date: isoUtc(2025), sortAt: isoUtc(2025) });
  const d = letter("d", { date: isoUtc(2025), sortAt: isoUtc(2025) });
  const messages = [a, b, c, d];
  const model = openFolderWith(messages);
  expect(messages.map((m) => m.id)).toEqual(["a", "b", "c", "d"]);
  expect(model.earlier[0]).toBe(b);
});
