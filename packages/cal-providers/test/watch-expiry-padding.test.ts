/**
 * Google padding the expiry text of a watch answer with whitespace around the digits: the channel
 * is kept, while digits with a space inside them stay unreadable. Tested against an in-memory
 * port: no request leaves the process, and every id and word here is made up.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { makeNotices } from "../src/google/notices.js";
import type { Connection, NoticeChannelAsk } from "../src/port.js";
import type { HttpResponse, HttpPort } from "../src/request/index.js";

const NOW = Date.UTC(2026, 10, 17, 9);
const EXPIRY = 1794992400000;
const never = new AbortController().signal;

const signedIn: Connection = {
  provider: "google",
  start: null,
  credential: { kind: "bearer", accessToken: async () => ({ ok: true, token: "short-lived" }) },
};

const ask: NoticeChannelAsk = {
  id: "one",
  address: "https://api.notices.example.test/calendar/notices/google",
  word: () => "a-word-only-this-channel-knows-0123456789abc",
  untilMs: NOW + 172800000,
};

/** The port that answers every watch with the given expiration, keeping nothing else. */
function world(expiration: unknown): ReturnType<typeof makeNotices> {
  const http: HttpPort = {
    request: async (url) => {
      const body = new TextEncoder().encode(JSON.stringify({ id: "one", resourceId: "cal", expiration }));
      const answer: HttpResponse = {
        arrived: true,
        status: 200,
        header: () => null,
        body,
        location: null,
        url,
        hops: 0,
      };
      return answer;
    },
  };
  return makeNotices({ http, clock: { now: () => NOW }, zones: intlZones() });
}

const open = (expiration: unknown) => world(expiration).open(signedIn, { id: "work" }, ask, never);

describe("Google pads the expiry of a watch answer", () => {
  it("keeps the channel when the expiry text carries surrounding whitespace", async () => {
    const opened = await open(` ${EXPIRY}\t`);
    expect(opened).toEqual({ ok: true, value: { id: "one", resourceId: "cal", expiresAtMs: EXPIRY } });
  });

  it("keeps the channel when the expiry is a number", async () => {
    const opened = await open(EXPIRY);
    expect(opened).toEqual({ ok: true, value: { id: "one", resourceId: "cal", expiresAtMs: EXPIRY } });
  });

  it("refuses an expiry text with a space inside the digits", async () => {
    const opened = await open("17949 92400000");
    expect(opened.ok).toBe(false);
    expect(opened.ok === false && opened.reason).toBe("unreadable");
  });
});
