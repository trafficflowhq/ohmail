/**
 * THE LETTER FRAMES THE SHELL'S PAGE DRAWS RUN NO SCRIPT. A letter's frame shares the page's origin (so its links and
 * its height can be read), and the page's origin is the one the bridge listens to: a frame that may run script could
 * post to native as the page. Native drops a post from any frame but the main one, and this holds the second ring:
 * both letter frames' sandboxes are the reading set, token for token, and never name scripts, forms or navigation.
 */
import { describe, expect, it } from "vitest";
import { FRAME_SANDBOX } from "../packages/letter-body/src/MessageBody";
import { LETTER_SANDBOX } from "@ohmail/ui/mail";

const tokens = (sandbox: string) => new Set(sandbox.split(/\s+/).filter(Boolean));
const READING = ["allow-popups", "allow-popups-to-escape-sandbox", "allow-same-origin"];
const NEVER = ["allow-scripts", "allow-forms", "allow-modals", "allow-top-navigation", "allow-top-navigation-by-user-activation", "allow-downloads"];

describe("the letter frames' sandboxes", () => {
  it.each([["the reader's frame", FRAME_SANDBOX], ["the designed letter's frame", LETTER_SANDBOX]])("%s is the reading set and runs nothing", (_name, sandbox) => {
    const held = tokens(sandbox);
    expect([...held].sort()).toEqual(READING);
    for (const token of NEVER) expect(held.has(token), token).toBe(false);
  });
});
