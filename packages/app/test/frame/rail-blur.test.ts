/** @vitest-environment jsdom */
/** Losing the window's focus mid-drag ends the gesture whole: nothing active, nothing left over, no drop. */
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

/** A letter without the tag, as the sister fixture in rail-pointer-owner.test.ts. */
const letter = { mailboxId: "mb", folder: "INBOX", triage: null, labels: [] } as unknown as EngineMessage;
const source: DragSource = {
  ids: ["m1"],
  rows: 1,
  messages: [letter],
  label: { from: "sender", subject: "hello" },
  selection: false,
};
const onDrop = vi.fn();

let row: HTMLButtonElement;

function press(type: string, id: number, kind: string, x: number): void {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 10 });
  Object.assign(ev, { pointerId: id, pointerType: kind });
  (type === "pointerdown" ? row : window).dispatchEvent(ev);
}
const lit = () => document.body.classList.contains("dnd-active");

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
      sourceFor: (id) => (id === "m1" ? source : null),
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

describe("losing the window's focus ends the drag", () => {
  it("blur over a tag leaves nothing behind and the late release drops nothing", () => {
    press("pointerdown", 1, "mouse", 10);
    press("pointermove", 1, "mouse", 40);
    expect(lit(), "the drag is on").toBe(true);
    window.dispatchEvent(new Event("blur"));
    expect(lit(), "blur ends the drag").toBe(false);
    expect(document.querySelector(".drag-ghost"), "the ghost is gone").toBe(null);
    expect(feed.set.mock.lastCall).toEqual([null]);
    press("pointerup", 1, "mouse", 40);
    expect(onDrop, "the late release drops nothing").not.toHaveBeenCalled();
  });

  it("a fresh press after the blur still drops once", () => {
    press("pointerdown", 1, "mouse", 10);
    press("pointermove", 1, "mouse", 40);
    window.dispatchEvent(new Event("blur"));
    press("pointerdown", 1, "mouse", 10);
    press("pointermove", 1, "mouse", 40);
    press("pointerup", 1, "mouse", 40);
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(onDrop.mock.calls[0]?.[0]).toEqual({ kind: "tag", tagId: "tag" });
  });
});
