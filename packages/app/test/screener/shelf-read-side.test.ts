/** The left swipe on a screened-out sender marks the WHOLE group it acts on read: the group's own
 * unread state, not only the newest letter's.
 */
/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineMessage, EngineMutation, ScreenerHeldMail, ScreenerSenderDTO } from "@ohmail/wire";
import { useScreenedRow } from "../../src/screener/list/use-screened-row.js";

const mocks = vi.hoisted(() => ({
  mutateAndReport: vi.fn(),
  useRowSwipe: vi.fn(),
  letter: { id: "b", unread: false } as EngineMessage,
}));

vi.mock("@ohmail/app-logic/engine", () => ({
  useEngineOrNull: () => ({ verbRead: () => ({ get: () => mocks.letter }) }),
}));
vi.mock("../../src/frame/room.js", () => ({
  usePressWhereOn: () => ({ mutateAndReport: mocks.mutateAndReport }),
}));
vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
}));
vi.mock("../../src/touch/index.js", async () => {
  const read = await import("../../src/touch/read-side.js");
  return { readSide: read.readSide, useRowSwipe: mocks.useRowSwipe };
});

function held(id: string, unread: boolean): ScreenerHeldMail {
  return { id, subject: "letter", time: "2026-12-01T09:00:00.000Z", body: "", unread };
}
function senderWith(helds: ScreenerHeldMail[]): ScreenerSenderDTO {
  return {
    id: "news-sender",
    segment: "screened_out",
    from: { name: null, address: "news@example.invalid" },
    initial: "n",
    time: "2026-12-02T09:00:00.000Z",
    scope: "sender",
    ai: null,
    held: helds,
    updatedAt: "2026-12-02T09:00:00.000Z",
  };
}
const choices = [
  { word: "Ohbox", icon: "ohbox" as const, label: "Ohbox", suggested: true, onPress: () => {} },
];

function rowWith(helds: ScreenerHeldMail[]) {
  mocks.useRowSwipe.mockImplementation((_id: string, sides: unknown) => sides);
  const { result } = renderHook(() => useScreenedRow(senderWith(helds), choices, "b", undefined));
  const left = mocks.useRowSwipe.mock.lastCall![1] as {
    left?: { label: string; press: () => void };
  };
  return { left: left.left, result };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.letter = { id: "b", unread: false } as EngineMessage;
});
afterEach(() => {
  vi.clearAllMocks();
});

describe("the left swipe of a screened-out sender row", () => {
  it("offers mark read and marks the whole group read when an older letter is unread", () => {
    const { left } = rowWith([held("a", true), held("b", false)]);
    expect(left?.label).toBe("verb.markRead");
    act(() => {
      left?.press();
    });
    expect(mocks.mutateAndReport.mock.calls).toEqual([
      [{ kind: "mark_seen", messageIds: ["a", "b"], unread: false }, null],
    ]);
  });

  it("keeps offering mark unread for the whole group when every letter is read", () => {
    const { left } = rowWith([held("a", false), held("b", false)]);
    expect(left?.label).toBe("verb.markUnread");
    act(() => {
      left?.press();
    });
    expect(mocks.mutateAndReport.mock.calls).toEqual([
      [{ kind: "mark_seen", messageIds: ["a", "b"], unread: true }, null],
    ]);
  });

  it("sends a group wider than the cap as several reads the route accepts", () => {
    const ids = Array.from({ length: 201 }, (_, i) => `id-${i}`);
    const { left } = rowWith(ids.map((id, i) => held(id, i === 0)));
    expect(left?.label).toBe("verb.markRead");
    act(() => {
      left?.press();
    });
    expect(mocks.mutateAndReport.mock.calls).toEqual([
      [{ kind: "mark_seen", messageIds: ids.slice(0, 200), unread: false }, null],
      [{ kind: "mark_seen", messageIds: ids.slice(200), unread: false }, null],
    ]);
  });
});
