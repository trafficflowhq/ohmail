/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { historyListPosition } from "../../src/host/browser/list-history.js";
import { historyPosition } from "../../src/host/browser/history-position.js";

const VISITS = "ohmail:list-visits";
const parked = { key: "mail", id: "a", offset: -7, top: 840, footerOffset: null };
const lower = { ...parked, top: 120 };

afterEach(() => {
  sessionStorage.removeItem(VISITS);
  history.replaceState(null, "", "#");
});

function fresh() {
  return historyListPosition(window, historyPosition(window));
}

/** The mooring test's seed: a marked visit entry with a pending place, and the browser refuses local writes. */
function seeded() {
  history.replaceState(
    { ohmailListVisit: "alpha", ohmailPosition: { sequence: "frame:test", index: 0 } },
    "",
    "#list",
  );
  sessionStorage.setItem(VISITS, JSON.stringify({ alpha: parked }));
  const list = fresh();
  const spy = vi.spyOn(history, "replaceState").mockImplementation(() => {
    throw new DOMException("too frequent", "SecurityError");
  });
  return { list, spy };
}

describe("a refused copy of a pending place", () => {
  it("keeps the watch callback so a later traversal still records the lower place", () => {
    const { list, spy } = seeded();
    try {
      list.watch(() => lower);
      expect(list.read()).toEqual(parked);
      expect(list.capture()).toEqual(lower);
    } finally {
      spy.mockRestore();
    }
    history.replaceState({ ohmailListVisit: "beta" }, "", "#elsewhere");
    list.traversed();
    history.replaceState(
      { ohmailListVisit: "alpha", ohmailPosition: { sequence: "frame:test", index: 0 } },
      "",
      "#list",
    );
    expect(list.read()?.top).toBe(120);
  });

  it("lets a fresh save clear the kept pending place, and the watch goes on stop", () => {
    const { list, spy } = seeded();
    const stop = list.watch(() => lower);
    spy.mockRestore();
    list.save({ ...parked, top: 310 });
    expect(list.read()?.top).toBe(310);
    expect(list.capture()).toEqual(lower);
    stop();
    expect(list.capture()).toBeUndefined();
  });

  it("leaves capture undefined when the entry has no visit id and the write is refused", () => {
    history.replaceState(null, "", "#plain");
    const list = fresh();
    const spy = vi.spyOn(history, "replaceState").mockImplementation(() => {
      throw new DOMException("too frequent", "SecurityError");
    });
    try {
      expect(() => list.watch(() => lower)()).not.toThrow();
      expect(list.capture()).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });
});
