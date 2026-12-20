/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";

it("does not save a departing row after this tab signs out", async () => {
  const { fragmentAddress } = await import("@ohmail/app/host/browser");
  const { forgetThisTab } = await import("../app/sign-out");
  const address = fragmentAddress(window);
  const original = location.href;
  const state = history.state;
  const stop = address.subscribe(() => {});
  const unwatch = address.listPosition!.watch(() => ({
    key: "previous-account", id: "departing", offset: 0, top: 80, footerOffset: null,
  }));
  try {
    forgetThisTab();
    history.replaceState({}, "", "#/settings");
    window.dispatchEvent(new Event("popstate"));
    expect(sessionStorage.getItem("ohmail:list-visits")).toBeNull();
  } finally {
    unwatch();
    stop();
    history.replaceState(state, "", original);
    sessionStorage.removeItem("ohmail:list-visits");
  }
});

it("reports list visits that this tab could not remove", async () => {
  const { forgetThisTab } = await import("../app/sign-out");
  const visits = "ohmail:list-visits";
  sessionStorage.setItem(visits, "{}");
  const remove = Storage.prototype.removeItem;
  const blocked = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (this: Storage, name) {
    if (name !== visits) remove.call(this, name);
  });
  try {
    expect(forgetThisTab()).toMatchObject({ survivors: expect.arrayContaining([visits]), deviceCeremonySwept: false });
  } finally {
    blocked.mockRestore();
    sessionStorage.removeItem(visits);
  }
});

it("forgets a list position held in memory when the tab could not save it", async () => {
  const { fragmentAddress } = await import("@ohmail/app/host/browser");
  const { forgetThisTab } = await import("../app/sign-out");
  const address = fragmentAddress(window);
  const original = location.href;
  const state = history.state;
  const stop = address.subscribe(() => {});
  const list = address.listPosition!;
  const view = { key: "previous-account", id: "departing", offset: 0, top: 80, footerOffset: null };
  const unwatch = list.watch(() => view);
  const visit = history.state;
  const write = Storage.prototype.setItem;
  const blocked = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
    if (name === "ohmail:list-visits") throw new DOMException("Storage full");
    write.call(this, name, value);
  });
  try {
    history.replaceState({}, "", "#/settings");
    window.dispatchEvent(new Event("popstate"));
    history.replaceState(visit, "", original);
    expect(list.read()).toEqual(view);
    forgetThisTab();
    expect(list.read()).toBeUndefined();
  } finally {
    blocked.mockRestore();
    unwatch();
    stop();
    history.replaceState(state, "", original);
  }
});
