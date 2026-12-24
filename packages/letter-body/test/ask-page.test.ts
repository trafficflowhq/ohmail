/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { design } from "@ohmail/tokens/design";
import { askPage, linkWarningFrom, linkWarningHref, useAskPage } from "../src/link-ask";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const act = (React as unknown as { act: (cb: () => Promise<void>) => Promise<void> }).act;

/**
 * THE ASK PAGE AS DRAWN: a card that names where the link goes, the address as text, and one button that holds the
 * one link there, its arrow drawn in place. The page asks for no file: no picture, no sheet, no typeface, no
 * address in its styles.
 */
const COPY = {
  lang: "en",
  title: "Open this link?",
  elsewhere: "The text of this link names a different site.",
  goes: (host: string) => `It goes to ${host}.`,
  open: (host: string) => `Open ${host}`,
  stay: "To stay, close this tab.",
};
const page = (url: string) => new DOMParser().parseFromString(askPage(url, COPY), "text/html");

describe("the ask page", () => {
  it("its one button carries an arrow drawn in place, and its name is where it opens", () => {
    const doc = page("https://klick.versandbote.example/t/8f2c61a0?o=5521");
    const button = doc.querySelector("a")!;
    expect(button.querySelector("svg path")?.getAttribute("d")).toBeTruthy();
    expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(button.textContent).toBe("Open klick.versandbote.example");
  });

  it("asks for no file: no picture, no sheet but its own, no address or typeface in its styles", () => {
    const doc = page("https://evil.example/x?a=1");
    expect(doc.querySelectorAll("img, script, iframe, object, embed")).toHaveLength(0);
    expect([...doc.querySelectorAll("link")].map((l) => l.getAttribute("href"))).toEqual(["data:,"]);
    const css = [...doc.querySelectorAll("style")].map((s) => s.textContent).join("\n");
    expect(css).not.toMatch(/url\(|@import|@font-face/);
  });
});

describe("the ask page's colours", () => {
  /** The page's own sheet applied to this document, and what it paints `selector` in. */
  function painted(selector: string): CSSStyleDeclaration {
    const doc = page("https://klick.versandbote.example/t/8f2c61a0?o=5521");
    document.head.innerHTML = doc.head.innerHTML;
    document.body.innerHTML = doc.body.innerHTML;
    return getComputedStyle(document.querySelector(selector)!);
  }

  it("stand on the design's paper face: its ground behind, a sheet for the card, the solid button", () => {
    const paper = design.faces.paper.light;
    const rgb = (hex: string) =>
      `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
    expect(painted("body").backgroundColor).toBe(rgb(paper.ground));
    expect(painted("main").backgroundColor).toBe(rgb(paper.sheet));
    expect(painted("a").backgroundColor).toBe(rgb(paper.solid));
    expect(painted("a").color).toBe(rgb(paper["on-solid"]));
  });
});

describe("the hook a prose link asks through", () => {
  /** The anchor a prose link becomes, asking through the hook exactly as `AskedLink` does. */
  function AskAnchor({ url, hosted }: { url: string; hosted?: (url: string) => string }): React.ReactElement {
    const href = useAskPage(url, (at: string) => askPage(at, COPY), hosted);
    return React.createElement("a", { href: href ?? undefined }, url);
  }

  async function mount(element: React.ReactElement): Promise<{ host: HTMLElement; close: () => Promise<void> }> {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => { root.render(element); });
    return {
      host,
      close: async () => { await act(async () => { root.unmount(); }); host.remove(); },
    };
  }

  const hosted = (url: string) => linkWarningHref("/link-warning", url, "en");

  it("answers the hosted route on the very first render, and its fragment carries the address", async () => {
    const { host, close } = await mount(React.createElement(AskAnchor, { url: "https://accounts.example.net/login", hosted }));
    try {
      const href = host.querySelector("a")!.getAttribute("href");
      expect(href?.startsWith("/link-warning#"), `the anchor leads nowhere: ${href}`).toBe(true);
      expect(linkWarningFrom(href!.slice(href!.indexOf("#"))).url).toBe("https://accounts.example.net/login");
    } finally {
      await close();
    }
  });

  it("keeps no href for an address that is not http(s), though an object URL could be made", async () => {
    const made: string[] = [];
    const urlStatics = URL as unknown as Record<string, unknown>;
    const had = { create: urlStatics.createObjectURL, revoke: urlStatics.revokeObjectURL };
    urlStatics.createObjectURL = (blob: Blob): string => { made.push(blob.type); return `blob:https://app.example.test/${made.length}`; };
    urlStatics.revokeObjectURL = () => {};
    const bare = await mount(React.createElement(AskAnchor, { url: "javascript:alert(1)" }));
    const warned = await mount(React.createElement(AskAnchor, { url: "javascript:alert(1)", hosted }));
    const control = await mount(React.createElement(AskAnchor, { url: "https://accounts.example.net/login" }));
    try {
      expect(bare.host.querySelector("a")!.hasAttribute("href")).toBe(false);
      expect(warned.host.querySelector("a")!.hasAttribute("href")).toBe(false);
      // The control proves the null above is the address's doing, not a missing object-URL API.
      expect(control.host.querySelector("a")!.getAttribute("href")).toMatch(/^blob:/);
      expect(made).toEqual(["text/html;charset=utf-8"]);
    } finally {
      // Unmount before the stubs go: the held page is released with the last holder.
      await bare.close();
      await warned.close();
      await control.close();
      urlStatics.createObjectURL = had.create;
      urlStatics.revokeObjectURL = had.revoke;
    }
  });
});
