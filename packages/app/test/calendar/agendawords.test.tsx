/** @vitest-environment jsdom */
/**
 * TOGGLING THE AGENDA FROM CALENDAR SEARCH KEEPS THE QUERY: the toggle stays on the search place and the query word
 * rides along, so a reader who opens the agenda beside a search can close it again and still sees what they typed.
 */
import type { ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { calendarSearchWords, useAgendaPanel } from "../../src/calendar/use-agenda-panel.js";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import type { LayoutPlan, Route } from "../../src/frame/contract.js";

const FACTS = { width: 1000, posture: "flat" };
const windowSignal = { read: () => FACTS, subscribe: () => () => undefined };

const plan: LayoutPlan = {
  size: "expanded",
  short: false,
  pointer: "fine",
  device: "desktop",
  pose: null,
  rail: "words",
  columns: 2,
  handles: true,
};

function search(words: Record<string, string>): Route {
  return { place: "calsearch", sub: "2026-12-25", open: null, stage: null, words };
}

function mount(start: Route, go: (target: Route) => void) {
  return renderHook((props: { route: Route }) => useAgendaPanel(props.route, plan), {
    initialProps: { route: start },
    wrapper: ({ children }: { children: ReactNode }) => (
      <FrameContext.Provider
        value={
          { api: { host: { device: { window: windowSignal } }, commands: { go } } } as unknown as FrameInner
        }
      >
        {children}
      </FrameContext.Provider>
    ),
  });
}

afterEach(cleanup);

describe("the agenda toggle from calendar search keeps the query", () => {
  it("stays on search and keeps the query word across both toggles", () => {
    const go = vi.fn<(target: Route) => void>();
    const { result, rerender } = mount(search({ q: "Lunch" }), go);
    result.current.toggle();
    const opened = go.mock.calls[0][0];
    expect(opened).toMatchObject({ place: "calsearch", sub: "2026-12-25", open: null });
    expect(opened.words).toEqual({ q: "Lunch", panel: "agenda" });
    rerender({ route: opened });
    result.current.toggle();
    const shut = go.mock.calls[1][0];
    expect(shut).toMatchObject({ place: "calsearch", sub: "2026-12-25", open: null });
    expect(shut.words).toEqual({ q: "Lunch" });
  });

  it("an empty query keeps only the agenda panel, and a day toggle without words opens the agenda", () => {
    expect(calendarSearchWords("", true)).toEqual({ panel: "agenda" });
    const go = vi.fn<(target: Route) => void>();
    const { result } = mount({ place: "day", sub: "2026-12-25", open: null, stage: null, words: {} }, go);
    result.current.toggle();
    expect(go.mock.calls[0][0]).toMatchObject({ place: "day", sub: "2026-12-25", open: null });
    expect(go.mock.calls[0][0].words).toEqual({ panel: "agenda" });
  });
});
