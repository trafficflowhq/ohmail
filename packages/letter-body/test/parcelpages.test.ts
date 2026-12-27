/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BodyText } from "../src/BodyText";

afterEach(cleanup);

/** Renders the text with the replace spy armed; counts only calls whose receiver is exactly that text. */
function renderCountingReplaces(text: string): { container: HTMLElement; calls: number } {
  const spy = vi.spyOn(String.prototype, "replace");
  let screen: ReturnType<typeof render>;
  let calls = 0;
  try {
    screen = render(createElement(BodyText, { text }));
    calls = spy.mock.contexts.filter((context) => context === text).length;
  } finally {
    spy.mockRestore();
  }
  return { container: screen.container, calls };
}

describe("opening a long plain report without preparing every page for quotes", () => {
  it("pages an oversized body without replacing the whole text first", () => {
    const text = "a".repeat(524_289) + "\r\ntail";
    const { container, calls } = renderCountingReplaces(text);
    expect(calls).toBe(0);
    expect(container.querySelector(".msg-page")).not.toBeNull();
    expect(container.querySelector("button.msg-page-more")).not.toBeNull();
  });

  it("still shows both words of a small body with line breaks and no More button", () => {
    const { container } = renderCountingReplaces("Hello\r\nWorld");
    expect(container.textContent).toContain("Hello");
    expect(container.textContent).toContain("World");
    expect(container.querySelector("button.msg-page-more")).toBeNull();
  });
});