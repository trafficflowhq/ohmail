import { expect, it, vi } from "vitest";
import type { OhmailEngine } from "../web/src/engine-package";
import { phoneCalendarPort } from "../web/src/calendar-port";

it("follows the phone engine's readiness for the current calendar switch", () => {
  const calendarReady = vi.fn(() => false);
  const engine = { calendarReady, store: {}, subscribe: () => () => undefined } as unknown as OhmailEngine;
  const port = phoneCalendarPort(engine, {} as NonNullable<ReturnType<OhmailEngine["calendarTransport"]>>, undefined);
  expect(port.ready?.("current")).toBe(false);
  expect(calendarReady).toHaveBeenCalledWith("current");
  calendarReady.mockReturnValue(true);
  expect(port.ready?.("current")).toBe(true);
});
