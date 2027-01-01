/** @vitest-environment jsdom */
/**
 * THE OVERDUE WORD WAITS FOR A HEARD ANSWER: a missed check is said only once this device got a complete answer from
 * after the check fell due; before that the stored rows are old, not the account.
 */
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import settingsEn from "../../messages/settings.en.json" with { type: "json" };
import { calendarRecord, connectionRecord, mirror, mountFrame, setupPort } from "../calsetup/world.js";

const NOW = Date.parse("2026-11-24T12:00:00Z");
const MINUTE = 60_000;
const stamp = (offset: number) => new Date(NOW + offset * MINUTE).toISOString();

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
  vi.spyOn(Date, "now").mockReturnValue(NOW);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** One account whose check fell due half an hour ago, its last check a day ago; the last heard answer as told. */
function openCalendar(heardAt: string | null, at = "#/cal/week") {
  const w = mirror();
  w.put("calendar_connection", "other", connectionRecord({ id: "other", label: "Other account" }));
  w.put(
    "calendar_connection",
    "conn-1",
    connectionRecord({ lastSyncedAt: stamp(-23 * 60), nextPollAt: stamp(-31) }),
  );
  w.put("calendar", "cal-1", calendarRecord());
  w.heard(heardAt);
  return {
    w,
    ...mountFrame(
      at,
      w,
      setupPort(async () => []),
      {
        words: { ...settingsEn, viewError: frameEn.viewError },
      },
    ),
  };
}

const notice = () =>
  screen.queryByRole("button", { name: "Open Calendars" })?.closest('[role="status"]') ?? null;

describe("the overdue notice waits for an answer from after the check", () => {
  it("says nothing while the last complete answer is older than the missed check", async () => {
    openCalendar(stamp(-3 * 60));
    await act(async () => undefined);
    expect(notice()).toBeNull();
  });

  it("says it once a complete answer arrives from after the check fell due", async () => {
    const { w } = openCalendar(stamp(-3 * 60));
    await act(async () => undefined);
    expect(notice()).toBeNull();
    act(() => w.heard(stamp(0)));
    expect(notice()?.textContent).toContain("Studio account: Calendar check overdue");
  });

  it("says nothing when this device never heard an answer", async () => {
    openCalendar(null);
    await act(async () => undefined);
    expect(notice()).toBeNull();
  });

  it("stays quiet when a newer row arrives before the answer does", async () => {
    const { w } = openCalendar(stamp(-3 * 60));
    await act(async () => undefined);
    expect(notice()).toBeNull();
    act(() => {
      w.put(
        "calendar_connection",
        "conn-1",
        connectionRecord({ lastSyncedAt: stamp(-1), nextPollAt: stamp(5) }),
      );
    });
    act(() => w.heard(stamp(0)));
    expect(notice()).toBeNull();
  });
});
