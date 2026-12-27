/** @vitest-environment jsdom */
import { afterEach, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { linkedText } from "../../src/text/linked-text.js";

afterEach(cleanup);

const url = "https://meet.example.test/r";

it("links the url when bold sits inside opening parentheses", () => {
  const sentence = "Join (**" + url + "**).";
  const view = render(<div>{linkedText(sentence)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(url);
  expect(link.textContent).toBe(url);
  expect(view.container.textContent).toBe(sentence);
});

it("links the url when code sits inside opening brackets", () => {
  const sentence = "[`" + url + "`]";
  const view = render(<div>{linkedText(sentence)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(url);
  expect(link.textContent).toBe(url);
  expect(view.container.textContent).toBe(sentence);
});

it("keeps trailing stars when no opening punctuation precedes them", () => {
  const text = "x**" + url + "**";
  const view = render(<div>{linkedText(text)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(url + "**");
  expect(link.textContent).toBe(url + "**");
  expect(view.container.textContent).toBe(text);
});
