/**
 * A contact's appointments across both spellings of an international domain: the card may hold the Unicode name
 * while the calendar stores the punycode host (or the other way round), and both must be found as one person.
 * The whole local part, plus tags included, still has to match exactly.
 */
import { describe, expect, it } from "vitest";
import { intlZones, plainDate } from "@ohmail/cal-core";
import { calendarOf, invitation, ZURICH } from "../invitations/fixtures.js";
import { occurrencesIn } from "../../../src/calendar/window.js";
import { comingUpOf } from "../../../src/calendar/beside/today.js";

const zones = intlZones();
const wrap = (record: ReturnType<typeof invitation>) => ({
  record,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});

const punyHost = "host@xn--bcher-kva.example";
const unicodeHost = "host@bücher.example";

function listed(...records: ReturnType<typeof invitation>[]) {
  return occurrencesIn({
    events: records.map(wrap),
    calendars: [calendarOf()],
    query: { from: plainDate(2026, 11, 16), to: plainDate(2026, 11, 19) },
    zone: ZURICH,
    zones,
  }).shown;
}

const now = { day: "2026-11-16", minute: 480, zone: ZURICH, zones };

const onTheSixteenth = invitation("book-one", "20261116", {
  organizer: { address: punyHost, name: null },
});
const invitedOnTheSeventeenth = invitation("book-two", "20261117", {
  invitees: [{ address: punyHost, name: null, role: "required", answer: "none" }],
});
const withAClubTag = invitation("book-three", "20261118", {
  organizer: { address: "host+club@xn--bcher-kva.example", name: null },
});

describe("one contact across both spellings of an international domain", () => {
  it("lists the events held under the punycode host for the Unicode name on the card", () => {
    const rows = comingUpOf(listed(onTheSixteenth, invitedOnTheSeventeenth), unicodeHost, 3, now);
    expect(rows.map((r) => r.id)).toEqual(["book-one", "book-two"]);
  });

  it("folds no look-alike digit or letter into another host", () => {
    const wideDigit = invitation("book-four", "20261116", {
      organizer: { address: "host@127.０.0.1", name: null },
    });
    const wideLetter = invitation("book-five", "20261117", {
      organizer: { address: "host@ｓhop.example", name: null },
    });
    const shown = listed(wideDigit, wideLetter);
    expect(comingUpOf(shown, "host@127.0.0.1", 3, now)).toEqual([]);
    expect(comingUpOf(shown, "host@shop.example", 3, now)).toEqual([]);
  });

  it("keeps the whole local part, so a plus tag is a different person in either spelling", () => {
    const shown = listed(onTheSixteenth, invitedOnTheSeventeenth, withAClubTag);
    expect(comingUpOf(shown, punyHost, 3, now).map((r) => r.id)).toEqual(["book-one", "book-two"]);
    expect(comingUpOf(shown, unicodeHost, 3, now).map((r) => r.id)).toEqual(["book-one", "book-two"]);
  });
});
