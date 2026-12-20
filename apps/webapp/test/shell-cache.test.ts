/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { mountStartScope, rememberStartVeto } from "@ohmail/app-logic/session";
import { buildId } from "../app/build-id";
import { mountShellCache } from "../app/shell-cache";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function browser() {
  vi.useFakeTimers();
  const postMessage = vi.fn();
  const worker = { postMessage, scriptURL: "/sw.js" };
  const register = vi.fn(async () => ({ active: worker }));
  const serviceWorker = Object.assign(new EventTarget(), {
    register,
    getRegistration: vi.fn(async () => ({ active: worker })),
    controller: null as typeof worker | null,
  });
  vi.stubGlobal("navigator", { serviceWorker });
  return { postMessage, register, serviceWorker, worker };
}

it("registers only on idle after the list, then identifies the page without asking for push", async () => {
  const { register, postMessage } = browser();
  localStorage.setItem("ohmail.switch.shellCache", "on");
  const close = mountShellCache();
  await vi.advanceTimersByTimeAsync(5000);
  expect(register).not.toHaveBeenCalled();
  window.dispatchEvent(new Event("ohmailListUsable"));
  expect(register).not.toHaveBeenCalled();
  await vi.runAllTimersAsync();
  expect(register).toHaveBeenCalledWith("/sw.js?assets");
  expect(postMessage).toHaveBeenCalledWith({ build: buildId() });
  close();
});

it("checks in with an existing worker and purges it on switch-off", async () => {
  const { serviceWorker, worker, register, postMessage } = browser();
  serviceWorker.controller = worker;
  const close = mountShellCache();
  window.dispatchEvent(new Event("pageshow"));
  serviceWorker.dispatchEvent(new Event("controllerchange"));
  expect(postMessage).not.toHaveBeenCalled();
  expect(register).not.toHaveBeenCalled();
  localStorage.setItem("ohmail.switch.shellCache", "on");
  window.dispatchEvent(new StorageEvent("storage", { key: "ohmail.switch.shellCache" }));
  expect(postMessage).toHaveBeenLastCalledWith({ build: buildId() });
  worker.scriptURL = "/sw.js?assets";
  localStorage.setItem("ohmail.switch.shellCache", "off");
  window.dispatchEvent(new StorageEvent("storage", { key: "ohmail.switch.shellCache" }));
  expect(postMessage).toHaveBeenLastCalledWith("purge");
  expect(register).toHaveBeenCalledWith("/sw.js");
  close();
});

it("replaces an asset controller in place when disabled", () => {
  const { serviceWorker, register, worker, postMessage } = browser();
  serviceWorker.controller = { ...worker, scriptURL: "/sw.js?assets" };
  const close = mountShellCache();
  window.dispatchEvent(new Event("pageshow"));
  serviceWorker.dispatchEvent(new Event("controllerchange"));
  expect(postMessage).toHaveBeenCalledTimes(1);
  expect(register).toHaveBeenCalledTimes(1);
  expect(postMessage).toHaveBeenCalledWith("purge");
  expect(register).toHaveBeenCalledWith("/sw.js");
  close();
});

it("leaves a fresh launch alone without touching a push registration after the list", async () => {
  const { serviceWorker, register, postMessage } = browser();
  const close = mountShellCache();
  expect(serviceWorker.getRegistration).not.toHaveBeenCalled();
  window.dispatchEvent(new Event("ohmailListUsable"));
  await vi.runAllTimersAsync();
  expect(serviceWorker.getRegistration).not.toHaveBeenCalled();
  expect(postMessage).not.toHaveBeenCalled();
  expect(register).not.toHaveBeenCalled();
  close();
});


it("removes just build caches even when the retiring controller never finishes purge", async () => {
  const { serviceWorker, register, worker, postMessage } = browser();
  const names = ["ohmail-assets-old", "ohmail-assets-new", "ohmail-notify-v1", "other"];
  const remove = vi.fn(async (_name: string) => true);
  vi.stubGlobal("caches", { keys: async () => names, delete: remove });
  serviceWorker.controller = { ...worker, scriptURL: "/sw.js?assets" };
  const close = mountShellCache();
  serviceWorker.controller = worker;
  serviceWorker.dispatchEvent(new Event("controllerchange"));
  await vi.runAllTimersAsync();
  expect(postMessage).toHaveBeenCalledTimes(1);
  expect(register).toHaveBeenCalledWith("/sw.js");
  expect(remove.mock.calls).toEqual([["ohmail-assets-old"], ["ohmail-assets-new"]]);
  close();
});

it("does not touch Cache Storage for a plain notification controller", () => {
  const { serviceWorker, worker } = browser();
  serviceWorker.controller = worker;
  const names = vi.fn(async () => []);
  vi.stubGlobal("caches", { keys: names });
  const close = mountShellCache();
  window.dispatchEvent(new Event("pageshow"));
  expect(names).not.toHaveBeenCalled();
  close();
});

