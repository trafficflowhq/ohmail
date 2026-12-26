/** @vitest-environment jsdom */
/** A drag belongs to the pointer that pressed: another pointer's move and release stay out of it. */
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

/** A letter without the tag, as the sister fixture in rail-drag.test.tsx. */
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

describe("a drag belongs to the pointer that pressed it", () => {
  it("another pointer's release drops nothing and leaves the drag alive", () => {
    press("pointerdown", 1, "mouse", 10);
    press("pointermove", 1, "mouse", 40);
    expect(lit(), "the drag is on").toBe(true);
    press("pointerdown", 2, "touch", 50);
    press("pointerup", 2, "touch", 50);
    expect(onDrop, "the second pointer's release drops nothing").not.toHaveBeenCalled();
    expect(lit(), "the drag survives the second pointer").toBe(true);
    press("pointercancel", 1, "mouse", 40);
    expect(onDrop, "the cancel drops nothing").not.toHaveBeenCalled();
    expect(lit(), "the cancel ends the drag").toBe(false);
  });

  it("another pointer neither starts, moves nor ends the drag", () => {
    press("pointerdown", 1, "mouse", 10);
    press("pointermove", 2, "touch", 50);
    expect(lit(), "another pointer's move does not start a drag").toBe(false);
    press("pointermove", 1, "mouse", 40);
    expect(lit(), "the pressing pointer's move starts it").toBe(true);
    press("pointercancel", 2, "touch", 50);
    expect(lit(), "another pointer's cancel keeps the drag").toBe(true);
    press("pointerup", 1, "mouse", 40);
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(onDrop.mock.calls[0]?.[0]).toEqual({ kind: "tag", tagId: "tag" });
  });
});
