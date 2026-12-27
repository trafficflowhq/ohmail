/** @vitest-environment jsdom */
/**
 * THE DAY AGENDA FLAG BELONGS TO WIDE DAY ALONE: toggling the agenda from calendar search never writes the stored
 * flag, while a toggle on a wide day records the value it is about to show.
 */
import type { ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAgendaPanel } from "../../src/calendar/use-agenda-panel.js";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import type { LayoutPlan, Route } from "../../src/frame/contract.js";

const store = vi.hoisted(() => vi.fn());

vi.mock("@ohmail/app-logic/storage/persisted-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/storage/persisted-ui")>();
  return { ...actual, usePersistedFlag: () => [true, store] };
});

const FACTS = { width: 1000, posture: "flat" as const };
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

beforeEach(() => store.mockClear());
afterEach(cleanup);

describe("the day agenda flag writes only from a wide day", () => {
  it("toggling beside a search query never writes the flag", () => {
    FACTS.width = 1000;
    const go = vi.fn<(target: Route) => void>();
    const start: Route = {
      place: "calsearch",
      sub: "2026-12-25",
      open: null,
      stage: null,
      words: { q: "Lunch" },
    };
    const { result, rerender } = mount(start, go);
    result.current.toggle();
    const opened = go.mock.calls[0][0];
    expect(opened.words).toEqual({ q: "Lunch", panel: "agenda" });
    rerender({ route: opened });
    result.current.toggle();
    expect(go.mock.calls[1][0].words).toEqual({ q: "Lunch" });
    expect(store).not.toHaveBeenCalled();
  });

  it("toggling on a wide day records the value the toggle leaves behind", () => {
    FACTS.width = 1300;
    const go = vi.fn<(target: Route) => void>();
    const start: Route = { place: "day", sub: "2026-12-25", open: null, stage: null, words: {} };
    const { result } = mount(start, go);
    expect(result.current.visible).toBe(false);
    result.current.toggle();
    expect(store.mock.calls).toEqual([[false]]);
    expect(go.mock.calls[0][0].words).toEqual({ panel: "agenda" });
  });
});
