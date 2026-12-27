import { expect, it } from "vitest";
import { snippetOfText } from "../src/message-preview.js";

it("reads the words of list, table and inline fragments", () => {
  expect(snippetOfText("<li>Tea &amp; milk</li>")).toBe("Tea & milk");
  expect(snippetOfText("<th>Total &amp; tax</th>")).toBe("Total & tax");
  expect(snippetOfText("<DL><dt>Order</dt><dd>42</dd></DL>")).toBe("Order 42");
  expect(snippetOfText("<u>Deadline</u> today")).toBe("Deadline today");
});

it("keeps prose that names a fragment tag without its pair", () => {
  expect(snippetOfText("<item>list</item>")).toBe("<item>list</item>");
  expect(snippetOfText("<li> is a tag")).toBe("<li> is a tag");
});
it("looks for a closing tag once, however long the letter without one", () => {
  const from = performance.now();
  snippetOfText("<li>" + "a".repeat(400_000));
  expect(performance.now() - from).toBeLessThan(1_000);
});
