/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { usePlaceList, type PlaceList } from "../../src/place-list/place-list.js";

/**
 * A conversation row stands for the letter open in the reader: the walk still walks the row, but an
 * enter, an arrow scroll or a press on that row must enter the shown letter's visit, not the row's
 * own record nobody shows.
 */

const letter = (id: string): EngineMessage =>
  ({ id, threadId: "one thread", unread: true }) as unknown as EngineMessage;

type Over = { openId?: string; openMessage?: EngineMessage; openRowId?: string };

afterEach(cleanup);

function mount(initial: Over = {}) {
  let over = initial;
  const open = vi.fn();
  const onAct = vi.fn();
  const build = () => ({
    rows: [letter("latest"), letter("next"), letter("old")],
    openId: "old",
    openMessage: letter("old"),
    openRowId: "latest",
    open,
    markSeen: () => true,
    act: onAct,
    entered: { letter: null, taken: vi.fn() },
    walk: {
      list: "history",
      columns: 2 as const,
      labels: { next: "Next", prev: "Previous", open: "Open" },
    },
    arrival: "first" as const,
    ...over,
  });
  const view = renderHook(() => usePlaceList(build()));
  return {
    open,
    onAct,
    result: view.result,
    rerender: (o: Over) => {
      over = o;
      view.rerender(() => usePlaceList(build()));
    },
  };
}

it("entering, scrolling and pressing the row each enter the shown letter's visit", () => {
  const steps: ((list: PlaceList) => void)[] = [
    (list) => list.walk.zone.reader.onEnter(),
    (list) => list.walk.zone.reader.onScrollKey(null),
    (list) => list.press("latest"),
  ];
  for (const step of steps) {
    const { open, result } = mount();
    expect(result.current.visit?.wiring.record.entered, "unentered before the step").toBe(false);
    act(() => step(result.current));
    expect(result.current.visit?.wiring.record.entered, "entered by the step").toBe(true);
    expect(result.current.openId).toBe("old");
    expect(result.current.cursor).toBe("latest");
    expect(open).not.toHaveBeenCalled();
  }
});

it("pressing another row opens it and enters the new letter once it is shown", () => {
  const { open, result, rerender } = mount();
  act(() => result.current.press("next"));
  expect(open.mock.calls).toEqual([["next"]]);
  expect(result.current.visit?.wiring.record.entered, "the old letter stays unentered").toBe(false);
  rerender({ openId: "next", openMessage: undefined, openRowId: undefined });
  expect(result.current.visit?.openId).toBe("next");
  expect(result.current.visit?.wiring.record.entered).toBe(true);
  expect(result.current.cursor).toBe("next");
});
