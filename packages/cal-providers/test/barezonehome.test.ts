/**
 * A server may give the zone definition without wrapping it in a calendar of its own. A text that
 * holds nothing but the zone component still names the zone; one wrapped in a calendar names it too.
 */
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

const BARE_ZONE = [
  "BEGIN:VTIMEZONE",
  "TZID:America/New_York",
  "BEGIN:STANDARD",
  "DTSTART:19701101T020000",
  "TZOFFSETFROM:-0400",
  "TZOFFSETTO:-0500",
  "END:STANDARD",
  "END:VTIMEZONE",
  "",
].join("\r\n");

const WRAPPED_ZONE = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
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

/** One home listing: a bare zone definition beside the same zone wrapped in a calendar, no separate zone name. */
const response = (href: string, displayname: string, zoneText: string) =>
  `<response><href>${href}</href><propstat><prop>` +
  `<resourcetype><collection/><c:calendar/></resourcetype><displayname>${displayname}</displayname>` +
  `<current-user-privilege-set/>` +
  `<c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>` +
  `<c:calendar-timezone>${zoneText}</c:calendar-timezone>` +
  `</prop><status>HTTP/1.1 200 OK</status></propstat></response>`;

const parsed = readMultistatus(
  new TextEncoder().encode(
    `<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">` +
      response("/home/0/", "Cedar", BARE_ZONE) +
      response("/home/1/", "Oak", WRAPPED_ZONE) +
      `</multistatus>`,
  ),
);

describe("a calendar whose zone the server supplies bare", () => {
  it("reads the zone from a definition with no calendar around it", async () => {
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

  it("reads the same zone when the definition is wrapped in a calendar", async () => {
    if (!parsed.ok) throw new Error(parsed.reason);
    vi.mocked(askDiscovery).mockResolvedValue({
      ok: true,
      url: HOME,
      answer: parsed.value,
      retryAfterMs: null,
    });
    const found = await calendarsOf(session, HOME, PRINCIPAL);
    if (!found.ok) throw new Error(found.reason);
    expect(found.calendars[1]!.zone).toBe("America/New_York");
  });
});
