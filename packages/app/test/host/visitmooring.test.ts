/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { historyListPosition } from "../../src/host/browser/list-history.js";
import { historyPosition } from "../../src/host/browser/history-position.js";

const VISITS = "ohmail:list-visits";
const parked = { key: "mail", id: "a", offset: -7, top: 840, footerOffset: null };

afterEach(() => {
  sessionStorage.removeItem(VISITS);
  history.replaceState(null, "", "#");
});

function fresh() {
  return historyListPosition(window, historyPosition(window));
}

/** The list stands on a marked visit entry with a pending place, then the browser refuses local writes. */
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

describe("a local write the browser refuses", () => {
  it("lets a watch install without the refusal reaching its caller", () => {
    const { list, spy } = seeded();
    try {
      expect(() => list.watch(() => parked)()).not.toThrow();
      expect(list.read()).toEqual(parked);
    } finally {
      spy.mockRestore();
    }
  });

  it("lets a save give up quietly and leave the place readable", () => {
    const { list, spy } = seeded();
    try {
      expect(() => list.save({ ...parked, top: 120 })).not.toThrow();
      expect(list.read()).toEqual(parked);
    } finally {
      spy.mockRestore();
    }
  });

  it("writes the place back onto the entry once the browser agrees again", () => {
    history.replaceState(
      { ohmailListVisit: "alpha", ohmailPosition: { sequence: "frame:test", index: 0 } },
      "",
      "#list",
    );
    sessionStorage.setItem(VISITS, JSON.stringify({ alpha: parked }));
    const list = fresh();
    const stop = list.watch(() => parked);
    expect(history.state.ohmailListPosition).toEqual(parked);
    expect(sessionStorage.getItem(VISITS)).toBeNull();
    expect(list.capture()).toEqual(parked);
    stop();
    expect(list.capture()).toBeUndefined();
  });
});
