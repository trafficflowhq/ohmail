/** @vitest-environment jsdom */
import { afterEach, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { linkedText } from "../../src/text/linked-text.js";

afterEach(cleanup);

const url = "https://meet.example.test/r";

it("links a URL wrapped in single backticks without the mark", () => {
  const sentence = "Join `" + url + "`.";
  const view = render(<div>{linkedText(sentence)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(url);
  expect(link.textContent).toBe(url);
  expect(view.container.textContent).toBe(sentence);
});

it("links a URL wrapped in bold markers without the stars", () => {
  const sentence = "**" + url + "**";
  const view = render(<div>{linkedText(sentence)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(url);
  expect(link.textContent).toBe(url);
  expect(view.container.textContent).toBe(sentence);
});

it("keeps trailing stars with no bold opener before the URL", () => {
  const text = url + "**";
  const view = render(<div>{linkedText(text)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(text);
  expect(link.textContent).toBe(text);
  expect(view.container.textContent).toBe(text);
});
