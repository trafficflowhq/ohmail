/** @vitest-environment jsdom */
import { afterEach, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { linkedText } from "../../src/text/linked-text.js";

afterEach(cleanup);

const url = "https://meet.example.test/r";

it("links the bold url inside German quotation marks", () => {
  const sentence = "„**" + url + "**“.";
  const view = render(<div>{linkedText(sentence)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(url);
  expect(link.textContent).toBe(url);
  expect(view.container.textContent).toBe(sentence);
});

it("links the code url inside English quotation marks", () => {
  const sentence = "“" + String.fromCharCode(96) + url + String.fromCharCode(96) + "”";
  const view = render(<div>{linkedText(sentence)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(url);
  expect(link.textContent).toBe(url);
  expect(view.container.textContent).toBe(sentence);
});

it("keeps trailing stars when plain letters precede the marks", () => {
  const text = "x**" + url + "**";
  const view = render(<div>{linkedText(text)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(url + "**");
  expect(link.textContent).toBe(url + "**");
  expect(view.container.textContent).toBe(text);
});
