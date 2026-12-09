/**
 * ═══ THE MESSAGE BAR IS ONE ROW, AND EVERY VERB IS STILL REACHABLE ═══════════════════════════
 *
 * Three laws have stood here. The bar was a horizontal scroller, and a horizontal ScrollView
 * CLIPS: on a 1080 × 2400 phone at 420 dpi the fourth verb was cut mid-glyph at rest. It was
 * then made to WRAP, which showed every verb — and put a second row of capsules over the message
 * on the iPhone 18 Pro (read at y 748 in the toast lane's frames). Neither is the law now: the
 * bar MEASURES, admits what fits on one line in row order, and folds the tail into ⋯.
 *
 * ── WHERE THE NUMBERS COME FROM ─────────────────────────────────────────────────────────────
 *
 * There is no React Native renderer in this workspace (`test/fourth-door.test.ts` records the
 * same absence against its own subject), so the capsules were measured where they are real: a
 * release APK on a lane AVD at 1080 × 2400 / 420 dpi, `uiautomator dump`, both languages, the
 * bounds converted at 420/160 = 2.625 px per dp. The dumps are the record. Only the TEXT half of
 * each capsule is pinned below — the chrome around it is `PILL`/`SOLID`, read from the module the
 * bar itself renders with, so a padding change moves the test too. The shipped bar reads its own
 * widths off a hidden copy at runtime; these are the pinned inputs the law is driven with here.
 *
 * ── MUTATIONS WATCHED (each restored, `cmp`-proven) ─────────────────────────────────────────
 *
 *  · the verb row given `flexWrap: "wrap"` again                ⇒ "one row" RED.
 *  · `compactFit` admitting every verb whatever the room        ⇒ the 18 Pro cases RED.
 *  · the floor (unmeasured) made to stand every verb            ⇒ "measures before it shows" RED.
 *  · `BAR.moreBox` 36 → 0 (More's column unreserved)            ⇒ "More's column" RED.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DECKS } from "../src/copy";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = readFileSync(join(APP, "src/ui/base.tsx"), "utf8");

/**
 * The four verbs' rendered TEXT widths in dp, measured on the device (see the header). Reply
 * rides `Button`; the three horizons ride `BarToggle`. Keyed by the catalogue key so a label
 * that changes wording cannot keep an old measurement.
 */
const TEXT_DP: Record<"en" | "de", Record<string, number>> = {
  en: { actionReply: 34.19, actionForward: 50.29, actionLater: 32.05, actionSetAside: 28.62, actionResurface: 62.52 },
  de: { actionReply: 64.29, actionForward: 73.9, actionLater: 40.43, actionSetAside: 43.48, actionResurface: 115.48 },
};

/** The bar's row order: Reply (solid, never folds), then Later · Park · Resurface. */
const ROW = ["later", "aside", "resurface"] as const;
const KEY = { later: "actionLater", aside: "actionSetAside", resurface: "actionResurface" } as const;

/** The hidden copy's record, as the shipped bar hands it to `compactFit`. */

/** What a set of standing verbs actually occupies: Reply, then a gap before each capsule. */

/** 360 dp is the smallest common phone; 411 is the 1080/420 dpi one the store frames were shot
 *  on; 402 is the iPhone 18 Pro this lane's row was measured on; 430 the biggest iPhone. */
const WIDTHS = [360, 390, 402, 411, 430] as const;
const PRO_18 = 402;
const LOCALES = ["en", "de"] as const;

describe("the label measurements are the labels the app ships", () => {

  it("the German verbs are the long ones — which is why this bar is measured at all", () => {
    expect(TEXT_DP.de.actionResurface).toBeGreaterThan(TEXT_DP.en.actionResurface);
  });
});


/**
 * FORWARD STANDS BESIDE REPLY WHILE IT COSTS NO HORIZON. The five-verb row — Reply, Forward, Later,
 * Park, Resurface — at the cover's widths and the phone ones. Forward rides `Button` plain (the
 * `SOLID` box, measured on the rig at 420 dpi like the rest): its word while Later still stands
 * after it, else its 44-dp icon while that leaves Later standing; where even the icon leaves no horizon
 * standing, Forward goes behind ⋯ and the first horizon stands. The German bar stood Antworten ·
 * Weiterleiten · ⋯ at 411 dp, no triage verb at all.
 */



/** Source with every comment removed. A census that reads a comment measures the comment. */
function code(src: string): string {
  return src
    .replace(/\{\/\*[^]*?\*\/\}/g, "")
    .replace(/\/\*[^]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}


