// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { chordMatches } from "@ohmail/app-logic/keys/keymap";
import { armTips } from "@ohmail/ui/base";
import { copyVerb } from "../../src/calendar/copy-keys.js";

/**
 * A PASSWORD MANAGER, OR THE BROWSER'S OWN AUTOFILL, REPORTS A KEY PRESS THAT NAMES NO KEY. No listener of the page may
 * throw over it: the error reached nobody, and stood in the reports beside the real ones.
 */
const nameless = (bits: Partial<KeyboardEvent> = {}): KeyboardEvent =>
  Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), {
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...bits,
  }) as unknown as KeyboardEvent;

const disarm: Array<() => void> = [];
afterEach(() => {
  for (const off of disarm.splice(0)) off();
});

describe("a key press that names no key", () => {
  it("throws in no listener of the page", () => {
    disarm.push(armTips(window));
    const thrown = vi.fn((event: ErrorEvent) => event.preventDefault());
    window.addEventListener("error", thrown);
    disarm.push(() => window.removeEventListener("error", thrown));
    document.body.append(document.createElement("input"));
    document.querySelector("input")!.dispatchEvent(nameless());
    document.body.dispatchEvent(nameless({ ctrlKey: true }));
    expect(thrown).not.toHaveBeenCalled();
  });

  it("is no shortcut and no copy", () => {
    for (const chord of ["e", "?", "shift+o", "Enter"])
      expect(chordMatches(chord, nameless()), chord).toBe(false);
    expect(chordMatches("mod+k", nameless({ ctrlKey: true }))).toBe(false);
    expect(copyVerb(nameless({ ctrlKey: true, metaKey: false }))).toBeUndefined();
  });
});
