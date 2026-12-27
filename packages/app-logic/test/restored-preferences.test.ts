/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { usePersistedChoice, usePersistedFlag } from "../src/storage/persisted-ui.js";

const PANEL_KEY = "restored.panel";
const SORT_KEY = "restored.sort";
const ALLOWED = ["relevance", "date_desc"] as const;

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(PANEL_KEY);
  window.localStorage.removeItem(SORT_KEY);
});

function dispatchPageshow(persisted: boolean): void {
  const event = new Event("pageshow");
  Object.defineProperty(event, "persisted", { value: persisted });
  act(() => {
    globalThis.dispatchEvent(event);
  });
}

describe("a restored tab hears what storage now holds", () => {
  it("a storage event for its own key rereads, and a persisted pageshow rereads too", () => {
    const flag = renderHook(() => usePersistedFlag(PANEL_KEY, false));
    const choice = renderHook(() => usePersistedChoice(SORT_KEY, ALLOWED, "relevance"));

    act(() => {
      window.localStorage.setItem(PANEL_KEY, "1");
      window.localStorage.setItem(SORT_KEY, "date_desc");
    });

    act(() => {
      globalThis.dispatchEvent(new StorageEvent("storage", { key: PANEL_KEY }));
    });
    expect.soft(flag.result.current[0]).toBe(true);
    expect.soft(choice.result.current[0]).toBe("relevance");

    dispatchPageshow(true);
    expect.soft(flag.result.current[0]).toBe(true);
    expect.soft(choice.result.current[0]).toBe("date_desc");

    act(() => window.localStorage.setItem(SORT_KEY, "relevance"));
    dispatchPageshow(false);
    expect(choice.result.current[0]).toBe("date_desc");
  });
});