it("retires the asset worker when this account receives a veto and resumes on release", async () => {
  const { register, postMessage, worker, serviceWorker } = browser();
  worker.scriptURL = "/sw.js?assets";
  serviceWorker.controller = worker;
  localStorage.setItem("ohmail.switch.shellCache", "on");
  const leave = mountStartScope(() => "mail");
  const close = mountShellCache();
  try {
    window.dispatchEvent(new Event("ohmailListUsable"));
    await vi.runAllTimersAsync();
    rememberStartVeto(window, "other", ["shellCache"]);
    expect(postMessage).toHaveBeenLastCalledWith({ build: buildId() });
    rememberStartVeto(window, "mail", ["shellCache"]);
    expect(postMessage).toHaveBeenLastCalledWith("purge");
    expect(register).toHaveBeenLastCalledWith("/sw.js");
    worker.scriptURL = "/sw.js";
    rememberStartVeto(window, "mail", []);
    await vi.runAllTimersAsync();
    expect(register).toHaveBeenLastCalledWith("/sw.js?assets");
  } finally {
    close();
    leave();
  }
});

it("honours a remembered veto before check-in and follows a release in another tab", async () => {
  const { register, postMessage, worker, serviceWorker } = browser();
  serviceWorker.controller = worker;
  const leave = mountStartScope(() => "mail");
  localStorage.setItem("ohmail.switch.shellCache", "on");
  rememberStartVeto(window, "mail", ["shellCache"]);
  const close = mountShellCache();
  try {
    window.dispatchEvent(new Event("ohmailListUsable"));
    await vi.runAllTimersAsync();
    expect(register).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
    const key = "ohmail.startVeto.mail";
    localStorage.removeItem(key);
    window.dispatchEvent(new StorageEvent("storage", { key }));
    await vi.runAllTimersAsync();
    expect(register).toHaveBeenCalledWith("/sw.js?assets");
  } finally {
    close();
    leave();
  }
});

it("retires a vetoed asset registration even when the navigation has no controller", async () => {
  const { serviceWorker, worker, register, postMessage } = browser();
  worker.scriptURL = "/sw.js?assets";
  const remove = vi.fn(async (_name: string) => true);
  vi.stubGlobal("caches", { keys: async () => ["ohmail-assets-old", "other"], delete: remove });
  const leave = mountStartScope(() => "mail");
  localStorage.setItem("ohmail.switch.shellCache", "on");
  const close = mountShellCache();
  try {
    rememberStartVeto(window, "mail", ["shellCache"]);
    await vi.runAllTimersAsync();
    expect(remove.mock.calls).toEqual([["ohmail-assets-old"]]);
    expect(postMessage).toHaveBeenCalledWith("purge");
    expect(register).toHaveBeenCalledWith("/sw.js");
  } finally {
    close();
    leave();
  }
});

it("follows live vetoes when the account binds after mount and changes", async () => {
  const { serviceWorker, worker, postMessage } = browser();
  worker.scriptURL = "/sw.js?assets";
  serviceWorker.controller = worker;
  localStorage.setItem("ohmail.switch.shellCache", "on");
  const close = mountShellCache();
  let account = "first";
  const leave = mountStartScope(() => account);
  try {
    rememberStartVeto(window, account, ["shellCache"]);
    expect(postMessage).toHaveBeenLastCalledWith("purge");
    account = "second";
    rememberStartVeto(window, account, []);
    expect(postMessage).toHaveBeenLastCalledWith({ build: buildId() });
    postMessage.mockClear();
    rememberStartVeto(window, "first", []);
    expect(postMessage).not.toHaveBeenCalled();
    localStorage.setItem("ohmail.startVeto.second", '["shellCache"]');
    window.dispatchEvent(new StorageEvent("storage", { key: "ohmail.startVeto.second" }));
    expect(postMessage).toHaveBeenLastCalledWith("purge");
  } finally {
    close();
    leave();
  }
});

it("asks the active asset worker to reclaim an uncontrolled navigation and refill scripts", async () => {
  const { serviceWorker, worker, postMessage } = browser();
  worker.scriptURL = "/sw.js?assets";
  localStorage.setItem("ohmail.switch.shellCache", "on");
  const script = document.createElement("script");
  script.src = "/_next/static/chunks/mail.js";
  document.head.append(script);
  const fetchScript = vi.fn(async () => new Response());
  vi.stubGlobal("fetch", fetchScript);
  const close = mountShellCache();
  try {
    window.dispatchEvent(new Event("ohmailListUsable"));
    await vi.runAllTimersAsync();
    expect(postMessage).toHaveBeenCalledWith({ build: buildId(), claim: true });
    serviceWorker.controller = worker;
    serviceWorker.dispatchEvent(new Event("controllerchange"));
    expect(fetchScript).toHaveBeenCalledWith(script.src, { cache: "force-cache" });
  } finally {
    script.remove();
    close();
  }
});
