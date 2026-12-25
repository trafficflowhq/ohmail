/**
 * Every reader of a stranger's line, fed one very long run of a single sign — alone, behind a head, and
 * with a letter after it. Each must answer in bounded time whatever the sign is: a reader that hangs on
 * a hostile run hangs on a real letter, and the letter arrived.
 */
import { describe, expect, it } from "vitest";
import { parseMailto, recipientParts } from "../src/mailto.js";
import { listPostAddresses } from "../src/list-address.js";
import { looksLikeHtmlPreview, snippetOfText } from "../src/message-preview.js";
import { cleanDisplayName, senderAddressOf } from "../src/mailbox-address.js";
import { mailDate } from "../src/mail-date.js";
import { headerLineText, strictAddresses } from "../src/address-header.js";
import { baseSubject, opensWithForwardPrefix, replySubject } from "../src/reply-subject.js";

/** The store-shaped header `listPostAddresses` reads: lower-cased name, own string array. */
const withListPost = (value: string) => ({ "list-post": [value] });

const READERS: [string, (text: string) => unknown][] = [
  ["parseMailto", (text) => parseMailto(`mailto:${text}`)],
  ["recipientParts", (text) => recipientParts(text)],
  ["listPostAddresses", (text) => listPostAddresses(withListPost(text))],
  ["snippetOfText", (text) => snippetOfText(text)],
  ["looksLikeHtmlPreview", (text) => looksLikeHtmlPreview(text)],
  ["cleanDisplayName", (text) => cleanDisplayName(text)],
  ["senderAddressOf", (text) => senderAddressOf(text)],
  ["mailDate", (text) => mailDate(text)],
  ["headerLineText", (text) => headerLineText(text)],
  ["replySubject", (text) => replySubject(text)],
  ["baseSubject", (text) => baseSubject(text)],
  ["opensWithForwardPrefix", (text) => opensWithForwardPrefix(text)],
  ["strictAddresses", (text) => strictAddresses(text)],
];

/** One sign, repeated to the length every run has, so the length is the only variable. */
function runOf(sign: string): string {
  return sign.repeat(Math.ceil(RUN_LENGTH / sign.length)).slice(0, RUN_LENGTH);
}

const RUN_LENGTH = 64_000;
const SIGNS = [" ", "\t", "a", "@", "<", ">", "\"", "(", ",", ";", "%", "*", "* ", "=?", "\r\n ", "Re: ", "%E4"];
const HEADS = ["", "Re", "a@b", "<", "\"", "(", "mailto:"];
const TAILS = ["", "x"];
const BUDGET_MS = 250;

describe("a long run of one sign answers at once, in every reader of a stranger's line", () => {
  it.each(READERS)("%s answers every long run at once", (name, read) => {
    const late: string[] = [];
    for (const sign of SIGNS) {
      const run = runOf(sign);
      for (const head of HEADS) {
        for (const tail of TAILS) {
          const label = `head ${JSON.stringify(head)}, sign ${JSON.stringify(sign)}, tail ${JSON.stringify(tail)}`;
          // A busy machine only ever adds time: a slow answer is asked for again, and the quickest of three counts.
          let ms = Infinity;
          try {
            for (let ask = 0; ask < 3 && ms > BUDGET_MS; ask++) {
              const started = performance.now();
              read(head + run + tail);
              ms = Math.min(ms, performance.now() - started);
            }
          } catch (error) {
            late.push(`${label}: threw ${error instanceof Error ? error.message : String(error)}`);
            continue;
          }
          if (ms > BUDGET_MS) late.push(`${label}: took ${Math.round(ms)} ms`);
        }
      }
    }
    expect(late).toEqual([]);
  }, 60_000);
});