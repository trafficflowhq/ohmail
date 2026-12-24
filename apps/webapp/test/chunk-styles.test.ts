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

it("a stylesheet that does not come lets the view through", async () => {
  await import("../app/(product)/chunk-styles");
  const gone = load("/_next/static/css/gone.css");
  sheets().at(-1)!.dispatchEvent(new Event("error"));
  await expect(gone).resolves.toBeUndefined();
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
