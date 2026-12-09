/**
 * THE AWAY SWITCH SAYS WHAT IS SAVED, ON THE PHONE TOO.
 *
 * The line under the On/Off segments read the segment's position, so "On. Replies to new mail"
 * stood over a responder that was still off until Save, and Back dropped the edit in silence.
 * The rules are pure (`src/ui/away-form.ts`) and driven as data; the screen's wiring to them is
 * read from its source, the way the other phone screens are held (`send-later-not-on-this-phone`).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DECKS } from "../src/copy";
import {
  awayFailedLine, awaySavedUntil, awayStatedLine, awayUnsaved, awayUnsavedLine, type AwayRow,
} from "../src/ui/away-form";
import web from "../../webapp/messages/en.json";


const off: AwayRow = {
  enabled: false, body: "Back Monday", startsAt: null, endsAt: null,
  audience: "screened_in", throttle: "per_day", piles: ["INBOX"], updatedAt: "t0",
};
const on: AwayRow = { ...off, enabled: true };

describe("the line states the saved row", () => {
  it("a saved OFF reads Off whatever the segment says; a saved ON reads On; no read, no line", () => {
    expect(awayStatedLine(off)).toBe(DECKS.en.awayOff);
    expect(awayStatedLine(on)).toBe(DECKS.en.awayOn);
    expect(awayStatedLine(null)).toBeNull();
  });

});

describe("an unsaved change is named, and leaving with one asks", () => {
  it("switching on over a saved OFF is unsaved, and says the responder stays off", () => {
    expect(awayUnsaved(off, { enabled: true, body: "Back Monday", endsAt: null })).toBe(true);
    expect(awayUnsavedLine(off)).toBe(DECKS.en.awayUnsavedStillOff);
    expect(awayUnsavedLine(on)).toBe(DECKS.en.awayUnsavedStillOn);
  });

  it("the message and the end date are edits too", () => {
    expect(awayUnsaved(off, { enabled: false, body: "Back Tuesday", endsAt: null })).toBe(true);
    expect(awayUnsaved(off, { enabled: false, body: "Back Monday", endsAt: "2036-01-01T22:59:59.999Z" })).toBe(true);
  });

  it("CONTROL: the stored row is no change — an emptied message is the absent one, an instant by its time", () => {
    expect(awayUnsaved(off, { enabled: false, body: "Back Monday", endsAt: null })).toBe(false);
    expect(awayUnsaved({ ...off, body: null }, { enabled: false, body: "  ", endsAt: null })).toBe(false);
    const at = "2036-01-01T22:59:59.999Z";
    expect(awayUnsaved({ ...off, endsAt: at }, { enabled: false, body: "Back Monday", endsAt: "2036-01-01T23:59:59.999+01:00" })).toBe(false);
    expect(awayUnsaved(null, { enabled: true, body: "x", endsAt: null })).toBe(false);
  });

});

describe("the end date and a failed save speak for the SAVED row (REVIEW-026 H1, H2)", () => {
  const NOW = new Date("2026-10-09T12:00:00.000Z");
  const later = "2036-09-14T21:59:59.999Z";
  it("'On until' only while the saved row is on; a saved OFF with a stored date says nothing", () => {
    expect(awaySavedUntil({ ...off, endsAt: later }, NOW)).toBeNull();
    expect(awaySavedUntil({ ...on, endsAt: later }, NOW)).toBe("onUntil");
    expect(awaySavedUntil({ ...on, endsAt: "2020-01-02T23:59:59.000Z" }, NOW)).toBe("expired");
    expect(awaySavedUntil(on, NOW)).toBeNull();
    expect(awaySavedUntil(null, NOW)).toBeNull();
  });



});

describe("the sentences are the web's", () => {
  it("word for word in English, and present in German", () => {
    expect(DECKS.en.awayUnsavedStillOff).toBe(web.away.unsavedStillOff);
    expect(DECKS.en.awayUnsavedStillOn).toBe(web.away.unsavedStillOn);
    expect(DECKS.en.awayLeaveAsk).toBe(web.away.leaveAsk);
    expect(DECKS.en.awayLeaveDiscard).toBe(web.away.leaveDiscard);
    expect(DECKS.en.awayLeaveKeep).toBe(web.away.leaveKeep);
    expect(DECKS.de.awayLeaveDiscard).toBe("Änderungen verwerfen");
  });
});
