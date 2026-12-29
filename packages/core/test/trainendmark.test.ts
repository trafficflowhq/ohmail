import { expect, it } from "vitest";
import { snippetOfText } from "../src/message-preview.js";

it("keeps a capped preview of text well-formed at the cut", () => {
  const prefix = "A".repeat(199);
  expect(snippetOfText(prefix + "🚆")).toBe(prefix + "…");
});

it("keeps a capped preview of a numeric entity well-formed at the cut", () => {
  const prefix = "A".repeat(199);
  expect(snippetOfText("<div>" + prefix + "&#128646;</div>")).toBe(prefix + "…");
});

it("keeps a train whole when the cut lands after it", () => {
  const prefix = "A".repeat(198);
  expect(snippetOfText(prefix + "🚆B")).toBe(prefix + "🚆");
});