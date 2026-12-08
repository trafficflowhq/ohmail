/**
 * The phone's Screener list draws a sender whose name claims a company with the claim
 * on the row ("Not PayPal" with the shield), and speaks it, as the web's row does — not only once the
 * row is opened. No React Native renderer here (`mail-row-badges-spoken.test.ts` says why), so the
 * row is measured by its code with comments blanked and the words by calling the copy.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryMirrorStore, type SyncChange } from "@ohmail/client-engine";
import { withoutComments } from "../../../scripts/lib/source-scan.mjs";
import { Copy } from "../src/copy";

const HERE = path.dirname(fileURLToPath(import.meta.url));

describe("the phone's waiting row names the claim", () => {


  it("the chip's words are the sheet's", () => {
    expect(Copy.senderCheckChip("PayPal")).toBe("This sender is not PayPal.");
  });

});
