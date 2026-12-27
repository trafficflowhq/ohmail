/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { calendarNoticesKey, organizingNoticeKey, usePersistedIdSet } from "../src/storage/persisted-ui.js";

const ORG = organizingNoticeKey("a");
const CAL = calendarNoticesKey("a");
const KEEPING = organizingNoticeKey("c");

afterEach(() => {
  cleanup();
  for (const key of [ORG, CAL, KEEPING]) window.localStorage.removeItem(key);
});

/** The page comes back from the browser's cache after suspension: a pageshow marked persisted. */
function restorePage() {
  act(() => {
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
}

describe("dismissals after a suspended tab wakes", () => {
  it("a restored page rereads the record, so a dismissal stored while asleep holds", () => {
    const org = renderHook(() => usePersistedIdSet(ORG));
    const cal = renderHook(() => usePersistedIdSet(CAL));
    expect(org.result.current.has("noMailbox")).toBe(false);
    expect(cal.result.current.has("noMailbox")).toBe(false);
    window.localStorage.setItem(ORG, JSON.stringify(["noMailbox"]));
    window.localStorage.setItem(CAL, JSON.stringify(["noMailbox"]));
    restorePage();
    expect(org.result.current.has("noMailbox")).toBe(true);
    expect(cal.result.current.has("noMailbox")).toBe(true);
    window.localStorage.removeItem(ORG);
    window.localStorage.removeItem(CAL);
    restorePage();
    expect(org.result.current.has("noMailbox")).toBe(false);
    expect(cal.result.current.has("noMailbox")).toBe(false);
  });

  it("a page show that is not a restoration leaves the set as it was loaded", () => {
    window.localStorage.setItem(KEEPING, JSON.stringify(["keep"]));
    const { result } = renderHook(() => usePersistedIdSet(KEEPING));
    expect(result.current.has("keep")).toBe(true);
    window.localStorage.setItem(KEEPING, JSON.stringify([]));
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    });
    expect(result.current.has("keep")).toBe(true);
  });
});
