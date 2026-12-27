/** @vitest-environment jsdom */
import { cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PointerEvent, RefObject } from "react";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import type { Slot } from "../../src/calendar/event-copy.js";
import { useEventClipboard } from "../../src/calendar/use-event-clipboard.js";

const spies = vi.hoisted(() => ({
  slotShift: vi.fn((_face: CalendarEventFace, _slot: Slot) => ({ days: 0, minutes: 0 })),
}));

vi.mock("@ohmail/app-logic/keys", () => ({ useKeyBindings: () => {} }));
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { engine: {} } }),
  useReport: () => () => {},
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("../../src/calendar/copy-keys.js", () => ({
  copyKeys: () => [],
  copyVerb: () => null,
  freeToCopy: () => true,
}));
vi.mock("../../src/calendar/use-copy-event.js", () => ({
  useCopyEvent: () => ({ source: () => ({}), copy: () => {} }),
}));
vi.mock("../../src/calendar/event-copy.js", () => ({ slotShift: spies.slotShift }));

const originals = { at: document.elementFromPoint, hits: document.elementsFromPoint };
afterEach(() => {
  document.elementFromPoint = originals.at;
  document.elementsFromPoint = originals.hits;
  spies.slotShift.mockClear();
  cleanup();
  document.body.replaceChildren();
});

function mount(cursor: number | null) {
  const props = {
    where: { place: "week", anchor: "2026-12-28" },
    route: { words: {} },
    cursor,
    keysHere: true,
  } as unknown as Parameters<typeof useEventClipboard>[0];
  const actions = { proposal: {} } as unknown as Parameters<typeof useEventClipboard>[1];
  const view = document.createElement("div");
  document.body.append(view);
  const ref = { current: view } as RefObject<HTMLDivElement | null>;
  const { result } = renderHook(() => useEventClipboard(props, actions, ref));
  result.current.remember({} as CalendarEventFace, false);
  return { result, view };
}

function pasteOver(result: ReturnType<typeof mount>["result"], view: Element, target: Element) {
  const move = { target, clientX: 150, clientY: 15 } as unknown as PointerEvent<HTMLDivElement>;
  result.current.hover.onPointerMoveCapture(move);
  fireEvent.paste(view);
}

const el = (tag: string, attrs: Record<string, string> = {}, ...kids: Element[]) => {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.append(...kids);
  return node;
};

it("pastes on the all-day day when the pointer rests on a button in the lane", () => {
  const { result, view } = mount(480);
  const span = el("span", { "data-cal-drop-day": "2026-12-29", "data-cal-drop-kind": "all-day" });
  span.getBoundingClientRect = () => ({ left: 100, right: 200 }) as DOMRect;
  const button = el("button");
  view.append(el("div", { "data-cal-all-day-lane": "" }, span, button));
  document.elementFromPoint = () => button;
  pasteOver(result, view, button);
  expect(spies.slotShift.mock.calls[0]?.[1]).toEqual({ day: "2026-12-29" });
});

it("pastes on the month day whose date button holds the pointer", () => {
  const { result, view } = mount(null);
  const cell = el("span", { "data-cal-drop-day": "2026-12-29", "data-cal-drop-kind": "month" });
  const button = el("button", { class: "oh-mo-date" });
  view.append(el("div", { class: "oh-mo-week" }, cell, el("div", { class: "oh-mo-n" }, button)));
  document.elementFromPoint = () => button;
  document.elementsFromPoint = () => [button, cell];
  pasteOver(result, view, button);
  expect(spies.slotShift.mock.calls[0]?.[1]).toEqual({ day: "2026-12-29" });
});

it("keeps the day of the cell the pointer rests on itself", () => {
  const { result, view } = mount(null);
  const cell = el("span", { "data-cal-drop-day": "2026-12-29", "data-cal-drop-kind": "month" });
  view.append(cell);
  document.elementFromPoint = () => cell;
  document.elementsFromPoint = () => [cell];
  pasteOver(result, view, cell);
  expect(spies.slotShift.mock.calls[0]?.[1]).toEqual({ day: "2026-12-29" });
});
