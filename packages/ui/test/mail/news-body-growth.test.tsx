/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Message } from "../../src/mail/index.js";

// The body's height the test moves, and every observation the ResizeObserver stub holds.
let bodyHeight = 300;
let seen: { target: Element; fire: () => void }[] = [];

class StubResizeObserver {
  private readonly callback: () => void;
  private readonly mine: { target: Element; fire: () => void }[] = [];

  constructor(callback: () => void) {
    this.callback = callback;
  }

  observe(target: Element) {
    const entry = { target, fire: () => this.callback() };
    this.mine.push(entry);
    seen.push(entry);
  }

  disconnect() {
    for (const entry of this.mine) {
      const at = seen.indexOf(entry);
      if (at !== -1) seen.splice(at, 1);
    }
  }
}

beforeEach(() => {
  bodyHeight = 300;
  seen = [];
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(300);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => bodyHeight);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  cleanup();
});

const notifyBody = () => {
  act(() => {
    for (const entry of [...seen]) {
      if (entry.target.matches(".oh-message-body")) entry.fire();
    }
  });
};

describe("when a late picture grows the body of a folded letter", () => {
  it("Expand returns while the body grows past the cap and leaves when the text is whole again", () => {
    render(
      <Message head={<p>Sender</p>} subject="News" clip={{ open: false, word: "Expand", onPress: vi.fn() }}>
        A short note.
      </Message>,
    );
    expect(screen.queryByRole("button", { name: "Expand" })).toBeNull();

    bodyHeight = 620;
    notifyBody();
    expect(screen.getByRole("button", { name: "Expand" })).toBeTruthy();
    expect(document.querySelector(".oh-message-clip")?.hasAttribute("data-fits")).toBe(false);

    bodyHeight = 300;
    notifyBody();
    expect(screen.queryByRole("button", { name: "Expand" })).toBeNull();
  });
});
