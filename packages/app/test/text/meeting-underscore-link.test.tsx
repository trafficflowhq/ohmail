/** @vitest-environment jsdom */
import { afterEach, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { linkedText } from "../../src/text/linked-text.js";

afterEach(cleanup);

const url = "https://meet.example.test/room";

it("links a URL wrapped in single underscores without the marks", () => {
  const sentence = "Join _" + url + "_.";
  const view = render(<div>{linkedText(sentence)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(url);
  expect(link.textContent).toBe(url);
  expect(view.container.textContent).toBe(sentence);
});

it("links a URL wrapped in double underscores without the marks", () => {
  const sentence = "Join __" + url + "__.";
  const view = render(<div>{linkedText(sentence)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(url);
  expect(link.textContent).toBe(url);
  expect(view.container.textContent).toBe(sentence);
});

it("keeps a trailing underscore with the bare URL", () => {
  const text = url + "_";
  const view = render(<div>{linkedText(text)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(text);
  expect(link.textContent).toBe(text);
  expect(view.container.textContent).toBe(text);
});

it("leaves an embedded word ending in an underscore as plain text", () => {
  const text = "x_" + url + "_";
  const view = render(<div>{linkedText(text)}</div>);
  expect(view.queryByRole("link")).toBeNull();
  expect(view.container.textContent).toBe(text);
});
