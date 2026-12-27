/** @vitest-environment jsdom */
/** The release applies the tag under the pointer at lift-off, not the one the last move lit. */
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
let red: HTMLElement;
let blue: HTMLElement;

function press(type: string, id: number, kind: string, x: number): void {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 10 });
  Object.assign(ev, { pointerId: id, pointerType: kind });
  (type === "pointerdown" ? row : window).dispatchEvent(ev);
}

/** Press on the row and drag it out past the threshold, over the red tag. */
function dragOverRed(): void {
  press("pointerdown", 1, "mouse", 10);
  press("pointermove", 1, "mouse", 40);
}

beforeEach(() => {
  vi.clearAllMocks();
  row = document.createElement("button");
  row.dataset.id = "m1";
  red = document.createElement("div");
  red.dataset.railTagId = "red";
  blue = document.createElement("div");
  blue.dataset.railTagId = "blue";
  document.body.append(row, red, blue);
  document.elementFromPoint = (x: number) => (x === 40 ? red : x === 70 ? blue : null);
  document.documentElement.dataset.rm = "1";
  window.matchMedia = (() => ({ matches: false })) as unknown as typeof window.matchMedia;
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
  delete document.documentElement.dataset.rm;
  delete (document as { elementFromPoint?: unknown }).elementFromPoint;
  delete (window as { matchMedia?: unknown }).matchMedia;
  document.body.replaceChildren();
});

describe("the release applies the tag under the pointer", () => {
  it("a drag last moved over red but released over blue drops blue", () => {
    dragOverRed();
    press("pointerup", 1, "mouse", 70);
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(onDrop).toHaveBeenCalledWith({ kind: "tag", tagId: "blue" }, source);
  });

  it("released over empty space drops nothing", () => {
    dragOverRed();
    press("pointerup", 1, "mouse", 100);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("released over red drops red once", () => {
    dragOverRed();
    press("pointerup", 1, "mouse", 40);
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(onDrop).toHaveBeenCalledWith({ kind: "tag", tagId: "red" }, source);
  });
});
