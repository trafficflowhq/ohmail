/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { historyListPosition } from "../../src/host/browser/list-history.js";
import { historyPosition } from "../../src/host/browser/history-position.js";

const VISITS = "ohmail:list-visits";
const healthy = { key: "mail", id: "a", offset: -7, top: 840, footerOffset: null };
const beta = { key: "mail", id: "b", offset: 0, top: 120, footerOffset: null };

afterEach(() => {
  sessionStorage.removeItem(VISITS);
  history.replaceState(null, "", "#");
});

function fresh() {
  return historyListPosition(window, historyPosition(window));
}

describe("a damaged saved visit", () => {
  it("keeps the history position when the stored view is a bare flag", () => {
    sessionStorage.setItem(VISITS, JSON.stringify({ alpha: true, beta }));
    history.replaceState({ ohmailListVisit: "alpha", ohmailListPosition: healthy }, "", "#");
    const list = fresh();
    const stop = list.watch(() => beta);
    expect(list.read()).toEqual(healthy);
    expect(history.state?.ohmailListPosition).toEqual(healthy);
    stop();
    expect(JSON.parse(sessionStorage.getItem(VISITS) ?? "null")).toEqual({ alpha: true, beta });
  });

  it("keeps the history position when the stored view lacks id, offset and footer", () => {
    sessionStorage.setItem(VISITS, JSON.stringify({ alpha: { key: "mail", top: 98 }, beta }));
    history.replaceState({ ohmailListVisit: "alpha", ohmailListPosition: healthy }, "", "#");
    const list = fresh();
    const stop = list.watch(() => beta);
    expect(list.read()).toEqual(healthy);
    stop();
    expect(JSON.parse(sessionStorage.getItem(VISITS) ?? "null")).toEqual({
      alpha: { key: "mail", top: 98 },
      beta,
    });
  });

  it("lets a full stored view win over history and move onto it", () => {
    const moved = { ...healthy, top: 650 };
    sessionStorage.setItem(VISITS, JSON.stringify({ alpha: moved }));
    history.replaceState({ ohmailListVisit: "alpha", ohmailListPosition: healthy }, "", "#");
    const list = fresh();
    const stop = list.watch(() => moved);
    expect(list.read()).toEqual(moved);
    stop();
    expect(history.state?.ohmailListPosition).toEqual(moved);
  });
});
