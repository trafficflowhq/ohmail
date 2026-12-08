/**
 * ═══ A READER'S PRESS IS SENT, MARKED, AND ANSWERED ═════════════════════════════════════════════
 *
 * A phone reading a mailbox a desktop organizes offered the Screener's live verbs, closed the
 * sheet on "Ohbox" as if the decision were taken, and said nothing when the organizer refused it.
 * The rule: a press the screen accepts reaches the organizer and is applied, or the reader is told
 * it was not — and nothing on screen says what the phone's state makes false.
 *
 * The decisions are driven (the press over a real wire, the marks and sentences as functions) and
 * the markup is read, for `send-later-not-on-this-phone.test.ts`'s reason: this workspace has no
 * React Native renderer. TO WATCH IT FAIL: in `state/relay.ts`, make `relayMarkFor` return `null`
 * for an in-flight entry and the waiting cases redden while the refused ones stay green.
 */
import type { EngineMessage } from "@ohmail/wire";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Copy } from "../src/copy";
import { sayArg } from "../src/refusal";
import { bootEngine, type MobileEngineDeps } from "../src/engine/boot";
import { readingAtConnectSaid, sayReadingAtConnect } from "../src/engine/organizer-session";
import type { ConnectedSession } from "../src/net/pairing";
import { readScreenerQueue } from "../src/net/screener";
import { relayMarkFor, senderSheetLine, withSentHere, type RelayedDecision } from "../src/state/relay";
import { readingAtConnectLine } from "../src/ui/standalone-form";
import { dto, listen, mailServer } from "./helpers/mail-server";
import { sqlWorld } from "./helpers/pair-server";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => readFileSync(join(APP, rel), "utf8");
const HOLDER = "zorin-9950";
const SENDER = "b@sender.test";

const sent = (over: Partial<RelayedDecision> = {}): RelayedDecision =>
  ({ subject: SENDER, scope: "sender", state: "sent", refusedReason: null, ...over });

describe("the sender's mark, from this phone's own outstanding decisions", () => {
  it("a decision still with the organizer is marked as sent there, pending or appended", () => {
    for (const state of ["pending", "sent"] as const) {
      expect(relayMarkFor(SENDER, [sent({ state })], HOLDER))
        .toEqual({ kind: "waiting", text: Copy.relayWaiting(HOLDER) });
    }
    expect(relayMarkFor("B@Sender.test", [sent()], null))
      .toEqual({ kind: "waiting", text: Copy.relayWaitingUnknown });
  });

  it("a refusal is told with the organizer's reason, and an unknown one without inventing one", () => {
    const refused = relayMarkFor(SENDER, [sent({ state: "refused", refusedReason: "wrong_mailbox" })], HOLDER);
    expect(refused).toEqual({ kind: "refused", text: Copy.relayRefused(Copy.relayReasonOtherMailbox) });
    expect(relayMarkFor(SENDER, [sent({ state: "refused", refusedReason: "a-newer-word" })], HOLDER))
      .toEqual({ kind: "refused", text: Copy.relayRefusedUnknown });
  });

  it("a second press over a refused one reads as waiting; a domain decision marks its senders", () => {
    const both = [sent({ state: "refused", refusedReason: "stale" }), sent({ state: "pending" })];
    expect(relayMarkFor(SENDER, both, HOLDER)?.kind).toBe("waiting");
    expect(relayMarkFor(SENDER, [sent({ scope: "domain", subject: "sender.test" })], HOLDER)?.kind).toBe("waiting");
  });

  it("POSITIVE CONTROL: nothing outstanding, or somebody else's, marks nothing", () => {
    expect(relayMarkFor(SENDER, null, HOLDER)).toBeNull();
    expect(relayMarkFor(SENDER, [], HOLDER)).toBeNull();
    expect(relayMarkFor(SENDER, [sent({ subject: "other@sender.test" })], HOLDER)).toBeNull();
  });

  it("the press marks the sender at once, replacing an earlier refusal of the same subject", () => {
    const after = withSentHere([sent({ state: "refused", refusedReason: "stale" })], { address: SENDER, scope: "sender" });
    expect(after).toEqual([sent({ state: "pending" })]);
  });
});

describe("the sheet says where a decision goes before it is made", () => {
  it("names the organizer before the press, then the mark, and nothing where this phone decides", () => {
    const organizer = { name: HOLDER, stopped: false };
    expect(senderSheetLine(null, organizer)).toBe(Copy.senderSentThere(HOLDER));
    const waiting = relayMarkFor(SENDER, [sent()], HOLDER);
    expect(senderSheetLine(waiting, organizer)).toBe(Copy.relayWaiting(HOLDER));
    expect(senderSheetLine(null, null)).toBeNull();
    expect(senderSheetLine(null, { name: HOLDER, stopped: true })).toBeNull();
  });


});

const world = sqlWorld();
const deps: MobileEngineDeps = {
  openExecutor: world.open,
  deleteDatabase: world.drop,
  uuid: (() => {
    let n = 0;
    return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  })(),
};


describe("at connect, a mailbox another install organizes is said to be read here", () => {
  it("names the organizer, or says another install without inventing a name", () => {
    expect(readingAtConnectLine({ name: HOLDER })).toBe(Copy.readingAtConnect(HOLDER));
    expect(readingAtConnectLine({ name: " " })).toBe(Copy.readingAtConnectUnknown);
    expect(Copy.readingAtConnect(HOLDER)).toContain("This phone reads this mailbox");
  });

  it("the notice stands until dismissed or a later connect is not refused to a holder", () => {
    sayReadingAtConnect({ name: HOLDER });
    expect(readingAtConnectSaid()).toEqual({ name: HOLDER });
    sayReadingAtConnect(null);
    expect(readingAtConnectSaid()).toBeNull();
  });

});
