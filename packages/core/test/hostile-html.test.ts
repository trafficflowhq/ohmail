import { describe, it, expect } from "vitest";
import { htmlWords, htmlToPlainText, HTML_WORDS_MAX } from "../src/html-text.js";

/**
 * A hostile html part, exactly as many characters as the words reader is willing to read,
 * through the two readers that touch a stranger's bytes: `htmlWords` (the list's preview and
 * Search) and `htmlToPlainText` (the quoted text of a reply). Each input must come out of a
 * reader without throwing and within a second; the words answer must stay within
 * HTML_WORDS_MAX. Every run is timed; anything over the budget is collected in {@link slow}
 * with its milliseconds and the last case expects the list to be empty.
 */

/** The reader's own cap, in characters — the size every input below is padded to. */
const READ_MAX = 262_144;

/** The budget one input may spend in one reader, in milliseconds. */
const BUDGET_MS = 1000;

const slow: string[] = [];

function pad(head: string, tail: string): string {
  return (head + tail.repeat(Math.ceil(READ_MAX / tail.length))).slice(0, READ_MAX);
}

function measure(name: string, run: () => void): number {
  const start = performance.now();
  let ms = 0;
  try {
    run();
  } finally {
    ms = performance.now() - start;
    if (ms >= BUDGET_MS) slow.push(`${name} took ${Math.round(ms)} ms`);
  }
  return ms;
}

const inputs: Array<[string, string]> = [
  ["an open angle bracket repeated", "<".repeat(READ_MAX)],
  ["an open comment then dashes repeated", pad("<!--", "-")],
  ["an open comment repeated", pad("", "<!--")],
  ["an open anchor with a repeated attribute", pad('<a ', 'x="')],
  ["a div opened and never closed, repeated", pad("", "<div>")],
  ["a closing div repeated", pad("", "</div>")],
  ["an open paragraph then spaces", pad("<p", " ")],
  ["an ampersand repeated", "&".repeat(READ_MAX)],
  ["a numeric reference of nines", pad("&#", "9")],
  ["a broken entity repeated without the semicolon", pad("", "&amp")],
  ["an open style then filler repeated", pad("<style>", "a{}")],
  ["an open script then filler repeated", pad("<script>", "a{}")],
  ["a table cell opened and closed, repeated", pad("", "<td>")],
  ["one word with no space", "x".repeat(READ_MAX)],
  ["a line break repeated", pad("", "<br>")],
  ["an anchor whose href never ends", pad('<a href="', "x")],
  ["a CDATA opener repeated", pad("", "<![CDATA[")],
  ["two thousand deep quote, opened then closed", "<blockquote>".repeat(2000) + "</blockquote>".repeat(2000)],
  ["a list with items that never close", pad("<ul>", "<li>")],
];

describe("a hostile html letter through both readers", () => {
  for (const [name, html] of inputs) {
    it(`${name} passes htmlWords: no throw, under a second, answer within the cap`, () => {
      let answer = "";
      const ms = measure(`${name} (words)`, () => {
        answer = htmlWords(html);
      });
      expect(ms).toBeLessThan(BUDGET_MS);
      expect(answer.length).toBeLessThanOrEqual(HTML_WORDS_MAX);
    });
    it(`${name} passes htmlToPlainText: no throw, under a second`, () => {
      const ms = measure(`${name} (plain text)`, () => {
        htmlToPlainText(html);
      });
      expect(ms).toBeLessThan(BUDGET_MS);
    });
  }

  it("no hostile input was slow — the collector is empty, with milliseconds", () => {
    expect(slow).toEqual([]);
  });
});