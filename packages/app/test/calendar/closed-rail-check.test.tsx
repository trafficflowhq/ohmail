/** WHAT THE TEST ASKS: once the rail menu has closed, a refused check is still reported in the language
 * on screen when the refusal lands, not the language held when the press began. */
/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { CalendarRecord } from "@ohmail/app-logic/calendar";
import { TextProvider, type Locale } from "../../src/text/index.js";
import { RailCalendarMenu } from "../../src/calendar/RailCalendarMenu.js";
import calsettingsEn from "../../messages/calsettings.en.json" with { type: "json" };
import calsettingsDe from "../../messages/calsettings.de.json" with { type: "json" };

const report = vi.hoisted(() => vi.fn());
const deferred = vi.hoisted(() => {
  const rejects: ((reason: unknown) => void)[] = [];
  const calls: [unknown, unknown][] = [];
  return {
    rejects,
    calls,
    check: (connectionId: unknown, id: unknown) => {
      calls.push([connectionId, id]);
      return new Promise<void>((_resolve, reject) => {
        rejects.push(reject);
      });
    },
  };
});

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ commands: { go: vi.fn() } }),
  useReport: () => report,
}));
vi.mock("@ohmail/ui/base", () => ({
  MenuItem: ({ onPress, children }: { onPress: () => void; children: ReactNode }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
  MenuRule: () => null,
}));
vi.mock("../../src/calsettings/accounts/AccountLines.js", () => ({
  CalendarMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  RemoveCalendarAccountQuestion: () => null,
}));

function tree(locale: Locale, menu: boolean, close: () => void) {
  return (
    <TextProvider locale={locale} messages={locale === "de" ? calsettingsDe : calsettingsEn} timeZone="UTC">
      {menu ? (
        <RailCalendarMenu
          calendar={{ connectionId: "club", id: "one", name: "Club", shown: true } as CalendarRecord}
          anchor={{ current: null }}
          close={close}
          shownCalendars={[]}
          saveCalendar={() => {}}
          notSaved={() => {}}
          check={deferred.check}
          subscription={false}
          newEventsHere={null}
        />
      ) : null}
    </TextProvider>
  );
}

afterEach(() => {
  cleanup();
  report.mockClear();
  deferred.rejects.length = 0;
  deferred.calls.length = 0;
});

it("reports a refusal after the menu closed in the language now on screen", async () => {
  const close = vi.fn();
  const view = render(tree("en", true, close));
  fireEvent.click(view.getByText("Check now"));
  expect(close).toHaveBeenCalledTimes(1);
  expect(deferred.calls).toEqual([["club", "one"]]);
  view.rerender(tree("de", false, close));
  await act(async () => {
    deferred.rejects.pop()?.({ retryable: false });
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith("Nicht geprüft."));
  expect(report).toHaveBeenCalledTimes(1);
});

it("stays quiet when the refusal may be retried", async () => {
  const close = vi.fn();
  const view = render(tree("en", true, close));
  fireEvent.click(view.getByText("Check now"));
  expect(deferred.calls).toEqual([["club", "one"]]);
  await act(async () => {
    deferred.rejects.pop()?.({ retryable: true });
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(report).not.toHaveBeenCalled();
});
