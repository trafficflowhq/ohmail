/**
 * A calendar whose separate zone name is longer than one may be kept: the zone definition it also
 * carries still names a usable zone, so the calendar is read in that zone instead of none.
 */
import { MAX_ZONE_NAME_CHARS } from "@ohmail/cal-core";
import { describe, expect, it, vi } from "vitest";
import { askDiscovery, type Session } from "../src/caldav/ask.js";
import { readMultistatus } from "../src/caldav/multistatus.js";
import { calendarsOf } from "../src/caldav/report.js";

vi.mock("../src/caldav/ask.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/caldav/ask.js")>()),
  askDiscovery: vi.fn(),
}));

const HOME = "https://dav.example.test/home/";
const PRINCIPAL = "https://dav.example.test/principals/person/";
const session = { deps: {}, hosts: {} } as unknown as Session;

const ZONE_OF_NEW_YORK = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//ohmail//caldav test//EN",
  "BEGIN:VTIMEZONE",
  "TZID:America/New_York",
  "BEGIN:STANDARD",
  "DTSTART:19701101T020000",
  "TZOFFSETFROM:-0400",
  "TZOFFSETTO:-0500",
  "END:STANDARD",
  "END:VTIMEZONE",
  "END:VCALENDAR",
  "",
].join("\r\n");

/** One home listing: two event calendars, each keeping the zone definition and a separate zone name. */
const response = (href: string, displayname: string, zoneId: string) =>
  `<response><href>${href}</href><propstat><prop>` +
  `<resourcetype><collection/><c:calendar/></resourcetype><displayname>${displayname}</displayname>` +
  `<current-user-privilege-set/>` +
  `<c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>` +
  `<c:calendar-timezone-id>${zoneId}</c:calendar-timezone-id>` +
  `<c:calendar-timezone>${ZONE_OF_NEW_YORK}</c:calendar-timezone>` +
  `</prop><status>HTTP/1.1 200 OK</status></propstat></response>`;

const parsed = readMultistatus(
  new TextEncoder().encode(
    `<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">` +
      response("/home/0/", "Cedar", "Z".repeat(MAX_ZONE_NAME_CHARS + 1)) +
      response("/home/1/", "Oak", "Europe/Zurich") +
      `</multistatus>`,
  ),
);

describe("a calendar whose separate zone name is longer than one may be kept", () => {
  it("reads the zone its definition gives when the separate name is too long", async () => {
    if (!parsed.ok) throw new Error(parsed.reason);
    vi.mocked(askDiscovery).mockResolvedValue({
      ok: true,
      url: HOME,
      answer: parsed.value,
      retryAfterMs: null,
    });
    const found = await calendarsOf(session, HOME, PRINCIPAL);
    if (!found.ok) throw new Error(found.reason);
    expect(found.calendars).toHaveLength(2);
    expect(found.calendars[0]!.zone).toBe("America/New_York");
  });

  it("keeps a separate zone name that fits, as it is", async () => {
    if (!parsed.ok) throw new Error(parsed.reason);
    vi.mocked(askDiscovery).mockResolvedValue({
      ok: true,
      url: HOME,
      answer: parsed.value,
      retryAfterMs: null,
    });
    const found = await calendarsOf(session, HOME, PRINCIPAL);
    if (!found.ok) throw new Error(found.reason);
    expect(found.calendars).toHaveLength(2);
    expect(found.calendars[1]!.zone).toBe("Europe/Zurich");
  });
});
