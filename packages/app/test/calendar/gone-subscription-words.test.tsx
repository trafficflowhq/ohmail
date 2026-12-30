/** @vitest-environment jsdom */
/**
 * A SUBSCRIBED CALENDAR THAT IS GONE ASKS FOR NO SIGN-IN: its "ics" connection standing at reconnect
 * is spoken of as unreachable in the notice, in the side bar's warning and in the list of what is
 * being checked, in both languages; a service that is signed in still asks for a sign-in.
 */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import settingsDe from "../../messages/settings.de.json" with { type: "json" };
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

/** A subscribed calendar whose address is gone: an "ics" connection standing at reconnect. */
function gone() {
  const w = mirror();
  w.put(
    "calendar_connection",
    "conn-1",
    connectionRecord({
      provider: "ics",
      label: "Team feed",
      serverHost: "feeds.example.org",
      status: "reconnect",
      errorCode: "ended",
      updatedAt: stamp(-1),
    }),
  );
  w.put("calendar", "cal-1", calendarRecord());
  return w;
}

const noticeText = () =>
  screen.getByRole("button", { name: /Open Calendars|Kalender öffnen/ }).closest('[role="status"]')
    ?.textContent;

describe("a gone subscription asks for no sign-in", () => {
  it("says the calendars cannot be reached in the notice, and nowhere a sign-in", async () => {
    mountFrame(
      "#/cal/week",
      gone(),
      setupPort(async () => []),
      { words: settingsEn },
    );
    await act(async () => undefined);
    expect(noticeText()).toContain("Team feed: Calendars can’t connect");
    expect(screen.queryByText(/Sign in again/)).toBeNull();
  });

  it("warns the same in the side bar", async () => {
    mountFrame(
      "#/cal/week",
      gone(),
      setupPort(async () => []),
      {
        words: { ...settingsEn, ...frameEn },
        entry: { views: "mail-patterns" },
      },
    );
    await act(async () => undefined);
    fireEvent.click(screen.getByRole("button", { name: "Calendars", exact: true }));
    await act(async () => undefined);
    expect(screen.queryByRole("img", { name: /Sign in again/ })).toBeNull();
    expect(screen.getByRole("img", { name: "Team feed: Calendars can’t connect" })).toBeTruthy();
  });

  it("keeps the list of what is being checked away from a sign-in", async () => {
    mountFrame(
      "#/cal/week",
      gone(),
      setupPort(async () => []),
      {
        words: { ...settingsEn, ...frameEn },
        entry: { views: "mail-patterns" },
      },
    );
    await act(async () => undefined);
    fireEvent.click(screen.getByRole("button", { name: "Sync activity" }));
    await act(async () => undefined);
    const card = screen.getByRole("dialog", { name: "Sync activity" });
    expect(within(card).queryByText("Waiting for sign-in")).toBeNull();
    expect(within(card).getByText("Can’t reach the server")).toBeTruthy();
  });

  it("still asks a signed-in service to sign in again", async () => {
    const w = mirror();
    w.put(
      "calendar_connection",
      "conn-1",
      connectionRecord({
        serverHost: "caldav.icloud.com",
        label: "",
        status: "reconnect",
        errorCode: "sign_in_refused",
        lastSyncedAt: null,
        updatedAt: stamp(-1),
      }),
    );
    mountFrame(
      "#/cal/week",
      w,
      setupPort(async () => []),
      { words: settingsEn },
    );
    await act(async () => undefined);
    expect(noticeText()).toContain("iCloud: Sign in again");
  });

  it("speaks the German unreachable word for a gone subscription", async () => {
    mountFrame(
      "#/cal/week",
      gone(),
      setupPort(async () => []),
      {
        locale: "de",
        words: settingsDe,
      },
    );
    await act(async () => undefined);
    expect(noticeText()).toContain("Team feed: Kalender nicht erreichbar");
    expect(screen.queryByText(/Erneut anmelden/)).toBeNull();
  });
});
