/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarNoticeBody } from "../../src/calendar/CalendarNoticeBody.js";
import type { PaneProps } from "../../src/frame/contract.js";
import { TextProvider } from "../../src/text/index.js";
import en from "../../messages/calendar.en.json";
import de from "../../messages/calendar.de.json";

/* The calendar reads but the asked meeting is gone from its days: the notice must name the meeting. */
const mocks = vi.hoisted(() => ({
  event: vi.fn(),
  where: { span: {}, today: "2026-12-28" } as { span: Record<string, never>; today: string } | null,
}));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { wires: { calendar: {} } }, commands: { event: mocks.event } }),
}));

vi.mock("../../src/calendar/where.js", () => ({
  useSettings: () => ({}),
  useSources: () => ({}),
  useWhere: () => mocks.where,
  useFaces: () => ({ events: [{ id: "other" }] }),
}));

vi.mock("../../src/calendar/use-event-actions.js", () => ({ useEventActions: () => ({}) }));
vi.mock("../../src/calendar/OpenEvent.js", () => ({ OpenEvent: () => null }));

afterEach(cleanup);

beforeEach(() => {
  mocks.event.mockClear();
  mocks.where = { span: {}, today: "2026-12-28" };
});

const pane = { route: { open: "match" } } as unknown as PaneProps;

function notice(locale: "en" | "de") {
  render(
    <TextProvider locale={locale} messages={locale === "en" ? en : de} timeZone="UTC">
      <CalendarNoticeBody route={pane.route} />
    </TextProvider>,
  );
}

async function press(label: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: label }));
  });
}

describe("the reminder notice when its meeting is gone", () => {
  it("names the event and closes on command, in English", async () => {
    notice("en");
    expect(screen.getByText("This event cannot be opened.")).toBeTruthy();
    await press("Close");
    expect(mocks.event).toHaveBeenCalledWith(null);
  });

  it("names the event and closes on command, in German", async () => {
    notice("de");
    expect(screen.getByText("Dieser Termin kann nicht geöffnet werden.")).toBeTruthy();
    await press("Schließen");
    expect(mocks.event).toHaveBeenCalledWith(null);
  });

  it("keeps the whole-calendar words when the week itself cannot be read", () => {
    mocks.where = null;
    notice("en");
    expect(screen.getByText("The calendar cannot be read on this device.")).toBeTruthy();
  });
});
