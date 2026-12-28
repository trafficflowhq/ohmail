/** @vitest-environment jsdom */
import { afterEach, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { linkedText } from "../../src/text/linked-text.js";

afterEach(cleanup);

const url = "https://meet.example/r";

it("links a star-wrapped URL without the stars and keeps the whole sentence", () => {
  const sentence = "Join *" + url + "*.";
  const view = render(<div>{linkedText(sentence)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(url);
  expect(link.textContent).toBe(url);
  expect(view.container.textContent).toBe(sentence);
});

it("links a tilde-wrapped URL without the tildes and keeps the whole sentence", () => {
  const sentence = "~~" + url + "~~";
  const view = render(<div>{linkedText(sentence)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(url);
  expect(link.textContent).toBe(url);
  expect(view.container.textContent).toBe(sentence);
});

it("keeps an unpaired trailing star in the link", () => {
  const text = url + "*";
  const view = render(<div>{linkedText(text)}</div>);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(text);
  expect(link.textContent).toBe(text);
  expect(view.container.textContent).toBe(text);
});
