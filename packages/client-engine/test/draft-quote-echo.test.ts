import { QUOTED_HISTORY_ATTRIBUTE } from "@trafficflow/core/outbound-text";
import { describe, expect, it } from "vitest";
import { requireDraftQuoteEcho } from "../src/adapters/draft-quote-echo.js";

const quote = (words: string) => `<p>Yes.</p><blockquote ${QUOTED_HISTORY_ATTRIBUTE}="edited">${words}</blockquote>`;
/** What the check says of an answer: nothing at once, nothing after a parse, or the refusal's code. */
async function said(written: unknown, echoed: unknown): Promise<string> {
  try {
    const parse = requireDraftQuoteEcho(written, echoed, "row");
    if (parse === undefined) return "kept, at once";
    await parse;
    return "kept";
  } catch (error) {
    return (error as { code?: string }).code ?? "?";
  }
}

describe("the server's answer to a draft with an edited quote", () => {
  it.each([
    ["no quote was edited", "<p>Yes.</p>", undefined, "kept, at once"],
    ["the answer repeats it", quote("Tea &amp; cake"), quote("Tea &amp; cake"), "kept, at once"],
    ["another spelling of the same words", quote("Tea &amp; cake<br>at four"), quote("Tea &#38; cake<br/>at four"), "kept"],
    ["other words in it", quote("Tea at four"), quote("Tea at five"), "draft_unsaved"],
    ["the quote is gone", quote("Tea at four"), "<p>Yes.</p>", "draft_unsaved"],
    ["no answer to the words at all", quote("Tea at four"), undefined, "draft_unsaved"],
  ])("%s", async (_, written, echoed, verdict) => {
    expect(await said(written, echoed)).toBe(verdict);
  });
});
