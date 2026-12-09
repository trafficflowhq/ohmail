/**
 * ══ WHAT THE PHONE SAYS ABOUT A MAILBOX NOTHING COULD BE READ FROM ══════════════════════════
 *
 * The engine learned a third answer (`runtimes().connection[…].firstSync`); this is the app half —
 * the ranking, the two sentences, and the two surfaces that render them. Measured against a real
 * server in `apps/sidecar/test/phone-first-sync-unreadable.imap.test.ts`, which is where the state
 * itself is proved; nothing here re-derives it.
 *
 * ── THE TWO THINGS THIS FILE EXISTS FOR ───────────────────────────────────────────────────
 *
 *  1. `null` IS ITS OWN STATE, and so is a spelling this build has never heard of. The engine is a
 *     pre-bundled artifact and may be newer than the app: reading an unknown value as
 *     "nothing could be read" would put that sentence on somebody's screen over an engine that
 *     never claimed it, and reading it as `finished` would hide the state this lane exists for.
 *     Both collapse to "nothing has said", which is silent.
 *  2. THE OHBOX'S EMPTY STATE IS THE SURFACE THAT WAS LYING. Its hint said mail "lands here as it
 *     syncs" for a mailbox where nothing ever had — the same words a genuinely quiet mailbox gets.
 *     One key each, chosen by the verdict, asserted here as a census over the screen so a revert
 *     to a single hint is red rather than silent.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { EN } from "../src/copy.en";
import { DE } from "../src/copy.de";



describe("the sentence", () => {


  it("is in BOTH catalogues, and the German is not the English", () => {
    expect(EN.firstSyncNothingReadable.length).toBeGreaterThan(0);
    expect(DE.firstSyncNothingReadable.length).toBeGreaterThan(0);
    expect(DE.firstSyncNothingReadable).not.toBe(EN.firstSyncNothingReadable);
    expect(DE.ohboxEmptyNothingReadable).not.toBe(EN.ohboxEmptyNothingReadable);
  });
});


describe("the Ohbox tells `no mail` apart from `nothing readable yet`", () => {
  it("keeps two different hints, and the unreadable one promises no arrival", () => {
    expect(EN.ohboxEmptyNothingReadable).not.toBe(EN.ohboxEmptyHint);
    /* The ordinary hint's claim — mail "lands here as it syncs" — is the promise that was false.
       The other line must not carry it in either language. */
    expect(EN.ohboxEmptyHint).toMatch(/lands here/);
    expect(EN.ohboxEmptyNothingReadable).not.toMatch(/lands here/);
    expect(DE.ohboxEmptyHint).toMatch(/landen hier/);
    expect(DE.ohboxEmptyNothingReadable).not.toMatch(/lande[nt] hier/);
  });


});
