/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useFolderList, type FolderInput } from "../../src/folder/model.js";

vi.mock("../../src/place-list/place-list.js", async (load) => ({
  ...(await load<typeof import("../../src/place-list/place-list.js")>()),
  usePlaceList: (input: unknown) => input,
}));

const mayUtc = (day: number): string => new Date(Date.UTC(2026, 4, day)).toISOString();

function letter(id: string, day: number): EngineMessage {
  return {
    id,
    accountId: "acct",
    mailboxId: "box",
    folder: "Box",
    date: mayUtc(day),
    sortAt: mayUtc(day),
    unread: false,
  } as unknown as EngineMessage;
}

function inputFor(messages: readonly EngineMessage[], tail?: readonly EngineMessage[]): FolderInput {
  return {
    folder: { id: "box", name: "Box" },
    folderId: "box",
    folders: [],
    openFolder: () => {},
    messages,
    tail,
    settled: true,
    owed: false,
    openId: null,
    stamp: (iso: string) => iso,
  } as unknown as FolderInput;
}

function renderFolder(props: FolderInput) {
  return renderHook((p: FolderInput) => useFolderList(p), { initialProps: props });
}

function parseWatch() {
  const realParse = Date.parse;
  const parsed: string[] = [];
  const spy = vi.spyOn(Date, "parse").mockImplementation((value: string) => {
    if (typeof value === "string") parsed.push(value);
    return realParse(value);
  });
  return { spy, parsed };
}

it("the mirror keeps its sorted arrivals when a later page joins them", () => {
  const mirror = [letter("a", 1), letter("b", 3)];
  const held = letter("c", 2);
  const firstDay = mayUtc(1);
  const secondDay = mayUtc(2);
  const thirdDay = mayUtc(3);
  const { spy, parsed } = parseWatch();
  const parsesOf = (iso: string) => parsed.filter((value) => value === iso).length;
  try {
    const view = renderFolder(inputFor(mirror));
    expect(parsesOf(firstDay)).toBe(1);
    parsed.length = 0;
    view.rerender(inputFor(mirror, [held]));
    expect(view.result.current.earlier.map((m) => m.id)).toEqual(["b", "c", "a"]);
    expect(parsesOf(firstDay)).toBe(0);
    expect(parsesOf(thirdDay)).toBe(0);
    expect(parsesOf(secondDay)).toBe(1);
  } finally {
    spy.mockRestore();
  }
});

it("a changed mirror stamps its arrivals once and the replaced page leaves", () => {
  const first = [letter("a", 1), letter("b", 3)];
  const gone = letter("c", 2);
  const next = [letter("a", 4), letter("b", 3)];
  const held = letter("d", 3);
  const fourthDay = mayUtc(4);
  const secondDay = mayUtc(2);
  const { spy, parsed } = parseWatch();
  const parsesOf = (iso: string) => parsed.filter((value) => value === iso).length;
  try {
    const view = renderFolder(inputFor(first, [gone]));
    expect(parsesOf(secondDay)).toBe(1);
    parsed.length = 0;
    view.rerender(inputFor(next, [held]));
    expect(view.result.current.earlier.map((m) => m.id)).toEqual(["a", "d", "b"]);
    expect(parsesOf(fourthDay)).toBe(1);
    expect(parsesOf(secondDay)).toBe(0);
  } finally {
    spy.mockRestore();
  }
});
