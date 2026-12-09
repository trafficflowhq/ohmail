/**
 * THE OHBOX'S ORGANIZER STRIP — what the list says about this phone's claim, and where it says
 * nothing. The strip is the Settings card's own derivation (`claimHere`) worded with the card's
 * own label and note; these cases hold which arms draw and which verb they carry.
 */
import { describe, expect, it, vi } from "vitest";
import { MemoryMirrorStore, OhmailEngine, type EngineAdapter } from "@ohmail/client-engine";

import { DECKS } from "../src/copy";
import { DE } from "../src/copy.de";
import { EN } from "../src/copy.en";
import { answerGapLetters, readMailboxes } from "../src/net/mailboxes";
import { CLAIM_LAPSES_AFTER_MINUTES } from "../src/engine/standalone-door";
import { claimHere, scheduledNotHereSentence } from "../src/ui/standalone-form";
import type { PhoneMailbox } from "../src/net/mailboxes";

const facts = { stoppedHere: false, late: false, os: "android" } as const;
const here = (over: Partial<Parameters<typeof claimHere>[0]> = {}) => ({
  organizing: false, releaseRequestedAt: null, heldBy: null, ...over,
});

describe("the Ohbox strip follows the Settings card's claim", () => {



  /* THE OFFER, AGAINST THE PLATFORM LINES THE SAME DECK SHIPS (the send-later sentence's shape). One
     sentence covers both phones, so it may not borrow the iPhone's "while ohmail is open": Android
     keeps organizing behind its notification after ohmail leaves the screen. */
  it("THE OFFER is in both decks and says nothing the platform lines make false", () => {
    const en = DECKS.en.phoneFreeOffer;
    const de = DECKS.de.phoneFreeOffer;
    expect(de, "the German deck carries the English sentence").not.toBe(en);
    expect(DECKS.en.phoneStandaloneL1Ios, "the iOS line no longer says what this guard is derived from")
      .toContain("while ohmail is open");
    expect(en, "the offer claims the iOS rule on every platform").not.toContain("while ohmail is open");
    expect(DECKS.de.phoneStandaloneL1Ios, "the German iOS line moved").toContain("solange ohmail geöffnet");
    expect(de, "the German offer claims the iOS rule").not.toMatch(/solange ohmail (offen|geöffnet)/);
  });





});

describe("the gap offer on the list (mail 0151)", () => {
  const row = (o: { role: "organizer" | "reader" | null; gap?: number | null }) => ({
    id: `mb-${o.role}-${o.gap}`, address: "me@example.test", organizerRole: o.role, gapLetters: o.gap,
  });
  it("says the count and asks, in both decks", () => {
    expect(EN.gapLetters(2, "a@b.test")).toBe("2 letters arrived in a@b.test, and no device organized them. File them by your rules?");
    expect(EN.gapLetters(1, "a@b.test")).toContain("File it by your rules?");
    expect(DE.gapLetters(2, "a@b.test")).toBe("2 Mails sind in a@b.test angekommen, und kein Gerät hat sie organisiert. Nach deinen Regeln ablegen?");
  });
  /* Mail 0169 offers a letter another device took in before the holder's last pass reached it, so no
     sentence says nothing was organizing the mailbox when the letters arrived. */
  it("every sentence in both decks says no device organized the letters, never that none was organizing", () => {
    for (const [deck, said] of [[EN, "and no device organized"], [DE, "und kein Gerät hat sie organisiert"]] as const) {
      for (const s of [deck.gapLetters(1, "a@b.test"), deck.gapStrangers(2, "a@b.test"), deck.gapBoth(1, 2, "a@b.test")]) {
        expect(s).toContain(said);
        expect(s).not.toMatch(/while no device was organizing|während kein Gerät/);
      }
    }
  });
});

describe("the gap offer's strangers on the phone (mail 0158)", () => {
  const session = (rows: unknown[], sent: unknown[] = []) => ({
    profile: { origin: "https://srv.test", accountId: "a" },
    fetch: vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.body !== undefined) sent.push(JSON.parse(String(init.body)));
      return { status: init?.method === "POST" ? 202 : 200, json: async () => ({ items: rows }) } as unknown as Response;
    }),
  }) as never;



  it("the press carries the stranger count", async () => {
    const sent: unknown[] = [];
    expect(await answerGapLetters(session([], sent), "m1", { file: true, count: 0, strangers: 2 })).toBe("pressed");
    expect(sent).toEqual([{ file: true, count: 0, strangers: 2 }]);
  });

  it("names the Screener for strangers, never the rules, in both decks", () => {
    expect(EN.gapStrangers(2, "a@b.test")).toBe(
      "2 letters from senders you have not decided about arrived in a@b.test, and no device organized them. Put them in the Screener?");
    expect(EN.gapStrangers(1, "a@b.test")).not.toMatch(/rules/);
    expect(EN.gapBoth(1, 2, "a@b.test")).toMatch(/^1 letter for your rules and 2 from senders you have not decided about arrived in a@b\.test/);
    expect(DE.gapStrangers(1, "a@b.test")).toContain("In den Screener legen?");
    expect(DE.gapBoth(2, 1, "a@b.test")).toMatch(/^2 Mails für deine Regeln und 1 von einem Absender, über den du nie entschieden hast,/);
    expect(typeof EN.gapScreen).toBe("string");
    expect(typeof DE.gapScreen).toBe("string");
  });
});

/* ONE HOLDER FOR ONE PHONE: the banner, the sender sheet and the send-later sentence read the
   projection, and on a standalone world it follows the card. The rows can name this phone's own
   lapsed claim ("ohmail on a phone"); a free card is nothing organizing, never this phone. */
