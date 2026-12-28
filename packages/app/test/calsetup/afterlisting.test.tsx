/** @vitest-environment jsdom */
import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CalendarConnectionRecord, CalendarPort } from "@ohmail/app-logic/calendar";
import { useKeepGoing } from "../../src/calsetup/AfterSteps.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import en from "../../messages/calsetup.en.json" with { type: "json" };
import de from "../../messages/calsetup.de.json" with { type: "json" };
const h = vi.hoisted(() => ({
  report: vi.fn(),
  go: vi.fn(),
  off: vi.fn(),
  out: vi.fn(),
  look: null as null | (() => void),
  record: null as null | CalendarConnectionRecord,
  rows: false,
  // The listing row, with only what the report path reads: the connection it belongs to.
  row: { id: "k", connectionId: "a", color: null },
}));
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: {
      engine: {
        store: {
          entries: (kind: string) => {
            if (kind === "calendar" && h.rows) return [{ entity: h.row }];
            if (kind === "calendar_connection" && h.record !== null) return [{ entity: h.record }];
            return [];
          },
        },
      },
    },
    commands: { go: h.go },
  }),
  useReport: () => h.report,
}));
const port = {
  events: (): ReturnType<CalendarPort["events"]> => [],
  subscribe: (changed: () => void) => {
    h.look = changed;
    return h.off;
  },
} as CalendarPort;
const connection = (): CalendarConnectionRecord => ({
  id: "a",
  provider: "google",
  label: null,
  status: "active",
  errorCode: null,
  grantMailboxId: null,
  serverHost: null,
  consentedAt: "2026-11-01T08:00:00.000Z",
  lastSyncedAt: null,
  createdAt: "2026-11-01T08:00:00.000Z",
  updatedAt: "2026-11-01T08:00:00.000Z",
});
function Press() {
  const keep = useKeepGoing(port, "a", h.out);
  return createElement("button", { onClick: keep }, "Keep");
}
/** Starts each case clean, presses in English, then lands the listing in the language on screen after the switch. */
function pressThenLand(locale: "en" | "de", messages: Messages) {
  vi.clearAllMocks();
  h.look = null;
  h.rows = false;
  h.record = connection();
  const view = render(
    createElement(TextProvider, { locale: "en", messages: en, timeZone: "UTC" }, createElement(Press)),
  );
  fireEvent.click(screen.getByRole("button"));
  view.rerender(createElement(TextProvider, { locale, messages, timeZone: "UTC" }, null));
  h.rows = true;
  act(() => h.look?.());
}
describe("After Keep going, the report once a listing lands", () => {
  it("speaks the language on screen when the listing lands", () => {
    pressThenLand("de", de);
    expect(h.report).toHaveBeenCalledTimes(1);
    expect(h.report).toHaveBeenCalledWith(
      "Google Kalender: 1 Kalender bereit",
      expect.objectContaining({ action: "Zeigen" }),
    );
    expect(h.off).toHaveBeenCalledTimes(1);
  });
  it("keeps the language kept through the unmount", () => {
    pressThenLand("en", en);
    expect(h.report).toHaveBeenCalledTimes(1);
    expect(h.report).toHaveBeenCalledWith(
      "Google Calendar: 1 calendar ready",
      expect.objectContaining({ action: "Show" }),
    );
    expect(h.off).toHaveBeenCalledTimes(1);
  });
});
