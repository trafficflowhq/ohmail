/** @vitest-environment jsdom */
import * as React from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DesktopLocale, useAppLocale } from "../src/DesktopLocale.js";

const KEY = "ohmail.locale";

function announce(reported: string): void {
  window.dispatchEvent(new StorageEvent("storage", { key: KEY, newValue: reported }));
}

beforeEach(() => {
  window.localStorage.removeItem(KEY);
});

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(KEY);
  document.documentElement.lang = "";
  vi.unstubAllGlobals();
});

it("follows a language stored by another window, without writing it back", async () => {
  vi.stubGlobal("React", React);
  const { result } = renderHook(useAppLocale, { wrapper: DesktopLocale });
  await act(async () => {
    await Promise.resolve();
  });
  expect(result.current?.locale).toBe("en");
  window.localStorage.setItem(KEY, "de");
  const writes = vi.spyOn(Storage.prototype, "setItem");
  await act(async () => {
    announce("en");
    await vi.dynamicImportSettled();
  });
  await act(async () => {
    await vi.waitFor(() => {
      expect(result.current?.locale).toBe("de");
    });
  });
  expect(document.documentElement.lang).toBe("de");
  expect(writes).not.toHaveBeenCalled();
  writes.mockRestore();
});

it("takes the last stored language when two arrive during one load", async () => {
  vi.stubGlobal("React", React);
  const { result } = renderHook(useAppLocale, { wrapper: DesktopLocale });
  await act(async () => {
    await Promise.resolve();
  });
  await act(async () => {
    window.localStorage.setItem(KEY, "en");
    announce("de");
    window.localStorage.setItem(KEY, "de");
    announce("en");
    await vi.dynamicImportSettled();
  });
  expect(result.current?.locale).toBe("de");
  expect(result.current?.busy).toBe(false);
});