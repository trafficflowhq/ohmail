/**
 * WHAT THE TEST ASKS: a hide that could not be saved is said in the language on screen when the refusal lands.
 */
/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TextProvider, type Locale } from "../../src/text/index.js";
import { useReadCardActions } from "../../src/calendar/read-card-actions.js";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import calendarDe from "../../messages/calendar.de.json" with { type: "json" };
import calsettingsEn from "../../messages/calsettings.en.json" with { type: "json" };
import calsettingsDe from "../../messages/calsettings.de.json" with { type: "json" };

const report = vi.hoisted(() => vi.fn());
const deferred = vi.hoisted(() => {
  const rejects: ((reason: unknown) => void)[] = [];
  const setCalendar = vi.fn(() => new Promise<void>((_resolve, reject) => void rejects.push(reject)));
  return { rejects, setCalendar };
});

vi.mock("../../src/frame/commands.js", async () => {
  const { NONE } = await import("../../src/host/index.js");
  return {
    useReport: () => report,
    useFrame: () => ({
      plan: { device: "desktop" },
      host: { features: { calendar: NONE }, capabilities: { products: "calendar" } },
    }),
  };
});
vi.mock("../../src/calsetup/index.js", () => ({
  useSetupPort: () => ({ setCalendar: deferred.setCalendar }),
  useCalendarMirror: () => ({ calendars: [{ id: "c", shown: true, access: "reader" }] }),
}));
vi.mock("../../src/calendar/own-addresses.js", () => ({ useCalendarOwnAddresses: () => null }));
vi.mock("../../src/calsettings/settings-read.js", () => ({ useSharedCalendarSettings: () => null }));
vi.mock("../../src/calendar/draft-undo.js", () => ({ useOpenNewDraft: () => () => {} }));
vi.mock("../../src/calendar/event-copy.js", () => ({
  canCopyEvent: () => false,
  copyCalendar: () => null,
}));
vi.mock("../../src/calendar/use-event-removal.js", () => ({ useEventRemoval: () => ({}) }));
vi.mock("../../src/calendar/write-recovery.js", () => ({ useWriteRecovery: () => ({}) }));

type Hook = typeof useReadCardActions;
const port = { events: () => [{ record: { id: "r", calendarId: "c" } }] } as unknown as Parameters<Hook>[0];
const event = { recordId: "r", viewOnly: true } as unknown as Parameters<Hook>[1];

function Press() {
  const { hide } = useReadCardActions(port, event, null, true);
  return (
    <button type="button" onClick={(e) => hide?.onPress?.(e.currentTarget)}>
      hide
    </button>
  );
}

function tree(locale: Locale, withCard: boolean) {
  const messages =
    locale === "de" ? { ...calendarDe, ...calsettingsDe } : { ...calendarEn, ...calsettingsEn };
  return (
    <TextProvider locale={locale} messages={messages} timeZone="UTC">
      {withCard ? <Press /> : null}
    </TextProvider>
  );
}

afterEach(() => {
  cleanup();
  report.mockClear();
  deferred.setCalendar.mockClear();
  deferred.rejects.length = 0;
});

it("says the refused hide in the language on screen when the refusal lands", async () => {
  const view = render(tree("en", true));
  fireEvent.click(view.getByRole("button"));
  expect(deferred.setCalendar).toHaveBeenCalledTimes(1);
  expect(deferred.setCalendar).toHaveBeenCalledWith("c", { shown: false });
  view.rerender(tree("de", false));
  await act(async () => {
    deferred.rejects.pop()?.(new Error("no"));
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith("Nicht gespeichert."));
  expect(report).toHaveBeenCalledTimes(1);
});

it("keeps the press language for a refusal with no rerender", async () => {
  const view = render(tree("en", true));
  fireEvent.click(view.getByRole("button"));
  await act(async () => {
    deferred.rejects.pop()?.(new Error("no"));
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith("Not saved."));
  expect(report).toHaveBeenCalledTimes(1);
});
