/** @vitest-environment jsdom */
/**
 * The day turns while the shell stays open: the invitation list's today and the check line's choice between clock
 * and day must follow the day watch, not keep showing the day they first rendered on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { dayShort, type CalendarPort } from "@ohmail/app-logic/calendar";
import { useWhen } from "../../src/calsettings/when.js";
import { useInvitations } from "../../src/invitations/use-invitations.js";

const { sources, port, groups } = vi.hoisted(() => ({
  sources: { events: [], calendars: [], connections: new Map(), tones: [] },
  port: { held: () => ({ window: { daysAhead: 30 } }) },
  groups: { toAnswer: [], changed: [], unsupported: [], answered: [], waiting: 0 },
}));

vi.mock("../../src/frame/commands.js", async () => {
  const { NONE } = await import("../../src/host/contract.js");
  return {
    useFrame: () => ({
      host: { reads: { mailboxes: NONE }, capabilities: { products: "calendar" } },
    }),
  };
});
vi.mock("@ohmail/app-logic/reading", () => ({ usePresentedMirror: () => null }));
vi.mock("../../src/calendar/where.js", () => ({ useSources: () => sources }));
vi.mock("@ohmail/app-logic/calendar/invitations", () => ({
  invitationsInWindow: () => groups,
  letterInvitations: () => [],
}));
vi.mock("../../src/text/index.js", () => ({ useLocale: () => "en", useTimeZone: () => "Europe/Zurich" }));

const CHECK = "2026-12-31T22:00:00Z";
/** One renderHook each, so a wake missing in one cannot hide the fault in the other. */
const invitations = () => renderHook(() => useInvitations(port as unknown as CalendarPort)).result;
const check = () => renderHook(() => useWhen()(CHECK)).result;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("the day changes while the window stays open", () => {
  it("keeps the same-day reading while the minutes move on", () => {
    vi.setSystemTime(new Date("2026-12-31T22:59:30Z"));
    const inv = invitations();
    const when = check();
    expect(inv.current?.today).toBe("2026-12-31");
    expect(when.current).toBe("23:00");
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(inv.current?.today).toBe("2026-12-31");
    expect(when.current).toBe("23:00");
  });

  it("follows the new day on the focus wake", () => {
    vi.setSystemTime(new Date("2026-12-31T22:59:30Z"));
    const inv = invitations();
    const when = check();
    expect(inv.current?.today).toBe("2026-12-31");
    expect(when.current).toBe("23:00");
    vi.setSystemTime(new Date("2026-12-31T23:00:30Z"));
    act(() => {
      fireEvent.focus(window);
    });
    expect(inv.current?.today).toBe("2027-01-01");
    expect(when.current).toBe(dayShort("2026-12-31", "en", "2027"));
  });
});
