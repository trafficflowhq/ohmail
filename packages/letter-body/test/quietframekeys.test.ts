/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { holdLetterFocusWatch, selectWholeLetter } from "../src/letter-focus";

/**
 * A letter whose section is inert — covered by a sheet — takes no keys: Tab hands the focus to
 * nobody, copy runs no command and select-all selects nothing. The letter last pressed stays, so
 * the same letter resumes once the sheet leaves.
 */

let release: (() => void) | null = null;
let section: HTMLElement | null = null;
let frame: HTMLIFrameElement | null = null;

function letter(): { focus: ReturnType<typeof vi.fn> } {
  section = document.createElement("section");
  document.body.append(section);
  frame = document.createElement("iframe");
  frame.className = "mb-frame";
  section.append(frame);
  const inner = frame.contentDocument!;
  const link = inner.createElement("a");
  link.id = "a";
  link.href = "#place";
  link.textContent = "Receipt";
  inner.body.append(link);
  const focus = vi.fn();
  frame.focus = focus;
  release = holdLetterFocusWatch(window);
  selectWholeLetter(frame);
  return { focus };
}

function press(key: string, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  window.dispatchEvent(event);
  return event;
}

afterEach(() => {
  release?.();
  release = null;
  section?.remove();
  section = null;
  frame = null;
});

describe("letter shortcuts under a covering sheet", () => {
  it("takes neither Tab nor Ctrl+C while the letter stands in an inert section", () => {
    const { focus } = letter();
    const original = document.execCommand;
    const exec = vi.fn(() => true);
    document.execCommand = exec;
    try {
      section!.setAttribute("inert", "");
      const tab = press("Tab", {});
      expect(focus, "the covered letter took the focus on Tab").not.toHaveBeenCalled();
      expect(tab.defaultPrevented, "the covered letter cancelled Tab").toBe(false);
      const copy = press("c", { ctrlKey: true });
      expect(exec, "the covered letter ran copy").not.toHaveBeenCalled();
      expect(copy.defaultPrevented, "the covered letter cancelled Ctrl+C").toBe(false);
    } finally {
      document.execCommand = original;
    }
  });

  it("selects nothing under the sheet and the whole letter once it leaves", () => {
    letter();
    const inner = frame!.contentDocument!;
    inner.getSelection()?.removeAllRanges();
    section!.setAttribute("inert", "");
    const held = press("a", { ctrlKey: true });
    expect(held.defaultPrevented, "the covered letter cancelled Ctrl+A").toBe(false);
    expect(inner.getSelection()?.toString(), "the covered letter selected again").toBe("");
    section!.removeAttribute("inert");
    const resumed = press("a", { ctrlKey: true });
    expect(resumed.defaultPrevented).toBe(true);
    expect(inner.getSelection()?.toString()).toBe("Receipt");
  });
});