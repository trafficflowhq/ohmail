import { describe, it, expect } from "vitest";
import { referencesCid } from "../src/mime.js";

/**
 * A web link can mention a content id inside its URL (a query or path segment); the id is then a
 * tail of that URL, not a reference to a part, and must not promote a real file to inline.
 */
describe("a web link that mentions the id inside a parameter", () => {
  it("does not count a cid: tail inside a URL query or path", () => {
    expect(referencesCid('<a href="https://files.invalid/?ref=cid:logo">', "logo")).toBe(false);
    expect(referencesCid('<a href="https://files.invalid/x_cid:logo">', "logo")).toBe(false);
  });

  it("still finds a real reference beside such a link", () => {
    expect(referencesCid('<a href="https://files.invalid/?ref=cid:logo"><img src=cid:logo>', "logo")).toBe(true);
  });

  it("takes an opening quote written as an entity only with its ampersand", () => {
    expect(referencesCid('<a href="https://files.invalid/quot;cid:logo">', "logo")).toBe(false);
    expect(referencesCid('<div style="background:url(&quot;cid:logo&quot;)">', "logo")).toBe(true);
    expect(referencesCid('<div style="background:url(&#x22;cid:logo&#x22;)">', "logo")).toBe(true);
  });

  it("takes any whitespace around an unquoted assignment", () => {
    expect(referencesCid("<img src\n=cid:logo>", "logo")).toBe(true);
    expect(referencesCid("<img src\t=\tcid:logo>", "logo")).toBe(true);
  });
});