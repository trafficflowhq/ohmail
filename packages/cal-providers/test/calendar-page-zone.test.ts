/**
 * A page whose zone carries blanks: an event with a clock time keeps the calendar's zone read from
 * the page, and the list gives the zone back trimmed. No request leaves the process: the reader is
 * handed an in-memory request port that answers every address with the planted JSON.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { makeReader } from "../src/google/index.js";
import type { Connection, Credential } from "../src/port.js";
import type { HttpPort } from "../src/request/index.js";

const NOW = Date.UTC(2026, 10, 14, 12, 0, 0);
const firstPage = { limit: 250, cursor: null, window: null };
const never = new AbortController().signal;
const bearer = (token: string): Credential => ({
  kind: "bearer",
  accessToken: async () => ({ ok: true, token }),
});
const signedIn: Connection = { provider: "google", credential: bearer("t1"), start: null };

function portOver(json: unknown): HttpPort {
  const body = new TextEncoder().encode(JSON.stringify(json));
  return {
    async request(url) {
      return { arrived: true, status: 200, header: () => null, body, location: null, url, hops: 0 };
    },
  };
}

const readerOver = (json: unknown) =>
  makeReader({ http: portOver(json), clock: { now: () => NOW }, zones: intlZones() });

const calendarList = (timeZone: string) => ({
  items: [{ id: "cal", summary: "cal", accessRole: "owner", timeZone }],
});
const eventPage = (timeZone: string) => ({
  timeZone,
  nextSyncToken: "end",
  items: [
    {
      id: "lunch",
      status: "confirmed",
      updated: "2026-11-13T12:00:00.000Z",
      start: { dateTime: "2026-11-19T09:00:00" },
      end: { dateTime: "2026-11-19T10:00:00" },
    },
  ],
});
const WALL = { year: 2026, month: 11, day: 19, hour: 9, minute: 0, second: 0 };

async function readPage(timeZone: string) {
  return readerOver(eventPage(timeZone)).readChanges(signedIn, { id: "cal-1" }, null, firstPage, never);
}

describe("Google: a page that pads the calendar's default zone", () => {
  it("reads the padded page as a zoned start and trims the list's zone", async () => {
    const answer = await readPage(" Europe/Zurich ");
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.left).toEqual([]);
    const item = answer.value.items[0];
    expect(item?.kind).toBe("upsert");
    if (item?.kind !== "upsert") return;
    expect(item.event.start).toEqual({ kind: "zoned", wall: WALL, tzid: "Europe/Zurich" });

    const list = await readerOver(calendarList(" Europe/Zurich ")).listCalendars(signedIn, never);
    expect(list.ok).toBe(true);
    if (!list.ok) return;
    expect(list.value[0]?.zone).toBe("Europe/Zurich");
  });

  it("takes a page of spaces alone as no zone, a clean zone as its own", async () => {
    const blank = await readPage("   ");
    expect(blank.ok).toBe(true);
    if (!blank.ok) return;
    expect(blank.value.left).toEqual([]);
    const blankItem = blank.value.items[0];
    if (blankItem?.kind !== "upsert") return;
    expect(blankItem.event.start).toEqual({ kind: "floating", wall: WALL });

    const clean = await readPage("Europe/Zurich");
    expect(clean.ok).toBe(true);
    if (!clean.ok) return;
    const cleanItem = clean.value.items[0];
    if (cleanItem?.kind !== "upsert") return;
    expect(cleanItem.event.start).toEqual({ kind: "zoned", wall: WALL, tzid: "Europe/Zurich" });
  });
});
