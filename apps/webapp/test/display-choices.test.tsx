/** @vitest-environment jsdom */
import { FACE_SCOPE_KEY, ThemeProvider, useTheme } from "@ohmail/ui/theme";
import { useSharedAppearance } from "../../../packages/app/src/mail/ground/ConsentMount.js";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { readUiPreferences, usePreferences, type PreferenceOperation } from "@ohmail/app-logic/consent";
import {
  adoptNoticeChoices,
  subscriptionWanted,
  readChannels,
  writeChannels,
  storedCalendarChoices,
  writeCalendarNotice,
} from "@ohmail/app-logic/notices/browser-channels";

it("adopts categories and the summary time without widening disclosure", () => {
  const scope = "calendar-device";
  writeChannels({ ...readChannels(scope), master: true, showMailDetails: false }, scope);
  writeCalendarNotice("widgetTitles", false, scope);
  writeCalendarNotice("showTitles", false, scope);
  adoptNoticeChoices(scope, { cal_alert: true, summaryMinute: 0, ohbox: false });
  expect(readChannels(scope)).toMatchObject({ master: true, ohbox: false });
  expect(readChannels(scope).showMailDetails).not.toBe(true);
  expect(storedCalendarChoices(scope)).toMatchObject({
    cal_alert: true,
    summaryAt: 0,
    showTitles: false,
    widgetTitles: false,
  });
});

it("keeps a calendar edit through an offline restart without sending mail choices", async () => {
  const scope = "projected-account";
  localStorage.setItem("ohmail.ui.reader.afterVerb:" + scope, "stay");
  localStorage.setItem(
    "ohmail.calendar.display." + scope,
    JSON.stringify({ opensIn: "month", zone: "Europe/Zurich" }),
  );
  const send = vi.fn(async (op: PreferenceOperation) => ({ value: op.value ?? null, stamp: 5 }));
  const legacy = (account: string) =>
    JSON.parse(localStorage.getItem("ohmail.calendar.display." + account) ?? "{}");
  const open = () => renderHook(() => usePreferences(scope, send, true, legacy));
  const read = { version: 1, entries: { opensIn: { value: "year", stamp: 2 } } };
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    const first = open();
    act(() => first.result.current.accept?.(read));
    act(() =>
      first.result.current.view?.change({ member: "weekends", mode: "edit", action: "set", value: false }),
    );
    expect(first.result.current.view?.values).toMatchObject({ opensIn: "year", weekends: false });
    first.unmount();
    const second = open();
    act(() => second.result.current.accept?.(read));
    expect(second.result.current.view?.values.weekends).toBe(false);
    expect(send).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => expect(send.mock.calls.map(([op]) => op.member)).toEqual(["zone", "weekends"]));
    second.unmount();
  } finally {
    online.mockRestore();
  }
});

it("bounds a legacy postponement without an import date by its account receipt", () => {
  const send = vi.fn(async () => ({ value: null, stamp: 1 }));
  const view = renderHook(() => usePreferences("seed-boundary", send));
  const stamp = Date.now();
  act(() => view.result.current.accept?.({ version: 1, entries: { seedReview: { value: "1", stamp } } }));
  expect(view.result.current.view?.values.seedReview).toBe(new Date(stamp).toISOString());
  view.unmount();
});

it("keeps a mute local through upgrade and ignores old account mutes on other devices", async () => {
  const muted = "quiet-browser";
  writeChannels({ ...readChannels(muted), master: false }, muted);
  for (const scope of [muted, "phone", "other-browser"]) {
    const incoming = { master: scope === muted, ohbox: true };
    adoptNoticeChoices(scope, incoming, scope === "phone");
    expect(subscriptionWanted(readChannels(scope), "granted"), scope).toBe(scope !== muted);
  }
  expect(readUiPreferences({ version: 1, entries: { master: { value: false, stamp: 1 } } }).entries).toEqual(
    {},
  );
});
it("imports only changed mail categories from a fully materialized record", async () => {
  for (const scope of ["details-only", "quiet-mail"]) {
    writeChannels({ ...readChannels(scope), showMailDetails: true, ohbox: scope === "details-only" }, scope);
    const send = vi.fn(async (op: PreferenceOperation) => ({ value: op.value ?? null, stamp: 2 }));
    const hook = renderHook(() => usePreferences(scope, send));
    await act(async () => hook.result.current.accept?.({ version: 1, entries: {} }));
    expect(send.mock.calls.map(([op]) => op.member)).toEqual(scope === "details-only" ? [] : ["ohbox"]);
    hook.unmount();
  }
});

it("discards mail data in a cached calendar-only projection and never imports display defaults", async () => {
  const send = vi.fn(async (op: PreferenceOperation) => ({ value: op.value ?? null, stamp: 3 }));
  const legacy = () => ({
    opensIn: "agenda",
    weekStart: 0,
    showDeclined: true,
    weekends: true,
    mailOffers: false,
    mailEvidenceOff: ["data"],
  });
  const hook = renderHook(() => usePreferences("calendar-projection", send, true, legacy));
  await act(async () =>
    hook.result.current.accept?.({
      version: 1,
      entries: { mailOffers: { value: true, stamp: 1 }, calendarMailboxesOff: { value: [], stamp: 2 } },
    }),
  );
  expect(send).not.toHaveBeenCalled();
  expect(hook.result.current.view?.values).toEqual({});
  hook.unmount();
});

it("reconciles closed-tab delivery only when an incoming Ohbox choice changes", () => {
  const wake = vi.fn();
  const scope = "remote-wake";
  writeChannels({ ...readChannels(scope), master: true, ohbox: true }, scope);
  for (const ohbox of [false, false, true]) adoptNoticeChoices(scope, { ohbox }, false, true, wake);
  expect(wake).toHaveBeenCalledTimes(2);
});

it("does not replace a stored device palette with the boot cache before hydration", () => {
  const storage = {
    get: (key: string) =>
      key === FACE_SCOPE_KEY ? "device" : key === "pin" ? "mono" : key === "palette" ? "nord" : null,
    set: vi.fn(() => "stored" as const),
    remove: vi.fn(() => "stored" as const),
  };
  const hook = renderHook(
    () => {
      useSharedAppearance("lumon", undefined);
      return useTheme().palette;
    },
    {
      wrapper: ({ children }) => (
        <ThemeProvider faces storage={storage} faceStorageKey="pin" paletteStorageKey="palette">
          {children}
        </ThemeProvider>
      ),
    },
  );
  expect(hook.result.current).toBe("nord");
  expect(storage.set).not.toHaveBeenCalledWith("palette", "lumon");
  hook.unmount();
});
