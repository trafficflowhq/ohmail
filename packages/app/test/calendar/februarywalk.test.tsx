/**
 * WHAT THE TEST ASKS: with another month scrolled into view, walking the month grid follows the
 * weeks on screen: Enter opens the day the view stands on, ArrowDown steps a week from it, and a
 * route day inside the visible weeks still opens.
 */
/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { KeyBinding } from "@ohmail/app-logic/keys";
import { dayOfIso } from "@ohmail/app-logic/calendar";
import { CalendarFrameHead } from "../../src/calendar/CalendarFrameHead.js";

const captured = vi.hoisted((): { bindings: KeyBinding[] } => ({ bindings: [] }));
vi.mock("@ohmail/app-logic/keys", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ohmail/app-logic/keys")>();
  return {
    ...real,
    useKeyBindings: (bindings: KeyBinding[]) => {
      captured.bindings.push(...bindings);
    },
  };
});
vi.mock("@ohmail/ui/calendar", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/ui/calendar")>()),
  CalendarHead: () => null,
}));
vi.mock("../../src/calendar/CalendarHeadMenu.js", () => ({ CalendarHeadMenu: () => null }));
vi.mock("../../src/invitations/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/invitations/index.js")>()),
  useInvitations: () => null,
}));
vi.mock("../../src/text/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/text/index.js")>()),
  useLocale: () => "en",
  useText: () => (key: string) => key,
}));

function walk(month: string, visibleFirst: string, visibleLast: string) {
  const go = vi.fn();
  const props = {
    where: {
      place: "month",
      anchor: "2026-10-08",
      anchorDay: dayOfIso("2026-10-08"),
      today: "2026-12-27",
    },
    route: { place: "month", sub: "2026-10-08", words: {}, open: null },
    plan: {
      size: "medium",
      short: false,
      pointer: "fine",
      device: "desktop",
      pose: null,
      rail: "icons",
      columns: 1,
      handles: false,
    },
    agendaPanel: { visible: false, toggle: () => {} },
    go,
    commands: { go: () => {} },
    keysHere: true,
    settings: { weekStart: 6, weekends: true, weekNumbers: false },
    port: {},
    monthRun: { month, visibleFirst, visibleLast },
    onToday: () => {},
  } as unknown as ComponentProps<typeof CalendarFrameHead>;
  render(<CalendarFrameHead {...props} />);
  const press = (chord: string): void => {
    const binding = captured.bindings.find((b) => b.chord === chord);
    expect(binding).toBeDefined();
    act(() => binding?.run());
  };
  return { go, press };
}

beforeEach(() => {
  captured.bindings = [];
});
afterEach(cleanup);

it("walking the month grid follows the month scrolled into view", () => {
  const { go, press } = walk("2027-02", "2027-02-01", "2027-03-14");
  press("Enter");
  press("ArrowDown");
  expect(go.mock.calls).toEqual([
    [{ place: "day", sub: "2027-02-01" }],
    [{ place: "month", sub: "2027-02-08" }],
  ]);
});

it("a route day inside the visible weeks still opens", () => {
  const { go, press } = walk("2026-10", "2026-09-28", "2026-11-08");
  press("Enter");
  expect(go.mock.calls).toEqual([[{ place: "day", sub: "2026-10-08" }]]);
});
