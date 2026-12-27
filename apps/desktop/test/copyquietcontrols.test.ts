/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { shutEnginePageMenu } from "../src/engine-menu.js";

/*
 * A cancelable bubbling Ctrl+C from the element. The return says whether the app prevented the copy:
 * false means the engine's empty Copy was stopped, true means the system keeps its clipboard.
 */
function pressCopy(el: Element): boolean {
  return el.dispatchEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true, cancelable: true }));
}

describe("Copy on controls that hold no text", () => {
  it("stops an empty Copy on checkbox, radio and range", () => {
    const shut = shutEnginePageMenu(document, () => {});
    try {
      for (const type of ["checkbox", "radio", "range"]) {
        const input = document.createElement("input");
        input.type = type;
        document.body.append(input);
        input.focus();
        expect(input.selectionStart, type).toBeNull();
        expect(pressCopy(input), type).toBe(false);
        input.remove();
      }
    } finally {
      shut();
    }
  });

  it("leaves Copy to the engine for the selection in an email field", () => {
    const shut = shutEnginePageMenu(document, () => {});
    try {
      const input = document.createElement("input");
      input.type = "email";
      input.value = "someone@example.test";
      document.body.append(input);
      input.focus();
      input.select();
      expect(input.selectionStart).toBeNull();
      expect(pressCopy(input)).toBe(true);
      input.remove();
    } finally {
      shut();
    }
  });
});