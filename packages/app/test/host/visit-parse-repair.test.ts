/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { historyListPosition } from "../../src/host/browser/list-history.js";
import { historyPosition } from "../../src/host/browser/history-position.js";

const VISITS = "ohmail:list-visits";
const captured = { key: "mail", id: "a", offset: 0, top: 400, footerOffset: null };
const other = { key: "mail", id: "g", offset: 0, top: 120, footerOffset: null };

afterEach(() => {
  sessionStorage.removeItem(VISITS);
  history.replaceState(null, "", "#");
});

function fresh() {
  return historyListPosition(window, historyPosition(window));
}

describe("a truncated visit record", () => {
  it("lets a leaving visit record a fresh entry after unparseable text", () => {
    sessionStorage.setItem(VISITS, "{");
    history.replaceState({ ohmailListVisit: "alpha" }, "", "#");
    const list = fresh();
    const stop = list.watch(() => captured);
    history.replaceState({ ohmailListVisit: "beta" }, "", "#");
    list.traversed();
    stop();
    history.replaceState({ ohmailListVisit: "alpha" }, "", "#");
    expect(fresh().read()).toEqual(captured);
  });

  it("keeps an earlier visit beside the new one when the record starts intact", () => {
    sessionStorage.setItem(VISITS, JSON.stringify({ gamma: other }));
    history.replaceState({ ohmailListVisit: "alpha" }, "", "#");
    const list = fresh();
    const stop = list.watch(() => captured);
    history.replaceState({ ohmailListVisit: "beta" }, "", "#");
    list.traversed();
    stop();
    expect(JSON.parse(sessionStorage.getItem(VISITS) ?? "null")).toEqual({
      gamma: other,
      alpha: captured,
    });
  });
});
