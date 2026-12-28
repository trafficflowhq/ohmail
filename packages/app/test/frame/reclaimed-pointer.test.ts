/** @vitest-environment jsdom */
/** A new press with the same pointer ends the drag that came before it, even when its release was lost outside the window. */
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
const letterOf = (id: string) =>
  ({ mailboxId: "mb", folder: "INBOX", triage: null, labels: [] }) as unknown as EngineMessage;
const sourceOf = (id: string): DragSource | null =>
  id === "row-a" || id === "row-b"
    ? {
        ids: [id],
        rows: 1,
        messages: [letterOf(id)],
        label: { from: "sender", subject: "hello" },
        selection: false,
      }
    : null;
const onDrop = vi.fn();
let rowA: HTMLButtonElement;
let rowB: HTMLButtonElement;
let plain: HTMLDivElement;
function press(type: string, id: number, target: Element, x: number): void {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 10 });
  Object.assign(ev, { pointerId: id, pointerType: "mouse" });
  (type === "pointerdown" ? target : window).dispatchEvent(ev);
}
const down = (id: number, target: Element): void => press("pointerdown", id, target, 10);
const move = (id: number, x: number): void => press("pointermove", id, window, x);
const release = (id: number, x: number): void => press("pointerup", id, window, x);
const ghost = (): Element | null => document.querySelector(".drag-ghost");
const lit = (): boolean => document.body.classList.contains("dnd-active");

beforeEach(() => {
  vi.clearAllMocks();
  rowA = document.createElement("button");
  rowA.dataset.id = "row-a";
  rowB = document.createElement("button");
  rowB.dataset.id = "row-b";
  plain = document.createElement("div");
  const tag = document.createElement("div");
  tag.dataset.railTagId = "tag";
  document.body.append(rowA, rowB, plain, tag);
  document.elementFromPoint = () => tag;
  window.matchMedia = (() => ({ matches: true })) as unknown as typeof window.matchMedia;
  renderHook(() => useRailDrag({ rows: "button", page: () => document, sourceFor: sourceOf, onDrop }));
});
afterEach(() => {
  cleanup();
  delete (document as { elementFromPoint?: unknown }).elementFromPoint;
  delete (window as { matchMedia?: unknown }).matchMedia;
  document.body.replaceChildren();
});

describe("a new press with the same pointer reclaims it", () => {
  it("a second press on another row leaves the second letter to be dropped", () => {
    down(1, rowA);
    move(1, 40);
    expect(lit(), "the first drag is on").toBe(true);
    down(1, rowB);
    expect(ghost(), "the first ghost is gone").toBe(null);
    expect(lit(), "nothing is lit after the reclaim").toBe(false);
    move(1, 40);
    release(1, 40);
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(onDrop.mock.calls[0]?.[0]).toEqual({ kind: "tag", tagId: "tag" });
    expect(onDrop.mock.calls[0]?.[1]).toEqual(expect.objectContaining({ ids: ["row-b"] }));
  });

  it("a press on a plain div ends the drag and the later release drops nothing", () => {
    down(1, rowA);
    move(1, 40);
    down(1, plain);
    expect(ghost(), "the ghost is gone").toBe(null);
    expect(lit(), "nothing is lit after the press on the div").toBe(false);
    release(1, 40);
    expect(onDrop, "the lost drag drops nothing").not.toHaveBeenCalled();
  });

  it("another pointer's press leaves the first drag free to drop", () => {
    down(1, rowA);
    move(1, 40);
    down(2, rowB);
    expect(lit(), "the first drag stays on").toBe(true);
    move(1, 40);
    release(1, 40);
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(onDrop.mock.calls[0]?.[1]).toEqual(expect.objectContaining({ ids: ["row-a"] }));
  });
});
