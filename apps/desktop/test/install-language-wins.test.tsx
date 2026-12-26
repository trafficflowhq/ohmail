/** @vitest-environment jsdom */
import * as React from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DesktopLocale, useAppLocale } from "../src/DesktopLocale.js";

const KEY = "ohmail.locale";

beforeEach(() => {
  window.localStorage.removeItem(KEY);
});

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(KEY);
  vi.unstubAllGlobals();
});

it("keeps a language chosen in another window while an automatic adoption is still loading", async () => {
  vi.stubGlobal("React", React);
  const { result } = renderHook(useAppLocale, { wrapper: DesktopLocale });
  await act(async () => {
    const pending = result.current!.adoptLocale("de");
    // Another window stores a language before the catalogue load resolves.
    window.localStorage.setItem(KEY, "en");
    await pending;
  });
  expect(window.localStorage.getItem(KEY)).toBe("en");
  expect(result.current?.locale).toBe("en");
  expect(result.current?.busy).toBe(false);
});

it("adopts the account language on a fresh install and a later press still replaces it", async () => {
  vi.stubGlobal("React", React);
  const { result } = renderHook(useAppLocale, { wrapper: DesktopLocale });
  await act(async () => {
    await result.current!.adoptLocale("de");
  });
  expect(window.localStorage.getItem(KEY)).toBe("de");
  expect(result.current?.locale).toBe("de");
  await act(async () => {
    await result.current!.setLocale("en");
  });
  expect(window.localStorage.getItem(KEY)).toBe("en");
  expect(result.current?.locale).toBe("en");
});