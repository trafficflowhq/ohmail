/** @vitest-environment jsdom */
import { afterEach, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { linkedText } from "../../src/text/linked-text.js";

afterEach(cleanup);

const url = "https://meet.example.test/r";

it("links the url when bold opens and code closes around it", () => {
  const opener = "**`";
  const closer = opener.split("").reverse().join("");
  const sentence = "Join " + opener + url + closer + ".";
  const view = render(<div>{linkedText(sentence)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(url);
  expect(link.textContent).toBe(url);
  expect(view.container.textContent).toBe(sentence);
});

it("links the url when code opens and bold closes around it", () => {
  const opener = "`**";
  const closer = opener.split("").reverse().join("");
  const sentence = "Join " + opener + url + closer + ".";
  const view = render(<div>{linkedText(sentence)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(url);
  expect(link.textContent).toBe(url);
  expect(view.container.textContent).toBe(sentence);
});

it("keeps trailing stars with no opener before the url", () => {
  const text = url + "**";
  const view = render(<div>{linkedText(text)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(text);
  expect(link.textContent).toBe(text);
  expect(view.container.textContent).toBe(text);
});
