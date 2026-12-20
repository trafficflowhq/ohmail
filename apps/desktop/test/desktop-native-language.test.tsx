/** @vitest-environment jsdom */
import * as React from "react";
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { DesktopLocale, useAppLocale } from "../src/DesktopLocale.js";

it("tells the native menus which language to use at the next launch", async () => {
  vi.stubGlobal("React", React);
  const invoke = vi.fn().mockResolvedValue(false);
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  const { result, unmount } = renderHook(useAppLocale, { wrapper: DesktopLocale });
  try {
    await act(async () => { await result.current!.setLocale("de"); });
    expect(result.current?.locale).toBe("de");
    expect(window.localStorage.getItem("ohmail.locale")).toBe("de");
    expect(invoke).toHaveBeenCalledWith("set_shell_language", { language: "de" });
  } finally {
    unmount();
    window.localStorage.clear();
    vi.unstubAllGlobals();
  }
});
