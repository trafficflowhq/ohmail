/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { dayOfIso, readerZones, spanOfView, type HeldEdge } from "@ohmail/app-logic/calendar";
import { Words } from "../support/range-world.js";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import type { LayoutPlan, Route } from "../../src/frame/contract.js";
import type { CalendarViewProps } from "../../src/calendar/view.js";
import type { Where } from "../../src/calendar/where.js";
import { CurrentView } from "../../src/calendar/CalendarCurrentView.js";

vi.mock("../../src/calendar/patterns.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/calendar/patterns.js")>()),
  useMailPatterns: () => true,
}));
vi.mock("../../src/week/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/week/index.js")>();
  return { ...actual, weekView: { ...actual.weekView, View: () => null } };
});
afterEach(cleanup);

const anchor = "2026-11-18";
const frame = { api: { commands: {}, host: {} } } as unknown as FrameInner;
const route = { place: "week", sub: null, open: null, stage: null, words: {} } satisfies Route;
const where: Where = {
  place: "week",
  nowMs: 0,
  now: { day: dayOfIso(anchor)!, minutes: 0 },
  today: anchor,
  anchorDay: dayOfIso(anchor)!,
  anchor,
  span: spanOfView("week", anchor, 0),
  agenda: { first: anchor, last: anchor, days: 7, more: () => undefined, keepAt: () => undefined },
};
function timeProps(device: LayoutPlan["device"], size: LayoutPlan["size"]): CalendarViewProps {
  return {
    anchor: dayOfIso(anchor)!,
    events: [],
    capped: false,
    edge: { earlier: null, later: null, load: "none" },
    openId: null,
    clock: { zone: "Europe/Zurich", zones: readerZones(), nowMs: 0 },
    settings: {
      weekStart: 0,
      weekends: false,
      weekNumbers: false,
      secondZone: null,
      hours: { from: 360, to: 1320 },
    },
    plan: {
      device,
      size,
      short: false,
      pointer: "fine",
      pose: null,
      rail: "words",
      columns: 1,
      handles: false,
    },
    panel: false,
    onOpen: () => undefined,
    onDay: () => undefined,
  };
}
function show(device: LayoutPlan["device"], size: LayoutPlan["size"], later: string) {
  const edge: HeldEdge = { earlier: null, later, load: async () => true };
  const props = {
    where,
    monthRun: null,
    route,
    keysHere: true,
    timeProps: timeProps(device, size),
    edge,
  } as unknown as ComponentProps<typeof CurrentView>;
  render(
    <FrameContext.Provider value={frame}>
      <Words lang="en">
        <CurrentView {...props} />
      </Words>
    </FrameContext.Provider>,
  );
}
describe("the week notice asks for only the days the week shows", () => {
  it("says nothing when a hidden-weekend week ends on the last held day", () => {
    show("desktop", "expanded", "2026-11-20");
    expect(screen.queryByRole("button", { name: "Load later" })).toBeNull();
  });

  it("says nothing on a compact phone showing one day already held", () => {
    show("phone", "compact", "2026-11-18");
    expect(screen.queryByRole("button", { name: "Load later" })).toBeNull();
  });

  it("keeps the offer when a held later day falls inside the shown week", () => {
    show("desktop", "expanded", "2026-11-19");
    expect(screen.getByRole("button", { name: "Load later" })).toBeTruthy();
  });
});
