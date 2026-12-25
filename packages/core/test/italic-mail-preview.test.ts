import { expect, it } from "vitest";
import { snippetOfText } from "../src/message-preview.js";

it("reads the first words of an italic HTML letter", () => {
  expect(snippetOfText("<em>Early</em> train")).toBe("Early train");
  expect(snippetOfText("<i>Late</i>")).toBe("Late");
  expect(snippetOfText("  <em>Soon</em> now")).toBe("Soon now");
  expect(snippetOfText('<EM class="x">Tea &amp; milk</EM>')).toBe("Tea & milk");
});

it("keeps prose that merely begins with an angle bracket", () => {
  for (const text of ["<item>list</item>", "<em> is a tag", "<em> must not end with </i>", "1 < 2"]) {
    expect(snippetOfText(text)).toBe(text);
  }
  expect(snippetOfText("<div>First<br>second</div>")).toBe("First second");
});