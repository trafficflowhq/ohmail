/**
 * EVERY OHBOX LINE ON THE PHONE FOLLOWS THE LIVE CLAIM (the desktop case's phone twin, and
 * the same on a paired phone). After the desktop handed a mailbox back, the strip said nothing
 * organizes it while the connect notice above still named the desktop and the knock below offered
 * "N new senders waiting · Screener", until a restart; and a paired phone never drew a gap offer its
 * server counted. The decisions are driven here through the real `claimHere`; that the screens use
 * them is read off the route, since this workspace has no React Native renderer (`fourth-door.test.ts`).
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { DECKS } from "../src/copy";
import { EN } from "../src/copy.en";
import { claimHere, readingAtConnectLine, readingAtConnectNow } from "../src/ui/standalone-form";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = (rel: string): string => readFileSync(join(APP, rel), "utf8");

const DESKTOP = "omarchy";
const here = (holderState: "held" | "stopped" | "none" | null) => ({
  organizing: false, releaseRequestedAt: null,
  heldBy: { name: DESKTOP, standDownReason: "organized_elsewhere:local", holderState },
});
const SAID = { name: DESKTOP };

describe("the connect notice follows the claim the strip reads", () => {
  it("names the desktop while it holds the mailbox, and drops once it hands it back — no restart", () => {
    const before = readingAtConnectNow(SAID, claimHere(here("held")));
    expect(before && readingAtConnectLine(before)).toBe(EN.readingAtConnect(DESKTOP));
    // The same session, one look later: the desktop released, the look reads nobody.
    expect(readingAtConnectNow(SAID, claimHere(here("none"))), "the notice outlived the hand-back").toBeNull();
    expect(readingAtConnectNow(SAID, claimHere(here("stopped"))), "a holder that stopped organizes nothing").toBeNull();
  });

  it("names the holder the claim names now, and an unnamed one by the unnamed sentence", () => {
    expect(readingAtConnectNow(SAID, { k: "theirs", name: "Studio Mac", kind: "local" })).toEqual({ name: "Studio Mac" });
    expect(readingAtConnectLine(readingAtConnectNow(SAID, { k: "theirsUnnamed", kind: "local" })!)).toBe(EN.readingAtConnectUnknown);
  });

  it("this phone organizing it, our own hand-back, a pause and a blocked gate drop it too", () => {
    expect(readingAtConnectNow(SAID, claimHere({ organizing: true, releaseRequestedAt: null, heldBy: null }))).toBeNull();
    expect(readingAtConnectNow(SAID, claimHere({ organizing: false, releaseRequestedAt: null, heldBy: null }, "idle", true))).toBeNull();
    expect(readingAtConnectNow(SAID, { k: "parked" })).toBeNull();
    expect(readingAtConnectNow(SAID, { k: "blocked", reason: "meta_folder_full", holding: false })).toBeNull();
  });

  it("CONTROL: a claim not read yet keeps what the connect said, and nothing said stays nothing", () => {
    expect(readingAtConnectNow(SAID, claimHere({ organizing: null, releaseRequestedAt: null, heldBy: null }))).toEqual(SAID);
    expect(readingAtConnectNow(null, claimHere(here("held")))).toBeNull();
    expect(readingAtConnectNow(SAID, null), "a paired session has no claim here").toBeNull();
  });
});


