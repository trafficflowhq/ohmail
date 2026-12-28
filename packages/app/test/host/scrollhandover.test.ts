/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { historyListPosition } from "../../src/host/browser/list-history.js";
import { historyPosition } from "../../src/host/browser/history-position.js";
import { fragmentAddress } from "../../src/host/browser/address.js";

const VISITS = "ohmail:list-visits";
const healthy = { key: "mail", id: "a", offset: -7, top: 840, footerOffset: null };
const beta = { key: "mail", id: "b", offset: 0, top: 120, footerOffset: null };
const parked = { ...healthy, top: 650 };

afterEach(() => {
  sessionStorage.removeItem(VISITS);
  history.replaceState(null, "", "#");
});

function fresh() {
  return historyListPosition(window, historyPosition(window));
}

describe("a save that overlaps a pending visit", () => {
  it("lets a fresh save before watch win over the pending place", () => {
    sessionStorage.setItem(VISITS, JSON.stringify({ alpha: parked, beta }));
    history.replaceState({ ohmailListVisit: "alpha", ohmailListPosition: healthy }, "", "#search");
    const address = fragmentAddress(window);
    address.write("#ohbox", "replace", undefined, healthy);
    expect(address.listPosition?.read()).toEqual(healthy);
    expect(fresh().read()).toEqual(healthy);
    expect(JSON.parse(sessionStorage.getItem(VISITS) ?? "null")).toEqual({ beta });
  });

  it("reads at the saved place even when the store refuses the cleanup", () => {
    sessionStorage.setItem(VISITS, JSON.stringify({ alpha: parked }));
    history.replaceState({ ohmailListVisit: "alpha", ohmailListPosition: healthy }, "", "#search");
    const list = fresh();
    const spy = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("store is full");
    });
    try {
      list.save(healthy);
      expect(list.read()).toEqual(healthy);
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps the pending place ahead of history until a save moves onto it", () => {
    sessionStorage.setItem(VISITS, JSON.stringify({ alpha: parked }));
    history.replaceState({ ohmailListVisit: "alpha", ohmailListPosition: healthy }, "", "#search");
    const list = fresh();
    expect(list.read()).toEqual(parked);
    const stop = list.watch(() => parked);
    expect(list.read()).toEqual(parked);
    stop();
    expect(list.read()).toEqual(parked);
  });
});
