/**
 * Google's calendar list: a custom label that holds only blank space is no label, so the calendar
 * keeps Google's own name; a real custom label is kept as it stands. No request leaves the process.
 */
import { intlZones } from "@ohmail/cal-core";
import { expect, it } from "vitest";
import { makeReader } from "../src/google/index.js";
import type { Connection, Credential } from "../src/port.js";
import type { HttpPort } from "../src/request/index.js";

const CALENDARS = "https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=250";

const bearer = (token: string): Credential => ({
  kind: "bearer",
  accessToken: async () => ({ ok: true, token }),
});
const signedIn = (): Connection => ({ provider: "google", credential: bearer("t1"), start: null });

it("keeps Google's own name when the custom label is only blank space", async () => {
  const http: HttpPort = {
    async request(url) {
      if (url !== CALENDARS) throw new Error(`the test serves nothing at ${url}`);
      const body = new TextEncoder().encode(
        JSON.stringify({
          items: [
            { id: "cal0", summary: "Team", summaryOverride: "  ", accessRole: "reader" },
            { id: "cal1", summary: "Team", summaryOverride: "Work", accessRole: "reader" },
          ],
        }),
      );
      return { arrived: true, status: 200, header: () => null, body, location: null, url, hops: 0 };
    },
  };
  const reader = makeReader({ http, clock: { now: () => 0 }, zones: intlZones() });
  const answer = await reader.listCalendars(signedIn(), new AbortController().signal);
  expect(answer.ok).toBe(true);
  if (!answer.ok) throw new Error("the list was refused");
  expect(answer.value.map((c) => c.name)).toEqual(["Team", "Work"]);
});
