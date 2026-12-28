/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageHead } from "../../src/mail/Reading/MessageHead.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** A folded head of two people whose room the observer sees, with only the second name clipped. */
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
  let width = 100;
  const view = render(
    <MessageHead
      sender={{ name: "Sender", address: "" }}
      stamp={{ when: "", full: false, title: "Full dates" }}
      to={[{ word: "to", people: [{ name: "Jo" }, { name: "Kim" }] }]}
      details={{
        label: "Details",
        open: false,
        max: 2,
        lines: [],
        onToggle: vi.fn(),
        more: () => ({ text: "+1", name: "One more" }),
      }}
    />,
  );
  const line = view.container.querySelector<HTMLElement>(".oh-messagehead-to")!;
  Object.defineProperty(line, "clientWidth", { get: () => width });
  const kim = screen.getByRole("button", { name: "Kim" });
  Object.defineProperty(kim, "clientWidth", { value: 40 });
  Object.defineProperty(kim, "scrollWidth", { value: 80 });
  const fire = () => act(() => observers.forEach((fit) => fit()));
  return {
    fire,
    widen: () => {
      width = 400;
      fire();
    },
  };
}

describe("a widened recipient line keeps the keyboard place", () => {
  it("moves focus to the newly shown name when the widening takes away the focused disclosure", () => {
    const { fire, widen } = folded();
    fire();
    screen.getByRole("button", { name: "One more" }).focus();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "One more" }));
    widen();
    expect(screen.queryByRole("button", { name: "One more" }), "the disclosure was not removed").toBeNull();
    expect(document.activeElement, "the widened line left the keyboard on the body").toBe(
      screen.getByRole("button", { name: "Kim" }),
    );
  });

  it("keeps a shown name focused when the widening brings the others back", () => {
    const { fire, widen } = folded();
    const jo = screen.getByRole("button", { name: "Jo" });
    jo.focus();
    fire();
    widen();
    expect(screen.queryByRole("button", { name: "One more" })).toBeNull();
    expect(document.activeElement).toBe(jo);
  });
});
