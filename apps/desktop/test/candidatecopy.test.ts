/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { shutEnginePageMenu } from "../src/engine-menu.js";

/* A cancelable bubbling Ctrl+C, optionally marked as a key of a character being composed. */
function pressCopy(el: Element, extra: KeyboardEventInit = {}): boolean {
  return el.dispatchEvent(
    new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true, cancelable: true, ...extra }),
  );
}

describe("Copy while a candidate is being composed", () => {
  it("leaves the input method alone for isComposing and for the reserved key code", () => {
    const shut = shutEnginePageMenu(document, () => {});
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();
    try {
      expect(pressCopy(button, { isComposing: true })).toBe(true);
      expect(pressCopy(button, { keyCode: 229 })).toBe(true);
    } finally {
      button.remove();
      shut();
    }
  });

  it("still stops an empty Copy when the key is neither a composing key", () => {
    const shut = shutEnginePageMenu(document, () => {});
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();
    try {
      expect(pressCopy(button)).toBe(false);
    } finally {
      button.remove();
      shut();
    }
  });
});