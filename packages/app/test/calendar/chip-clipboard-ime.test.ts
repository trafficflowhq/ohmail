// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { modGlyph } from "@ohmail/app-logic/keys";
import { copyVerb } from "../../src/calendar/copy-keys.js";

/**
 * The chip's shortcut path calls copyVerb directly, outside the global key dispatcher. An IME
 * still composing on Linux reports Ctrl+C with keyCode 229 and isComposing already false, so the
 * isComposing guard alone let it through and the composing copy replaced the remembered appointment.
 */
const composingCopy = (): KeyboardEvent => {
  const mac = modGlyph() === "⌘";
  return new KeyboardEvent("keydown", {
    key: "c",
    isComposing: false,
    altKey: false,
    shiftKey: false,
    metaKey: mac,
    ctrlKey: !mac,
    cancelable: true,
  });
};

const withKeyCode = (keyCode: number): KeyboardEvent => {
  const event = composingCopy();
  Object.defineProperty(event, "keyCode", { value: keyCode });
  return event;
};

describe("a composing copy chip shortcut", () => {
  it("leaves the remembered appointment alone when the IME reports keyCode 229", () => {
    expect(copyVerb(withKeyCode(229))).toBeUndefined();
  });

  it("still reads the plain Ctrl+C as copy", () => {
    expect(copyVerb(withKeyCode(67))).toBe("copy");
  });
});
