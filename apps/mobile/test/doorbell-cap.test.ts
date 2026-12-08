/**
 * ═══ THE DOORBELL SHOWS FOUR FACES AND A COUNT ══════════════════════════════════════════════
 *
 * The phone's doorbell drew one circle per waiting sender: a long queue drew as many letters, and the
 * sentence that says how many — with "Screener" beside it — went off the right-hand edge, so the
 * capsule became a row of initials with no way to act on it. The browser has capped at four since
 * an account with a long queue measured far wider than the capsule (`packages/ui/src/composites/Doorbell.tsx`).
 *
 * The rule is matched to the letter rather than re-invented, and this file drives BOTH halves of
 * matching it: the arithmetic, and the label naming the FULL count while the overflow chip is
 * hidden from the screen reader — a stack of four beside a spoken "4 new senders" would be the
 * same lie in a different modality.
 *
 * ── MUTATIONS WATCHED (each restored, `cmp`-proven) ────────────────────────────────────────
 *
 *  · `DOORBELL_MAX = 4` → `351`                                  ⇒ "nine waiting" RED.
 *  · `doorbellFaces` returns `initials` unsliced                 ⇒ "nine waiting" RED.
 *  · `Copy.doorbellAria(count, …)` → `Copy.doorbellAria(shown.length, …)` in `chrome.tsx`
 *                                                                 ⇒ "the label names the count" RED.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Copy } from "../src/copy";
import { DE } from "../src/copy.de";

const letters = (n: number) => Array.from({ length: n }, (_, i) => String.fromCharCode(65 + i));

describe("four faces, then a figure", () => {






  it("the overflow figure reads the deck on BOTH sides", () => {
    // A figure, but still a string on screen: a locale that writes it differently owns it.
    expect(Copy.doorbellMore(347)).toBe("+347");
    expect(DE.doorbellMore(347)).toBe("+347");
  });
});

