import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Copy } from "../src/copy";

/**
 * ═══ THE PHONE'S RESURFACE TIME — PARITY WITH THE WEBAPP STRIP (mail 0110) ═════════════════
 * Three halves, all owed here: a time can be chosen, the chosen one becomes the default, and it
 * is SHOWN before anybody decides. A horizon carries the wall clock it BOOKED (`ResurfaceHorizon`)
 * — the same composition the webapp's `format.ts` uses, so the two platforms resolve a clock
 * change the same way; the zone is an argument in the cases that test one, never the machine's.
 * The SHEET's half is read off its source (the `action-parity.test.ts` idiom): this suite has no
 * renderer, and each needle is a control position. Red on: `hour: 9` restored in `horizonOn`;
 * `detail` taken off the chosen time again rather than the horizon's; the `chosen !== storedHhmm`
 * guard inverted.
 */

const src = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");





describe("the sheet states the time before anybody decides", () => {




  it("the phone's word for the time is the webapp's own", () => {
    const en = JSON.parse(src("../../webapp/messages/en.json")) as { ohbox: Record<string, string> };
    expect(Copy.resurfaceTime).toBe(en.ohbox.resurfaceTime);
  });
});
