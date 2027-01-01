/** @vitest-environment jsdom */
/**
 * THE STYLESHEET OF A CODE-SPLIT VIEW NEVER REACHES REACT, which would draw nothing on the page until it is there.
 */
import { afterEach, expect, it, vi } from "vitest";

const load = (href: string): Promise<void> =>
  (globalThis as unknown as { _N_E_STYLE_LOAD: (href: string) => Promise<void> })._N_E_STYLE_LOAD(href);
const sheets = (): HTMLLinkElement[] => [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];

afterEach(() => {
  document.head.replaceChildren();
});

it("a view's stylesheet is loaded beside React, after Next's own, and the view waits for it", async () => {
  const nexts = vi.fn(async () => {});
  vi.stubGlobal("_N_E_STYLE_LOAD", nexts);
  await import("../app/(product)/chunk-styles");
  document.head.innerHTML =
    '<link rel="stylesheet" data-precedence="next" href="/first.css"><style id="later"></style>';

  const there = vi.fn();
  const first = load("/_next/static/css/menu.css").then(there);
  void load("/_next/static/css/menu.css");
  await Promise.resolve();
  expect(there).not.toHaveBeenCalled();
  expect(sheets().map((link) => link.getAttribute("href"))).toEqual(["/first.css", "/_next/static/css/menu.css"]);
  expect(document.getElementById("later")?.previousElementSibling).toBe(sheets()[1]);

  sheets()[1]!.dispatchEvent(new Event("load"));
  await first;
  expect(there).toHaveBeenCalledOnce();
  expect(nexts).not.toHaveBeenCalled();
});

it("a stylesheet that keeps failing is asked for four times in its place and then lets the view through", async () => {
  await import("../app/(product)/chunk-styles");
  vi.useFakeTimers();
  try {
    document.head.innerHTML = '<style id="before"></style>';
    const there = vi.fn();
    void load("/_next/static/css/gone.css").then(there);
    document.head.append(document.createElement("title"));
    for (const wait of [300, 1000, 3000]) {
      sheets()[0]!.dispatchEvent(new Event("error"));
      await vi.advanceTimersByTimeAsync(wait);
      expect(sheets()).toHaveLength(1);
      expect(sheets()[0]!.previousElementSibling?.id).toBe("before");
      expect(there).not.toHaveBeenCalled();
    }
    sheets()[0]!.dispatchEvent(new Event("error"));
    await vi.runAllTimersAsync();
    expect(there).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("a stylesheet that broke off with the connection is asked for once the connection is back", async () => {
  await import("../app/(product)/chunk-styles");
  vi.useFakeTimers();
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    void load("/_next/static/css/away.css");
    const first = sheets()[0]!;
    first.dispatchEvent(new Event("error"));
    await vi.advanceTimersByTimeAsync(5000);
    expect(sheets()).toEqual([first]);
    online.mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(sheets()).toHaveLength(1);
    expect(sheets()[0]).not.toBe(first);
  } finally {
    online.mockRestore();
    vi.useRealTimers();
  }
});

it.each([
  ["comes at the second time", 1, true],
  ["keeps failing", 4, false],
])("the app's own stylesheet that %s: the opening ends with it", async (_how, failures, ends) => {
  vi.resetModules();
  await import("../app/(product)/chunk-styles");
  const { productStylesReady } = await import("../app/(product)/product-styles-ready");
  vi.useFakeTimers();
  try {
    const said = vi.fn();
    void productStylesReady().then(said);
    void load("/_next/static/css/product.css");
    for (let failed = 0; failed < failures; failed++) {
      expect(said).not.toHaveBeenCalled();
      sheets()[0]!.dispatchEvent(new Event("error"));
      await vi.advanceTimersByTimeAsync(3000);
    }
    if (ends) {
      Object.defineProperty(sheets()[0], "sheet", { value: {} });
      for (const [name, value] of [["--mailbox-layout-loaded", "1"], ["--font-ui", "x"], ["box-sizing", "border-box"]])
        document.body.style.setProperty(name!, value!);
      sheets()[0]!.dispatchEvent(new Event("load"));
      await vi.runAllTimersAsync();
    }
    expect(said.mock.calls).toEqual([[ends]]);
  } finally {
    document.body.removeAttribute("style");
    vi.useRealTimers();
  }
});

it("a stylesheet the page already has is not linked again, with the deployment's name in its address", async () => {
  vi.stubEnv("NEXT_DEPLOYMENT_ID", "autumn");
  try {
    await import("../app/(product)/chunk-styles");
    document.head.innerHTML =
      '<link rel="stylesheet" data-precedence="next" href="/base.css?dpl=autumn"><link rel="stylesheet" data-precedence="next" href="/later.css?dpl=autumn">';
    Object.defineProperty(sheets()[0], "sheet", { value: {} });
    await load("/base.css");
    expect(sheets().map((link) => link.getAttribute("href"))).toEqual(["/base.css?dpl=autumn", "/later.css?dpl=autumn"]);

    // One that never came is asked for again.
    void load("/later.css");
    expect(sheets()).toHaveLength(3);
  } finally {
    vi.unstubAllEnvs();
  }
});
