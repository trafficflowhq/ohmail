/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { historyListPosition } from "../../src/host/browser/list-history.js";
import { historyPosition } from "../../src/host/browser/history-position.js";

const VISITS = "ohmail:list-visits";
const view = (top: number) => ({ key: "mail", id: "a", offset: 0, top, footerOffset: null });

afterEach(() => {
  sessionStorage.removeItem(VISITS);
  history.replaceState(null, "", "#");
  vi.restoreAllMocks();
});

function fresh() {
  return historyListPosition(window, historyPosition(window));
}

/** Two visits stand in the record; the rewrite during watch must fail once. */
function seedWithFailingRewrite() {
  sessionStorage.setItem(VISITS, JSON.stringify({ alpha: view(400), beta: view(20) }));
  history.replaceState({ ohmailListVisit: "alpha" }, "", "#");
  const list = fresh();
  const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("the store refuses");
  });
  const stop = list.watch(() => view(950));
  spy.mockRestore();
  return { list, stop };
}

describe("a failed rewrite of the visit record", () => {
  it("keeps the saved position instead of the stale record", () => {
    const { list, stop } = seedWithFailingRewrite();
    list.save(view(900));
    expect(list.read()?.top).toBe(900);
    stop();
  });

  it("lets a later successful record take the place again", () => {
    const { list, stop } = seedWithFailingRewrite();
    list.save(view(900));
    history.replaceState({ ohmailListVisit: "beta" }, "", "#");
    list.traversed();
    stop();
    history.replaceState({ ohmailListVisit: "alpha" }, "", "#");
    expect(list.read()?.top).toBe(950);
    expect(JSON.parse(sessionStorage.getItem(VISITS) ?? "null")).toEqual({
      alpha: view(950),
      beta: view(20),
    });
  });
});
