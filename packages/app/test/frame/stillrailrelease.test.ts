/** @vitest-environment jsdom */
/** Under reduced motion the ghost leaves at once on release, with no transition to wait for. */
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

function press(type: string, id: number, kind: string, x: number): void {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 10 });
  Object.assign(ev, { pointerId: id, pointerType: kind });
  (type === "pointerdown" ? row : window).dispatchEvent(ev);
}
const ghost = () => document.querySelector(".drag-ghost");

/** Drag from the row out over empty space, so the release springs back rather than dropping. */
function dragOut(): void {
  press("pointerdown", 1, "mouse", 10);
  press("pointermove", 1, "mouse", 40);
  expect(ghost(), "the drag carries a ghost").not.toBe(null);
}

beforeEach(() => {
  vi.clearAllMocks();
  row = document.createElement("button");
  row.dataset.id = "m1";
  document.body.append(row);
  document.elementFromPoint = () => null;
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

describe("a released ghost respects reduced motion", () => {
  it("with the stamp on the root, the release leaves no ghost at once and drops nothing", () => {
    dragOut();
    document.documentElement.dataset.rm = "1";
    press("pointerup", 1, "mouse", 40);
    expect(ghost(), "the ghost is gone the moment the pointer lifts").toBe(null);
    expect(onDrop, "the release over empty space drops nothing").not.toHaveBeenCalled();
  });

  it("without the stamp, the ghost stays until its transition ends, then is removed", () => {
    dragOut();
    press("pointerup", 1, "mouse", 40);
    const held = ghost();
    expect(held, "the ghost waits for its transition").not.toBe(null);
    held?.dispatchEvent(new Event("transitionend"));
    expect(ghost(), "the end of the transition takes the ghost out").toBe(null);
  });
});
