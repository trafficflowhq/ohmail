/** @vitest-environment jsdom */
import { expect, it } from "vitest";
import { render } from "@testing-library/react";
import { linkedText } from "../../src/text/linked-text.js";

it("links saved-URI lines indented with spaces or a tab", () => {
  const first = "https://example.invalid/first";
  const second = "https://example.invalid/second";
  const text = `  ${first}\r\n\t${second}`;
  const view = render(<pre>{linkedText(text, true)}</pre>);
  try {
    const links = view.container.querySelectorAll("a");
    expect(links.length).toBe(2);
    expect([...links].map((link) => link.getAttribute("href"))).toEqual([first, second]);
    expect([...links].map((link) => link.textContent)).toEqual([first, second]);
    expect(view.container.textContent).toBe(text);
  } finally {
    view.unmount();
  }
});

it("leaves comments, prose and data URIs plain and keeps a trailing period", () => {
  const plain =
    "# https://example.invalid/comment\r\nsee https://example.invalid/prose\r\ndata:text/plain,hello";
  const view = render(<pre>{linkedText(plain, true)}</pre>);
  try {
    expect(view.container.querySelectorAll("a").length).toBe(0);
    expect(view.container.textContent).toBe(plain);
  } finally {
    view.unmount();
  }

  const dotted = "https://example.invalid/last.";
  const dottedView = render(<pre>{linkedText(dotted, true)}</pre>);
  try {
    const link = dottedView.container.querySelector("a");
    expect(link?.textContent).toBe(dotted);
    expect(link?.getAttribute("href")).toBe(dotted);
    expect(dottedView.container.textContent).toBe(dotted);
  } finally {
    dottedView.unmount();
  }
});
