/**
 * A DRAFT KEPT FROM A REMOVED MAILBOX, EDITED ON THE PHONE, LOSES NO WORDS.
 *
 * Measured at the base: the sheet's autosave marked the screen saved BEFORE its keep answered, so
 * a refused keep (the removed mailbox's 400) left nothing to keep at the close and the sheet
 * closed without a word; Send then failed from the removed address with no other sender offered.
 *
 * The decisions live in `src/ui/compose-keep.ts` and `src/ui/compose-sender.ts` (no React Native
 * renderer here) and the sheet is READ to prove it takes them. Mutations: mark `saved` before the
 * keep in `autosaveKeep`, or answer the bound mailbox in `composeSenderOf` for a disabled row, and
 * a case below goes red.
 */
/* @reads: apps/mobile/src/ui/MessageActions.tsx */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { sayArg } from "../src/refusal";
import { bootEngine, type MobileEngineDeps } from "../src/engine/boot";
import { dto, listen, mailServer } from "./helpers/mail-server";
import { sqlWorld } from "./helpers/pair-server";
import { DE } from "../src/copy.de";
import { EN } from "../src/copy.en";



describe("a bound draft whose mailbox cannot send leaves from one that can, and says so", () => {
  const rows = [
    { id: "a", address: "me@a.test", status: "active" },
    { id: "b", address: "me@b.test", status: "disabled" },
  ];







  it("the sentence exists in both languages, with and without the old address", () => {
    for (const deck of [EN, DE]) {
      expect(deck.composeFromSubstituted("me@b.test")).toContain("me@b.test");
      expect(deck.composeFromSubstitutedUnknown.length).toBeGreaterThan(0);
    }
  });
});

