/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { shutEnginePageMenu } from "../src/engine-menu.js";

/* A cancelable bubbling Ctrl+C from the element. The return says whether anyone prevented the copy. */
function pressCopy(el: Element): boolean {
  return el.dispatchEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true, cancelable: true }));
}

describe("Copy of the open meeting", () => {
  it("lets the page's own key handler answer first, then still stops an empty Copy", () => {
    const shut = shutEnginePageMenu(document, () => {});
    /* Like the app's key registry: a document listener that records an uncanceled Ctrl+C and cancels it. */
    const copies: KeyboardEvent[] = [];
    const registry = (event: Event): void => {
      if (event.defaultPrevented) return;
      const key = event as KeyboardEvent;
      if (key.ctrlKey && key.key.toLowerCase() === "c") {
        copies.push(key);
        key.preventDefault();
      }
    };
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();
    document.addEventListener("keydown", registry);
    try {
      expect(pressCopy(button)).toBe(false);
      expect(copies.length).toBe(1);
    } finally {
      document.removeEventListener("keydown", registry);
      button.remove();
      shut();
    }
  });

  it("keeps stopping an empty Copy with no document listener, and stops altogether after the disposer", () => {
    const shut = shutEnginePageMenu(document, () => {});
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();
    try {
      expect(pressCopy(button)).toBe(false);
      shut();
      expect(pressCopy(button)).toBe(true);
    } finally {
      button.remove();
      shut();
    }
  });
});