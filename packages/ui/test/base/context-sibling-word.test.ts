/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { keepsNativeMenuOnPress, noteContextPress } from "../../src/base/index.js";

function selectAllChildren(element: HTMLElement): void {
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  const range = document.createRange();
  range.selectNodeContents(element);
  selection.addRange(range);
}

function surfaceWithWords(): {
  surface: HTMLDivElement;
  subject: HTMLSpanElement;
  sender: HTMLSpanElement;
} {
  const surface = document.createElement("div");
  const subject = document.createElement("span");
  subject.textContent = "subject";
  const sender = document.createElement("span");
  sender.textContent = "sender";
  surface.append(subject, sender);
  document.body.append(surface);
  return { surface, subject, sender };
}

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

describe("context press after the browser selects a different word", () => {
  it("opens the app's menu when the browser picks the sender while the subject was selected", () => {
    const { surface, subject, sender } = surfaceWithWords();
    selectAllChildren(subject);
    noteContextPress({ currentTarget: surface, button: 2, ctrlKey: false, target: sender });
    // What WebKit does between the press and the context menu event.
    selectAllChildren(sender);
    expect(keepsNativeMenuOnPress({ target: sender, currentTarget: surface })).toBe(false);
    expect(window.getSelection()?.isCollapsed).toBe(true);
  });

  it("keeps the native menu for text the person selected before the press", () => {
    const { surface, sender } = surfaceWithWords();
    selectAllChildren(sender);
    noteContextPress({ currentTarget: surface, button: 2, ctrlKey: false, target: sender });
    expect(keepsNativeMenuOnPress({ target: sender, currentTarget: surface })).toBe(true);
    expect(window.getSelection()?.toString()).toBe("sender");
  });
});
