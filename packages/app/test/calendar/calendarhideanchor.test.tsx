/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Notice } from "@ohmail/ui/base";
import type { CalendarConnectionRecord } from "@ohmail/wire";
import type { FrameNotice } from "../../src/frame/notice-contract.js";

const captured = vi.hoisted(() => ({ notices: [] as FrameNotice[], lang: "en" }));

vi.mock("../../src/frame/commands.js", async () => {
  const { heardNow } = await import("../support/heard-now.js");
  return {
    useFrame: () => ({ host: { ...heardNow(), session: { scope: null } }, commands: {} }),
    useNotice: (notices: FrameNotice[]) => {
      captured.notices = notices;
    },
  };
});
vi.mock("../../src/calendar/patterns.js", () => ({ useMailPatterns: () => false }));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => captured.lang + key }));
vi.mock("@ohmail/app-logic/storage/persisted-ui", () => ({
  calendarNoticesKey: (scope: unknown) => `calendar:${String(scope)}`,
  usePersistedIdSet: () => new Set(),
}));

import { useCalendarConnectionNotice } from "../../src/calendar/connection-notice.js";

const connection: CalendarConnectionRecord = {
  id: "cal-one",
  provider: "google",
  label: "Cal one",
  status: "active",
  errorCode: null,
  grantMailboxId: null,
  serverHost: null,
  consentedAt: null,
  lastSyncedAt: null,
  nextPollAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 0)).toISOString(),
  createdAt: new Date(Date.UTC(2025, 11, 24)).toISOString(),
  updatedAt: new Date(Date.UTC(2025, 11, 24)).toISOString(),
};

function Shell() {
  useCalendarConnectionNotice({ connections: new Map([[connection.id, connection]]) }, true);
  const first: FrameNotice | undefined = captured.notices[0];
  if (!first) return null;
  return <Notice place="rail" hot={first.hot} title={first.title} acts={first.acts} />;
}

describe("the calendar warning keeps the focused answer when its words change language", () => {
  beforeEach(() => {
    captured.lang = "en";
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 25));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("keeps focus on the hide answer of a warning that changes language", () => {
    const view = render(<Shell />);
    const hide = screen.getByRole("button", { name: "ennotice.hide" });
    hide.focus();
    expect(document.activeElement).toBe(hide);
    captured.lang = "de";
    view.rerender(<Shell />);
    const denHide = screen.getByRole("button", { name: "denotice.hide" });
    expect(document.activeElement).toBe(denHide);
    fireEvent.click(denHide);
    expect(document.querySelector(".oh-notice")).toBeNull();
  });

  it("keeps focus on the open answer of a warning that changes language", () => {
    const view = render(<Shell />);
    const open = screen.getByRole("button", { name: "enaccounts.openCalendars" });
    open.focus();
    expect(document.activeElement).toBe(open);
    captured.lang = "de";
    view.rerender(<Shell />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "deaccounts.openCalendars" }));
  });
});
