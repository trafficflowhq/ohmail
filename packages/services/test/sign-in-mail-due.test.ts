import { describe, expect, it } from "vitest";
import { readSignInMailSwitch, signInMailDue, signInMailKind, type StandingRefusal } from "../src/index.js";

/**
 * WHICH REFUSED MAILBOXES A MAIL NAMES, as one pure rule over what is kept of each: two refused tries an hour apart,
 * the first at the start date or after it, each mailbox once and once more in a reminder, and three days between any
 * two mails to one account.
 */
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The first refused try; every time below counts from it. */
const T = Date.UTC(2026, 11, 14, 10, 58);
const at = (ms: number) => new Date(T + ms);
const SINCE = at(-10 * DAY);

const refused = (id: string, first = 0, last = first + HOUR, over: Partial<StandingRefusal> = {}): StandingRefusal => ({
  id, address: `${id}@brightloom.example`, provider: "gmail", byPassword: true,
  firstRefusedAt: at(first), lastRefusedAt: at(last), mailedAt: null, remindedAt: null, ...over,
});
const due = (boxes: StandingRefusal[], last: number | null, now: number, since = SINCE) =>
  signInMailDue(boxes, last === null ? null : at(last), at(now), since).map((m) => m.id);

describe("which refused mailboxes are named now", () => {
  it("two tries an hour apart, to the millisecond, whatever the clock says", () => {
    expect(due([refused("ana", 0, HOUR - 1)], null, 90 * DAY)).toEqual([]);
    expect(due([refused("ana", 0, HOUR)], null, HOUR)).toEqual(["ana"]);
    expect(due([refused("ana", 0, 0)], null, 90 * DAY)).toEqual([]);
  });

  it("the start date judges the first try: at it is named, a millisecond before never", () => {
    expect(due([refused("ana")], null, HOUR, at(0))).toEqual(["ana"]);
    expect(due([refused("ana")], null, 9 * DAY, at(1))).toEqual([]);
    expect(due([refused("old", -20 * DAY, 0), refused("ana")], null, HOUR)).toEqual(["ana"]);
  });

  it("nothing for three days after any mail to the account, then what is due by then", () => {
    const named = refused("ana", 0, HOUR, { mailedAt: at(HOUR) });
    const ben = refused("ben", 5 * HOUR);
    for (const now of [2 * HOUR, DAY, HOUR + 3 * DAY - 1]) expect(due([named, ben], HOUR, now), String(now)).toEqual([]);
    expect(due([named, ben], HOUR, HOUR + 3 * DAY)).toEqual(["ana", "ben"]);
  });

  it("a mailbox reminded of is never named again", () => {
    const done = refused("ana", 0, HOUR, { mailedAt: at(HOUR), remindedAt: at(HOUR + 3 * DAY) });
    expect(due([done], HOUR + 3 * DAY, 400 * DAY)).toEqual([]);
    expect(due([done, refused("ben", 30 * DAY)], HOUR + 3 * DAY, 31 * DAY)).toEqual(["ben"]);
  });

  it("the reminder says only what was said before; one new mailbox makes it a first mail", () => {
    const named = { mailedAt: at(0) };
    expect(signInMailKind([named, named])).toBe("sign_in_reminder");
    expect(signInMailKind([named, { mailedAt: null }])).toBe("sign_in_refused");
  });
});

describe("the switch", () => {
  const ON = new Date(T).toISOString();
  it("off unless it says a word it knows", () => {
    for (const word of [undefined, "off"] as const) expect(readSignInMailSwitch(word, ON)).toEqual({ mode: "off" });
  });
  it("counts and sends alike only beside a start date that is an instant, past or future", () => {
    for (const mode of ["log", "send"] as const) {
      expect(readSignInMailSwitch(mode, ON)).toEqual({ mode, since: new Date(T) });
      expect(readSignInMailSwitch(mode, ` ${at(900 * DAY).toISOString()} `)).toEqual({ mode, since: at(900 * DAY) });
      for (const none of [undefined, null, "", "  "]) expect(readSignInMailSwitch(mode, none)).toEqual({ mode: "refused", why: "not_set" });
      const noDay = new Date(Date.UTC(2026, 1, 27)).toISOString().replace("-27", "-30");
      for (const bad of ["2026-12-14", "yesterday", "1797245880000", noDay]) {
        expect(readSignInMailSwitch(mode, bad), bad).toEqual({ mode: "refused", why: "not_an_instant" });
      }
    }
  });
});
