/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { organizingNoticeKey, usePersistedIdSet } from "../src/storage/persisted-ui.js";

const KEY = organizingNoticeKey("a");
const OTHER = organizingNoticeKey("b");

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(KEY);
  window.localStorage.removeItem(OTHER);
});

/** Dispatch one storage event the way another tab would, inside act so React sees the update. */
function dispatchStorage(key: string | null, newValue: string | null) {
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key, storageArea: window.localStorage, newValue }));
  });
}

describe("a notice dismissed in another tab", () => {
  it("reaches the mounted hook, which rereads the record instead of the event value", () => {
    const { result } = renderHook(() => usePersistedIdSet(KEY));
    expect(result.current.has("noMailbox")).toBe(false);
    window.localStorage.setItem(KEY, JSON.stringify(["noMailbox"]));
    // The event carries a stale value; the record is the truth, so the dismissal counts.
    dispatchStorage(KEY, "[]");
    expect(result.current.has("noMailbox")).toBe(true);
    window.localStorage.removeItem(KEY);
    dispatchStorage(KEY, JSON.stringify(["noMailbox"]));
    expect(result.current.has("noMailbox")).toBe(false);
  });

  it("ignores an event for another account's key even while the record holds a dismissal", () => {
    const { result } = renderHook(() => usePersistedIdSet(KEY));
    window.localStorage.setItem(KEY, JSON.stringify(["noMailbox"]));
    dispatchStorage(OTHER, JSON.stringify([]));
    expect(result.current.has("noMailbox")).toBe(false);
  });
});
