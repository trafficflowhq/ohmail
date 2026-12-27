/** @vitest-environment jsdom */
import { cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PointerEvent, RefObject } from "react";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import { useEventClipboard } from "../../src/calendar/use-event-clipboard.js";

const spies = vi.hoisted(() => ({
  engine: {},
  slotShift: vi.fn(() => ({ days: 0, minutes: 0 })),
  report: vi.fn(),
  copy: vi.fn(),
  moveVersion: vi.fn(() => true),
  start: vi.fn(),
}));

vi.mock("@ohmail/app-logic/keys", () => ({ useKeyBindings: () => {} }));
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { engine: spies.engine } }),
  useReport: () => spies.report,
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("../../src/calendar/copy-keys.js", () => ({
  copyKeys: () => [],
  copyVerb: () => null,
  freeToCopy: () => true,
}));
vi.mock("../../src/calendar/use-copy-event.js", () => ({
  useCopyEvent: () => ({ source: () => ({}), copy: spies.copy }),
}));
vi.mock("../../src/calendar/event-copy.js", () => ({ slotShift: spies.slotShift }));

afterEach(() => {
  spies.slotShift.mockClear();
});

it("pastes at the pointer's minute after the day scrolled under a still pointer", () => {
  const props = {
    where: { place: "day", anchor: "2026-12-27" },
    route: { words: {} },
    port: "pastehour-port",
    zone: "Zurich",
    zones: [],
    cursor: 480,
    keysHere: true,
  } as unknown as Parameters<typeof useEventClipboard>[0];
  const actions = {
    proposal: {},
    busy: false,
    question: null,
    moveVersion: spies.moveVersion,
    start: spies.start,
  } as unknown as Parameters<typeof useEventClipboard>[1];
  const view = document.createElement("div");
  const cell = document.createElement("div");
  cell.dataset.calDropDay = "2026-12-27";
  cell.dataset.calDropKind = "time";
  view.append(cell);
  document.body.append(view);
  let top = -300;
  cell.getBoundingClientRect = () => ({ top, height: 1440 }) as DOMRect;
  const original = document.elementFromPoint;
  document.elementFromPoint = () => cell;
  const viewRef = { current: view } as RefObject<HTMLDivElement | null>;
  const { result } = renderHook(() => useEventClipboard(props, actions, viewRef));

  result.current.remember({} as CalendarEventFace, false);
  result.current.hover.onPointerMoveCapture({
    target: cell,
    clientX: 12,
    clientY: 240,
  } as unknown as PointerEvent<HTMLDivElement>);

  top = -420;
  fireEvent.scroll(view);
  fireEvent.paste(view);
  expect(spies.slotShift.mock.calls[0]?.[1]).toEqual({ day: "2026-12-27", minute: 660 });

  result.current.hover.onPointerLeave();
  fireEvent.paste(view);
  expect(spies.slotShift.mock.calls[1]?.[1]).toEqual({ day: "2026-12-27", minute: 480 });

  document.elementFromPoint = original;
  cleanup();
  view.remove();
});
