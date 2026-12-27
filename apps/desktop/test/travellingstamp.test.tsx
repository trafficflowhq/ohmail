/** @vitest-environment jsdom */
import * as React from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { useTimeZone } from "@ohmail/app/text";
import { activeFormatZone } from "@ohmail/app-logic/text";
import { DesktopLocale } from "../src/DesktopLocale.js";

const original = Intl.DateTimeFormat.prototype.resolvedOptions;
let platformZone = "UTC";

beforeAll(() => {
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  platformZone = "UTC";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("follows the platform zone when the window comes back after travel", () => {
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (this: Intl.DateTimeFormat) {
    return { ...original.call(this), timeZone: platformZone };
  });
  const { result } = renderHook(useTimeZone, { wrapper: DesktopLocale });
  expect(result.current).toBe("UTC");
  expect(activeFormatZone()).toBe("UTC");

  // The device changed zone while the window was away; focus brings the new one back.
  platformZone = "Europe/Zurich";
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(result.current).toBe("Europe/Zurich");
  expect(activeFormatZone()).toBe("Europe/Zurich");

  // A second focus keeps the zone; it is only re-read, not moved.
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(result.current).toBe("Europe/Zurich");
  expect(activeFormatZone()).toBe("Europe/Zurich");

  // Back to the old zone, arriving through a page show.
  platformZone = "UTC";
  act(() => {
    window.dispatchEvent(new Event("pageshow"));
  });
  expect(result.current).toBe("UTC");
  expect(activeFormatZone()).toBe("UTC");
});