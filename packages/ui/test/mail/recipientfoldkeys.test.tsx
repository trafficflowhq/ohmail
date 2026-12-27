/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageHead } from "../../src/mail/index.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** A folded head of two people whose room the observer sees, with the second name cut off. */
function folded() {
  const observers: Array<() => void> = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(fit: () => void) {
        observers.push(fit);
      }
      observe() {}
      disconnect() {}
    },
  );
  const view = render(
    <MessageHead
      sender={{ name: "Sender", address: "sender@lichtgrat.example" }}
      stamp={{ when: "", full: false, title: "Full dates" }}
      to={[{ word: "to", people: [{ name: "Jo" }, { name: "Kim" }] }]}
      details={{
        label: "Details",
        open: false,
        name: "Recipients",
        max: 2,
        lines: [],
        onToggle: vi.fn(),
        more: () => ({ text: "+1", name: "One more" }),
      }}
    />,
  );
  const line = view.container.querySelector<HTMLElement>(".oh-messagehead-to")!;
  const second = screen.getByRole("button", { name: "Kim" });
  Object.defineProperty(line, "clientWidth", { value: 100 });
  Object.defineProperty(second, "clientWidth", { value: 40 });
  Object.defineProperty(second, "scrollWidth", { value: 80 });
  return {
    second,
    narrow: () => act(() => observers.forEach((fit) => fit())),
  };
}

describe("folded recipients keep the keyboard place", () => {
  it("moves focus to the disclosure that stands when the narrowed line hides the focused name", () => {
    const { second, narrow } = folded();
    second.focus();
    expect(document.activeElement).toBe(second);
    narrow();
    expect(screen.queryByRole("button", { name: "Kim" }), "the cut name was not removed").toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "One more" }));
  });

  it("leaves focus on a name that still stands when the other one is hidden", () => {
    const { second, narrow } = folded();
    const first = screen.getByRole("button", { name: "Jo" });
    first.focus();
    narrow();
    expect(screen.queryByRole("button", { name: "Kim" })).toBeNull();
    expect(document.activeElement).toBe(first);
  });
});
