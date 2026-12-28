/** @vitest-environment jsdom */
import { cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PointerEvent, RefObject } from "react";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import { useEventClipboard } from "../../src/calendar/use-event-clipboard.js";

const spies = vi.hoisted(() => ({
  slotShift: vi.fn((_face: object, _slot: { day: string; minute?: number }) => ({ days: 0, minutes: 0 })),
}));

vi.mock("@ohmail/app-logic/keys", () => ({ useKeyBindings: () => {} }));
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { engine: {} } }),
  useReport: () => vi.fn(),
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("../../src/calendar/copy-keys.js", () => ({
  copyKeys: () => [],
  copyVerb: () => null,
  freeToCopy: () => true,
}));
vi.mock("../../src/calendar/use-copy-event.js", () => ({
  useCopyEvent: () => ({ source: () => ({}), copy: vi.fn() }),
}));
vi.mock("../../src/calendar/event-copy.js", () => ({ slotShift: spies.slotShift }));

const originalPoint = document.elementFromPoint;
const originalWidth = window.innerWidth;
const added: HTMLElement[] = [];
afterEach(() => {
  cleanup();
  for (const node of added.splice(0)) node.remove();
  document.elementFromPoint = originalPoint;
  Object.defineProperty(window, "innerWidth", { value: originalWidth, configurable: true });
  spies.slotShift.mockClear();
});

function surface() {
  const props = {
    where: { place: "week", anchor: "2026-12-28" },
    route: { words: {} },
    port: "paste-width-port",
    zone: "Zurich",
    zones: [],
    cursor: 480,
    keysHere: true,
  } as unknown as Parameters<typeof useEventClipboard>[0];
  const actions = {
    proposal: {},
    busy: false,
    question: null,
  } as unknown as Parameters<typeof useEventClipboard>[1];
  const view = document.createElement("div");
  const cell = document.createElement("div");
  cell.dataset.calDropDay = "2026-12-29";
  cell.dataset.calDropKind = "time";
  cell.getBoundingClientRect = () => ({ top: 0, height: 1440 }) as DOMRect;
  view.append(cell);
  document.body.append(view);
  added.push(view);
  const ref = { current: view } as RefObject<HTMLDivElement | null>;
  const render = renderHook(() => useEventClipboard(props, actions, ref));
  const move = () =>
    render.result.current.hover.onPointerMoveCapture({
      target: cell,
      clientX: 12,
      clientY: 720,
    } as unknown as PointerEvent<HTMLDivElement>);
  return { render, view, cell, move };
}

it("a width change drops the stale point, so the paste answers at the keyboard cursor", () => {
  const { render, view, cell, move } = surface();
  document.elementFromPoint = () => cell;
  render.result.current.remember({} as CalendarEventFace, false);
  move();
  cell.dataset.calDropDay = "2026-12-30";
  Object.defineProperty(window, "innerWidth", { value: originalWidth - 424, configurable: true });
  window.dispatchEvent(new Event("resize"));
  fireEvent.paste(view);
  expect(spies.slotShift.mock.calls[0]?.[1]).toEqual({ day: "2026-12-28", minute: 480 });
});

it("a resize at an unchanged width keeps the point until the width really moves", () => {
  const { render, view, cell, move } = surface();
  document.elementFromPoint = () => cell;
  render.result.current.remember({} as CalendarEventFace, false);
  move();
  window.dispatchEvent(new Event("resize"));
  fireEvent.paste(view);
  expect(spies.slotShift.mock.calls[0]?.[1]).toEqual({ day: "2026-12-29", minute: 720 });
  Object.defineProperty(window, "innerWidth", { value: originalWidth - 424, configurable: true });
  window.dispatchEvent(new Event("resize"));
  fireEvent.paste(view);
  expect(spies.slotShift.mock.calls[1]?.[1]).toEqual({ day: "2026-12-28", minute: 480 });
});
