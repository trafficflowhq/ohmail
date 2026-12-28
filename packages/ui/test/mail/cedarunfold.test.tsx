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

const tree = (incomplete: boolean) => (
  <Message
    head={<p>Sender</p>}
    subject="News"
    clip={{ open: false, word: "Expand", pending: false, incomplete }}
  >
    {incomplete ? (
      <>
        <p>Failed</p>
        <div className="oh-message-body">snippet</div>
      </>
    ) : (
      <div className="oh-message-body">Full</div>
    )}
  </Message>
);

describe("when a full news letter replaces a failed preview", () => {
  it("keeps Expand and observes the new body when the whole letter arrives", () => {
    const { rerender } = render(tree(true));
    expect(screen.getByRole("button", { name: "Expand" })).toBeTruthy();

    bodyHeight = 620;
    rerender(tree(false));
    const body = document.querySelector(".oh-message-body");
    expect(screen.getByRole("button", { name: "Expand" })).toBeTruthy();
    expect(document.querySelector(".oh-message-clip")?.hasAttribute("data-fits")).toBe(false);
    expect(body).toBeTruthy();
    expect(seen.some((entry) => entry.target === body)).toBe(true);
  });

  it("drops Expand once the replaced body is back inside the box", () => {
    const { rerender } = render(tree(true));
    bodyHeight = 620;
    rerender(tree(false));

    bodyHeight = 300;
    notifyBody();
    expect(screen.queryByRole("button", { name: "Expand" })).toBeNull();
    expect(document.querySelector(".oh-message-clip")?.hasAttribute("data-fits")).toBe(true);
  });
});
