/**
 * After a server refresh, a listing may hand back a blank or incomplete zone definition before a
 * usable one. The zone must be read from the later definition in the same answer, and a separate
 * zone name stays ahead of any definition.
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
  "DTSTART:20261101T020000",
  "TZOFFSETFROM:-0400",
  "TZOFFSETTO:-0500",
  "END:STANDARD",
  "END:VTIMEZONE",
  "",
].join("\r\n");

const propstat = (inner: string) =>
  `<propstat><prop>${inner}</prop><status>HTTP/1.1 200 OK</status></propstat>`;
const definition = (text: string) => `<c:calendar-timezone>${text}</c:calendar-timezone>`;

/** One home listing: the first success block carries the props, `rest` adds later success blocks. */
const response = (href: string, displayname: string, props: string, ...rest: readonly string[]) =>
  `<response><href>${href}</href>` +
  propstat(
    `<resourcetype><collection/><c:calendar/></resourcetype><displayname>${displayname}</displayname>` +
      `<current-user-privilege-set/>` +
      `<c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>` +
      props,
  ) +
  rest.join("") +
  `</response>`;

const parsed = readMultistatus(
  new TextEncoder().encode(
    `<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">` +
      response("/home/0/", "Cedar", definition(""), propstat(definition(BARE_ZONE))) +
      response("/home/1/", "Oak", definition("BEGIN:VTIMEZONE"), propstat(definition(BARE_ZONE))) +
      response(
        "/home/2/",
        "Birch",
        `<c:calendar-timezone-id>Europe/Zurich</c:calendar-timezone-id>` + definition(""),
        propstat(definition(BARE_ZONE)),
      ) +
      `</multistatus>`,
  ),
);

async function listing() {
  if (!parsed.ok) throw new Error(parsed.reason);
  vi.mocked(askDiscovery).mockResolvedValue({
    ok: true,
    url: HOME,
    answer: parsed.value,
    retryAfterMs: null,
  });
  const found = await calendarsOf(session, HOME, PRINCIPAL);
  if (!found.ok) throw new Error(found.reason);
  return found.calendars;
}

describe("a calendar whose zone arrives in a later block of the same answer", () => {
  it("reads the zone from the later definition after a blank one", async () => {
    const calendars = await listing();
    expect(calendars).toHaveLength(3);
    expect(calendars[0]!.zone).toBe("America/New_York");
  });

  it("reads the zone after an incomplete definition", async () => {
    const calendars = await listing();
    expect(calendars[1]!.zone).toBe("America/New_York");
  });

  it("keeps the zone name ahead of any definition, and lists the zones in order", async () => {
    const calendars = await listing();
    expect(calendars[2]!.zone).toBe("Europe/Zurich");
    expect(calendars.map((c) => c.zone)).toEqual(["America/New_York", "America/New_York", "Europe/Zurich"]);
  });
});
