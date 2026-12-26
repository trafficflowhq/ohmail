import { expect, it } from "vitest";
import { snippetOfText } from "../src/message-preview.js";

it("reads the words inside table section markup in a text part", () => {
  expect(snippetOfText("<tbody><tr><td>Tea</td></tr></tbody>")).toBe("Tea");
  expect(snippetOfText('<THEAD class="top"><tr><th>Tea &amp; milk</th></tr></THEAD>')).toBe("Tea & milk");
  expect(snippetOfText("<tfoot><tr><td>Total 12</td></tr></tfoot>")).toBe("Total 12");
});

it("keeps prose that merely begins with a section tag", () => {
  expect(snippetOfText("<tbody> is a tag")).toBe("<tbody> is a tag");
});