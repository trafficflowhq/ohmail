import { describe, expect, it } from "vitest";

import { snippetOfText } from "../src/message-preview.js";

describe("snippet of a blank document with a readable alternative", () => {
  it("shows the readable words of an empty body", () => {
    expect(snippetOfText("<html><body><br></body></html>", "<p>Tea &amp; milk</p>")).toBe("Tea & milk");
  });

  it("shows the readable words when the head alone filled the preview", () => {
    expect(snippetOfText("<!doctype html><html><head><title>News</title></head></html>", "<p>Tea &amp; milk</p>")).toBe(
      "Tea & milk",
    );
  });

  it("keeps the plain first argument when it already has words", () => {
    expect(snippetOfText("Plain", "<p>Tea &amp; milk</p>")).toBe("Plain");
  });
});