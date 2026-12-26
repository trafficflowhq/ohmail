import { expect, it } from "vitest";
import { snippetOfText } from "../src/message-preview.js";

it("keeps a divider inside words and a link path as written", () => {
  expect(snippetOfText("Order A-----42 shipped")).toBe("Order A-----42 shipped");
  expect(snippetOfText("Track https://example.invalid/a_____b now")).toBe(
    "Track https://example.invalid/a_____b now",
  );
});

it("still skips a standalone separator row of symbols", () => {
  expect(snippetOfText("=====\nOrder 42")).toBe("Order 42");
});