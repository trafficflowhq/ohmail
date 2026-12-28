/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useSystemTimeZone } from "../app/shell/LocaleContext";
import { activeFormatZone, setActiveFormatZone } from "../app/shell/locale";

const originalResolve = Intl.DateTimeFormat.prototype.resolvedOptions;
let platformZone = "UTC";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  platformZone = "UTC";
  setActiveFormatZone(null);
});

function spyPlatformZone(): void {
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(
    function (this: Intl.DateTimeFormat) {
      return { ...originalResolve.call(this), timeZone: platformZone };
    },
  );
}

it("a remount after travel reads the register and the hook in the new zone", () => {
  spyPlatformZone();
  setActiveFormatZone("UTC");
  const first = renderHook(useSystemTimeZone);
  expect(first.result.current).toBe("UTC");
  first.unmount();

  try {
    // The device travelled while the window was away, then the shell mounts again
    // without any focus event to trigger a re-read.
    platformZone = "Europe/Zurich";
    const { result } = renderHook(
      () => [useSystemTimeZone(), activeFormatZone()] as const,
    );
    expect(result.current).toEqual(["Europe/Zurich", "Europe/Zurich"]);
  } finally {
    cleanup();
  }
});

it("focus after the machine travelled back reads the register and the hook in the old zone", () => {
  spyPlatformZone();
  platformZone = "Europe/Zurich";
  setActiveFormatZone("Europe/Zurich");
  const { result, unmount } = renderHook(useSystemTimeZone);
  expect(result.current).toBe("Europe/Zurich");

  try {
    platformZone = "UTC";
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current).toBe("UTC");
    expect(activeFormatZone()).toBe("UTC");
  } finally {
    unmount();
  }
});