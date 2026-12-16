/** @vitest-environment jsdom */
import { ConsentContext } from "@ohmail/app-logic/consent";
import { ownStorage } from "../web/src/owner";
import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { TextProvider } from "@ohmail/app/text";
import {
  CALENDAR_NOTICES_KEY,
  adoptNoticeChoices,
  NOTIFICATION_CHANNELS_KEY,
} from "@ohmail/app-logic/notices/browser-channels";
import type { Bridge } from "../web/src/bridge";
import { storedNoticeChoices, storedWidgetChoices, wakeWanted } from "../web/src/notices";
import { phoneNewMailPane } from "../web/src/settings-panes";
import { mount } from "./_rendered-dom";

const scope = "fixture-account";
const messages = {
  settings: { notifyMaster: "Notify me on this device", notifyOhbox: "New mail in Ohbox" },
  settingsGeneral: { allDevices: "All devices" },
  settingsNotifications: { thisDevice: "This device", showMailDetails: "Show details" },
};

afterEach(() => localStorage.clear());

it("reads widget choices from the same account as the phone's notices", () => {
  localStorage.setItem(NOTIFICATION_CHANNELS_KEY, JSON.stringify({ master: true }));
  localStorage.setItem(CALENDAR_NOTICES_KEY, JSON.stringify({ cal_alert: true, widgetTitles: true }));
  localStorage.setItem(
    `${CALENDAR_NOTICES_KEY}.${scope}`,
    JSON.stringify({ cal_alert: false, widgetTitles: false }),
  );
  expect(storedNoticeChoices(localStorage, true, scope).cal_alert).toBe(false);
  expect(storedWidgetChoices(localStorage, scope)).toMatchObject({
    cal_alert: false,
    widgetTitles: false,
  });
});

it("keeps the existing mail switches when previews are turned on for the first time", async () => {
  ownStorage(scope);
  const key = `${NOTIFICATION_CHANNELS_KEY}.${scope}`;
  const shared = { master: false, ohbox: false, screener: false, scheduled: false, pairing: false };
  localStorage.setItem(NOTIFICATION_CHANNELS_KEY, JSON.stringify(shared));
  const bridge = {
    on: () => () => {},
    request: async () => ({
      wake: { os: "android", state: { k: "no_distributor" }, choices: [], chosen: null, busy: false },
    }),
  } as unknown as Bridge;
  const Pane = phoneNewMailPane(bridge, scope, true);
  const view = mount(
    createElement(TextProvider, {
      locale: "en",
      timeZone: "UTC",
      messages,
      children: createElement(Pane),
    }),
  );
  try {
    await act(async () => {});
    const preview = view.el.querySelectorAll<HTMLButtonElement>('[role="switch"]').item(2);
    expect(preview).not.toBeNull();
    await act(async () => preview?.click());
    expect(JSON.parse(localStorage.getItem(key) ?? "null")).toEqual({ ...shared, showMailDetails: true });
    expect(JSON.parse(localStorage.getItem(NOTIFICATION_CHANNELS_KEY) ?? "null")).toEqual(shared);
    expect(storedNoticeChoices(localStorage, false, "another-account").showMailDetails).toBeUndefined();
  } finally {
    view.unmount();
  }
});

it("keeps the phone wake independent of a browser mute", () => {
  const incoming = { master: false, ohbox: true };
  adoptNoticeChoices(scope, incoming, true, true);
  expect(wakeWanted(storedNoticeChoices(localStorage, false, scope))).toBe(true);
});

it("preserves a phone mute from before scoped choices when another category arrives", () => {
  localStorage.setItem(NOTIFICATION_CHANNELS_KEY, JSON.stringify({ master: false }));
  adoptNoticeChoices(scope, { screener: false }, true, true);
  expect(wakeWanted(storedNoticeChoices(localStorage, false, scope))).toBe(false);
});

it("shows the shared Ohbox switch even before wake setup and keeps the phone mute local", async () => {
  const change = vi.fn();
  ownStorage(scope);
  adoptNoticeChoices(scope, { ohbox: false }, true, true);
  const Pane = phoneNewMailPane(
    { on: () => () => {}, request: async () => ({}) } as unknown as Bridge,
    scope,
    false,
  );
  const view = mount(
    <TextProvider locale="en" timeZone="UTC" messages={messages}>
      <ConsentContext.Provider value={{ preferences: { values: { ohbox: false }, change } } as never}>
        <Pane />
      </ConsentContext.Provider>
    </TextProvider>,
  );
  try {
    await act(async () => {});
    const switches = view.el.querySelectorAll<HTMLButtonElement>('[role="switch"]');
    expect(switches).toHaveLength(2);
    expect(view.el.textContent).toContain("Notify me on this device");
    expect(view.el.textContent).toContain("New mail in Ohbox");
    expect(view.el.textContent).toContain("All devices");
    expect(switches[1]?.getAttribute("aria-checked")).toBe("false");
    await act(async () => switches[1]?.click());
    expect(change).toHaveBeenCalledWith({ member: "ohbox", mode: "edit", action: "set", value: true });
    expect(wakeWanted(storedNoticeChoices(localStorage, false, scope))).toBe(true);
    await act(async () => switches[0]?.click());
    expect(change).toHaveBeenCalledTimes(1);
    expect(wakeWanted(storedNoticeChoices(localStorage, false, scope))).toBe(false);
  } finally {
    view.unmount();
  }
});
