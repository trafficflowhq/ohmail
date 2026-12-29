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

/** A marked visit entry with no pending place; the list then saves a place and watches a fresh capture. */
function seeded() {
  history.replaceState(
    { ohmailListVisit: "alpha", ohmailPosition: { sequence: "frame:test", index: 0 } },
    "",
    "#list",
  );
  const list = historyListPosition(window, historyPosition(window));
  list.save(parked);
  const stop = list.watch(() => lower);
  return { list, stop };
}

/** The browser entry refuses one more local write. */
function refusing() {
  const spy = vi.spyOn(history, "replaceState").mockImplementation(() => {
    throw new DOMException("too frequent", "SecurityError");
  });
  return spy;
}

describe("a save the browser refuses under a live watch", () => {
  it("keeps the fresh view for the visit so a later return reads the lower place", () => {
    const { list, stop } = seeded();
    const spy = refusing();
    try {
      list.save(list.capture()!);
    } finally {
      spy.mockRestore();
    }
    stop();
    history.replaceState({ ohmailListVisit: "beta" }, "", "#elsewhere");
    list.traversed();
    history.replaceState(
      { ohmailListVisit: "alpha", ohmailPosition: { sequence: "frame:test", index: 0 } },
      "",
      "#list",
    );
    expect(list.read()?.top).toBe(120);
  });

  it("lets the next successful save clear the recorded place", () => {
    const { list, stop } = seeded();
    const spy = refusing();
    try {
      list.save(list.capture()!);
    } finally {
      spy.mockRestore();
    }
    list.save({ ...parked, top: 310 });
    expect(list.read()?.top).toBe(310);
    expect(sessionStorage.getItem(VISITS)).toBeNull();
    stop();
  });
});
