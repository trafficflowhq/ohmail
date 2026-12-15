/** @vitest-environment jsdom */
import React, { useContext } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CalendarDisplay } from "../../../packages/app/src/calsettings/CalendarDisplay.js";
import {
  CalendarPreferences,
  CalendarDeviceContext,
  CALENDAR_DEVICE_START,
  useCalendarDevice,
} from "../../../packages/app/src/calsettings/device.js";
const product = vi.hoisted(() => ({ current: "calendar" }));
afterEach(() => {
  product.current = "calendar";
});
const reading = {
  said: {
    uiPreferences: {
      version: 1,
      entries: {
        dayAgendaClosed: { value: true, stamp: 2 },
        opensIn: { value: "week", stamp: 2 },
        weekStart: { value: 6, stamp: 2 },
      },
    },
  },
};
vi.mock("../../../packages/app/src/calsettings/settings-read.js", () => ({
  useSharedCalendarSettings: () => reading,
}));
vi.mock("../../../packages/app/src/frame/commands.js", async () => ({
  FrameContext: (await import("react")).createContext(null),
  useFrame: () => ({
    host: {
      session: { scope: "calendar-display" },
      capabilities: { products: product.current },
      device: { build: { surface: "phone" } },
    },
    product: "cal",
  }),
}));

it("reads the account calendar in a companion window with no save door", () => {
  const hook = renderHook(
    () => ({ device: useCalendarDevice(), preferences: useContext(CalendarPreferences) }),
    { wrapper: ({ children }) => <CalendarDisplay setup="none">{children}</CalendarDisplay> },
  );
  expect(hook.result.current.device?.settings).toMatchObject({ opensIn: "week", weekStart: 6 });
  expect(hook.result.current.preferences?.values.dayAgendaClosed).toBe(true);
  hook.unmount();
});
it("does not turn the phone display into a record of local choices", async () => {
  const device = { settings: CALENDAR_DEVICE_START, change: vi.fn(() => true) };
  const saveSettings = vi.fn();
  const hook = renderHook(useCalendarDevice, {
    wrapper: ({ children }) => (
      <CalendarDeviceContext.Provider value={device}>
        <CalendarDisplay setup={{ saveSettings } as never}>{children}</CalendarDisplay>
      </CalendarDeviceContext.Provider>
    ),
  });
  expect(hook.result.current?.settings.opensIn).toBe("week");
  expect(device.change).not.toHaveBeenCalled();
  hook.unmount();
});

it("keeps an account writer at each calendar display control", async () => {
  product.current = "both";
  const mailbox = crypto.randomUUID();
  const saveSettings = vi.fn(
    async ({ preference }: { preference: { member: string; action: string; value: unknown } }) => ({
      uiPreferences: {
        version: 1,
        entries: {
          [preference.member]: {
            value: preference.action === "add" ? [preference.value] : preference.value,
            stamp: 3,
          },
        },
      },
    }),
  );
  const hook = renderHook(useCalendarDevice, {
    wrapper: ({ children }) => (
      <CalendarDisplay setup={{ saveSettings } as never}>{children}</CalendarDisplay>
    ),
  });
  const changes = {
    opensIn: "month",
    weekStart: 5,
    weekends: false,
    zone: "Europe/Zurich",
    showDeclined: false,
    mailOffers: false,
    mailEvidenceOff: ["data"],
    calendarMailboxesOff: [mailbox],
  } as const;
  for (const [member, next] of Object.entries(changes)) {
    await act(async () => {
      hook.result.current?.change({ [member]: next });
    });
    const expected = {
      member,
      mode: "edit",
      action: Array.isArray(next) ? "add" : "set",
      value: Array.isArray(next) ? next[0] : next,
    };
    await waitFor(() =>
      expect(saveSettings, member).toHaveBeenCalledWith(expect.objectContaining({ preference: expected })),
    );
  }
  hook.unmount();
});
