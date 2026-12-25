/** @vitest-environment jsdom */
/**
 * TOGGLING THE DAY AGENDA KEEPS AN UNANSWERED INVITATION: with the invitation selected and its day agenda open or
 * shut, the toggle carries the invitation word along, so the reader can still resolve the pending face afterwards.
 * A stale word — naming another letter than the open one — is dropped, not spread along.
 */
import type { ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openFace } from "../../src/calendar/canvas-gestures.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import { useAgendaPanel } from "../../src/calendar/use-agenda-panel.js";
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

const pending = { id: "i", waits: true } as unknown as CalendarEventFace;

function route(open: string, words: Record<string, string>): Route {
  return { place: "day", sub: "2026-12-25", open, stage: null, words };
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

describe("the day agenda toggle keeps the pending invitation", () => {
  it("both destinations carry the invitation word and still resolve the pending face", () => {
    const go = vi.fn<(target: Route) => void>();
    const { result, rerender } = mount(route("i", { invitation: "i" }), go);
    result.current.toggle();
    const opened = go.mock.calls[0][0];
    expect(opened.words).toEqual({ panel: "agenda", invitation: "i" });
    expect(opened).toMatchObject({ place: "day", sub: "2026-12-25", open: "i" });
    expect(openFace(opened, [], [], pending)).toBe(pending);
    rerender({ route: opened });
    result.current.toggle();
    const shut = go.mock.calls[1][0];
    expect(shut.words).toEqual({ invitation: "i" });
    expect(shut).toMatchObject({ place: "day", sub: "2026-12-25", open: "i" });
    expect(openFace(shut, [], [], pending)).toBe(pending);
  });

  it("a word naming another letter than the open one is dropped", () => {
    const go = vi.fn<(target: Route) => void>();
    const { result } = mount(route("e", { invitation: "i" }), go);
    result.current.toggle();
    expect(go.mock.calls[0][0].words).toEqual({ panel: "agenda" });
    expect(go.mock.calls[0][0]).toMatchObject({ place: "day", sub: "2026-12-25", open: "e" });
  });
});
