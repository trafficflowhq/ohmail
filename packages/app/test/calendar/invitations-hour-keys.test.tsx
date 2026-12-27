/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dayOfIso, readerZones } from "@ohmail/app-logic/calendar";
import type { KeyBinding } from "@ohmail/app-logic/keys";
import { useGridKeys } from "../../src/calendar/use-grid-keys.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import type { Where } from "../../src/calendar/where.js";
import type { Route } from "../../src/frame/contract.js";

const keys = vi.hoisted((): { latest: readonly KeyBinding[] } => ({ latest: [] }));
vi.mock("@ohmail/app-logic/keys", () => ({
  useKeyBindings: (bindings: readonly KeyBinding[]) => (keys.latest = bindings),
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (word: string) => word }));

const ANCHOR = "2026-12-28";
const TODAY = "2026-12-27";

const where: Where = {
  place: "week",
  nowMs: 0,
  now: { day: dayOfIso(TODAY)!, minutes: 0 },
  today: TODAY,
  anchorDay: dayOfIso(ANCHOR)!,
  anchor: ANCHOR,
  span: { first: TODAY, last: ANCHOR },
  agenda: { first: TODAY, last: TODAY, days: 1, more: () => undefined, keepAt: () => undefined },
};

function mount(words: Route["words"]) {
  const open = vi.fn();
  const create = vi.fn();
  const view = renderHook(
    ({ shown }: { shown: Route["words"] }) =>
      useGridKeys({
        where,
        events: [] as readonly CalendarEventFace[],
        route: { place: "week", sub: null, open: null, stage: null, words: shown },
        keysHere: true,
        zone: "UTC",
        zones: readerZones(),
        open,
        create,
      }),
    { initialProps: { shown: words } },
  );
  return { view, open, create };
}

function press(chord: string) {
  const binding = keys.latest.find((b) => b.chord === chord);
  expect(binding).toBeDefined();
  act(() => binding?.run());
}

afterEach(cleanup);

describe("The Invitations panel holds the hour keys out of the week behind it", () => {
  it("registers nothing and holds no cursor while it is open", () => {
    const { view } = mount({ panel: "invitations" });
    expect(keys.latest).toHaveLength(0);
    expect(view.result.current).toBe(null);
  });

  it("takes them again once it closes and creates on the retained hour", () => {
    const { view, open, create } = mount({ panel: "invitations" });
    view.rerender({ shown: {} });
    press("ArrowDown");
    expect(view.result.current).toBe(540);
    view.rerender({ shown: { panel: "invitations" } });
    expect(keys.latest).toHaveLength(0);
    expect(view.result.current).toBe(null);
    view.rerender({ shown: {} });
    press("Enter");
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]).toEqual([ANCHOR, 540, 600]);
    expect(open).not.toHaveBeenCalled();
  });
});
