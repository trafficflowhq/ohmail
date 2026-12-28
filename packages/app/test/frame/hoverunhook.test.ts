/** @vitest-environment jsdom */
/** A move that returns with the button already up ends the drag: hover after a lost release drags nothing. */
import type { EngineMessage } from "@ohmail/wire";
import { cleanup, renderHook } from "@testing-library/react";
import type { DragSource } from "@ohmail/app-logic/lists/drag-source";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRailDrag } from "../../src/frame/rail-drag.js";

const { feed, engine } = vi.hoisted(() => ({
  feed: { set: vi.fn(), read: () => null, subscribe: () => () => undefined },
  engine: {},
}));
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { engine } }),
  useDragFeed: () => feed,
}));

/** A letter without the tag, as the sister fixture in rail-blur.test.ts. */
const letter = { mailboxId: "mb", folder: "INBOX", triage: null, labels: [] } as unknown as EngineMessage;
const source: DragSource = {
  ids: ["m1"],
  rows: 1,
  messages: [letter],
  label: { from: "sender", subject: "hello" },
  selection: false,
};
const onDrop = vi.fn();
const sourceFor = vi.fn((id: string) => (id === "m1" ? source : null));

let row: HTMLButtonElement;

function press(type: string, id: number, kind: string, x: number, buttons: number): void {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 10, buttons });
  Object.assign(ev, { pointerId: id, pointerType: kind });
  (type === "pointerdown" ? row : window).dispatchEvent(ev);
}
const lit = () => document.body.classList.contains("dnd-active");
const ghost = () => document.querySelector(".drag-ghost");

beforeEach(() => {
  vi.clearAllMocks();
  row = document.createElement("button");
  row.dataset.id = "m1";
  const tag = document.createElement("div");
  tag.dataset.railTagId = "tag";
  document.body.append(row, tag);
  document.elementFromPoint = () => tag;
  window.matchMedia = (() => ({ matches: true })) as unknown as typeof window.matchMedia;
  renderHook(() =>
    useRailDrag({
      rows: "button",
      page: () => document,
      sourceFor,
      onDrop,
    }),
  );
});
afterEach(() => {
  cleanup();
  delete (document as { elementFromPoint?: unknown }).elementFromPoint;
  delete (window as { matchMedia?: unknown }).matchMedia;
  document.body.replaceChildren();
});

describe("a move that returns with the button up ends the drag", () => {
  it("a mid-drag move reporting no held button cancels: nothing active, no ghost, no feed, no drop", () => {
    press("pointerdown", 1, "mouse", 10, 1);
    press("pointermove", 1, "mouse", 40, 1);
    expect(lit(), "the drag is on").toBe(true);
    press("pointermove", 1, "mouse", 70, 0);
    expect(lit(), "the button-up move ends the drag").toBe(false);
    expect(ghost(), "the ghost is gone").toBe(null);
    expect(feed.set.mock.lastCall).toEqual([null]);
    press("pointerup", 1, "mouse", 70, 0);
    expect(onDrop, "the late release drops nothing").not.toHaveBeenCalled();
  });

  it("a first move past the slop with no held button resolves no source and drags nothing", () => {
    press("pointerdown", 1, "mouse", 10, 1);
    press("pointermove", 1, "mouse", 70, 0);
    expect(sourceFor, "no source lookup").not.toHaveBeenCalled();
    expect(lit(), "nothing drags on hover").toBe(false);
    expect(ghost(), "no ghost").toBe(null);
    press("pointerup", 1, "mouse", 70, 0);
    expect(onDrop, "the late release drops nothing").not.toHaveBeenCalled();
  });

  it("another pointer moving without a held button leaves the drag on, and the release drops once", () => {
    press("pointerdown", 1, "mouse", 10, 1);
    press("pointermove", 1, "mouse", 40, 1);
    press("pointermove", 2, "pen", 70, 0);
    expect(lit(), "the pen's move leaves the drag on").toBe(true);
    press("pointerup", 1, "mouse", 70, 0);
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(onDrop.mock.calls[0]?.[0]).toEqual({ kind: "tag", tagId: "tag" });
  });
});
