/** @vitest-environment jsdom */
import { afterEach, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { linkedText } from "../../src/text/linked-text.js";

afterEach(cleanup);

const url = "https://meet.example.test/r";
const straightQuote = String.fromCharCode(34);
const tick = String.fromCharCode(96);

it("links the bold url inside straight double quotes", () => {
  const sentence = straightQuote + "**" + url + "**" + straightQuote + ".";
  const view = render(<div>{linkedText(sentence)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(url);
  expect(link.textContent).toBe(url);
  expect(view.container.textContent).toBe(sentence);
});

it("links the code url inside straight double quotes", () => {
  const sentence = straightQuote + tick + url + tick + straightQuote;
  const view = render(<div>{linkedText(sentence)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(url);
  expect(link.textContent).toBe(url);
  expect(view.container.textContent).toBe(sentence);
});

it("keeps a trailing tick when a plain letter precedes the marks", () => {
  const text = "x" + tick + url + tick;
  const view = render(<div>{linkedText(text)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(url + "%60");
  expect(link.textContent).toBe(url + tick);
  expect(view.container.textContent).toBe(text);
});
