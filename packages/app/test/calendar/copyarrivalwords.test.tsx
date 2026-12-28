/** WHAT THE TEST ASKS: a calendar copy is reported in the language on screen when it lands. */
/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { TextProvider, type Locale } from "../../src/text/index.js";
import { useCopyEvent } from "../../src/calendar/use-copy-event.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import calendarDe from "../../messages/calendar.de.json" with { type: "json" };
import eventEn from "../../messages/event.en.json" with { type: "json" };
import eventDe from "../../messages/event.de.json" with { type: "json" };

const host = vi.hoisted(() => ({ engine: {} }));
const report = vi.hoisted(() => vi.fn());
const reportCopy = vi.hoisted(() => vi.fn());
const target = vi.hoisted(() => ({ id: "c", access: "owner" as const, name: "Work" }));
type Heard = { verdict?: { kind: string }; say?: string };
const press = vi.hoisted(() => {
  const settles: ((heard: { verdict?: { kind: string }; say?: string }) => void)[] = [];
  return { settles, pressAndHear: () => new Promise<Heard>((resolve) => settles.push(resolve)) };
});

vi.mock("../../src/frame/commands.js", () => ({ useReport: () => report, useFrame: () => ({ host }) }));
vi.mock("@ohmail/app-logic/calendar", () => ({ pressAndHear: press.pressAndHear }));
vi.mock("../../src/calendar/copy-report.js", () => ({ reportCopy }));
vi.mock("../../src/calendar/draft-undo.js", () => ({ useOpenNewDraft: () => () => undefined }));
vi.mock("../../src/calendar/event-draft.js", () => ({ draftCalendars: () => [target] }));
vi.mock("../../src/calendar/repeat.js", () => ({ repeatRefusal: () => null }));
vi.mock("../../src/calendar/event-copy.js", () => ({
  canCopyEvent: () => true,
  copyCalendar: () => target,
  copyFields: () => ({ alarms: [] }),
}));
vi.mock("../../src/calendar/edit-draft.js", () => ({ draftForDuplicate: vi.fn() }));
vi.mock("../../src/calendar/editable-event.js", () => ({ sharedCalDav: vi.fn() }));

let locale: Locale = "en";
function wrapper({ children }: { children: ReactNode }) {
  const catalogue = locale === "de" ? { ...calendarDe, ...eventDe } : { ...calendarEn, ...eventEn };
  return (
    <TextProvider locale={locale} messages={catalogue} timeZone="UTC">
      {children}
    </TextProvider>
  );
}

function mount() {
  const input = {
    port: { newId: () => "b" },
    settings: {},
    sources: {
      events: [{ record: { id: "a", calendarId: "c", invitees: [] } }],
      calendars: [target],
      connections: new Map(),
    },
  } as unknown as Parameters<typeof useCopyEvent>[0];
  return renderHook(() => useCopyEvent(input), { wrapper });
}

async function pressUnder(switchTo: Locale | null, heard: { verdict?: { kind: string }; say?: string }) {
  const view = mount();
  act(() => view.result.current.copy({ recordId: "a" } as CalendarEventFace, { days: 1, minutes: 0 }));
  if (switchTo) {
    locale = switchTo;
    view.rerender();
  }
  await act(async () => {
    press.settles.pop()?.(heard);
    await Promise.resolve();
  });
}

afterEach(() => {
  cleanup();
  locale = "en";
  press.settles.length = 0;
  report.mockClear();
  reportCopy.mockClear();
});

it("reports a saved copy in the language now on screen", async () => {
  await pressUnder("de", {});
  await vi.waitFor(() => expect(reportCopy).toHaveBeenCalledTimes(1));
  expect(reportCopy.mock.calls[0][2]).toBe("Die Kopie wurde gespeichert");
});

it("says a refusal in the language now on screen", async () => {
  await pressUnder("de", { verdict: { kind: "refused" }, say: "refusal.unknown" });
  await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(1));
  expect(report).toHaveBeenCalledWith("Die Änderung wurde nicht gespeichert. Versuch es noch einmal.");
});

it("keeps the language of the press when nothing switches", async () => {
  await pressUnder(null, {});
  await vi.waitFor(() => expect(reportCopy).toHaveBeenCalledTimes(1));
  expect(reportCopy.mock.calls[0][2]).toBe("The copy was saved");
});
