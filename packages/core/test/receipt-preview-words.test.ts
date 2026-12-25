import { expect, it } from "vitest";
import { snippetOfText } from "../src/message-preview.js";

it("reads the words of a preformatted receipt in the message list", () => {
  expect(snippetOfText("<pre>Invoice 22<br>Total 40</pre>")).toBe("Invoice 22 Total 40");
  expect(snippetOfText("<PRE class=mail>OK</PRE>")).toBe("OK");
});

it("keeps prose that merely begins with a lone angle bracket", () => {
  expect(snippetOfText("<pre> is a tag")).toBe("<pre> is a tag");
});