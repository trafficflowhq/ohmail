/**
 * Calendars whose server pads the event component name: a comp whose name attribute is written with
 * spaces around the token still takes events, so its calendar stays in the listing.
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

/** One home listing: three calendars, the first writing its event component name with spaces. */
const response = (href: string, displayname: string, name: string) =>
  `<response><href>${href}</href><propstat><prop>` +
  `<resourcetype><collection/><c:calendar/></resourcetype><displayname>${displayname}</displayname>` +
  `<current-user-privilege-set/>` +
  `<c:supported-calendar-component-set><c:comp name="${name}"/></c:supported-calendar-component-set>` +
  `</prop><status>HTTP/1.1 200 OK</status></propstat></response>`;

const parsed = readMultistatus(
  new TextEncoder().encode(
    `<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">` +
      response("/home/0/", "Cedar", " vevent ") +
      response("/home/1/", "Oak", "VEVENT") +
      response("/home/2/", "Tasks", "VTODO") +
      `</multistatus>`,
  ),
);

describe("a calendar whose server pads the event component name", () => {
  it("keeps the calendar whose comp name is written with spaces around the token", async () => {
    if (!parsed.ok) throw new Error(parsed.reason);
    vi.mocked(askDiscovery).mockResolvedValue({
      ok: true,
      url: HOME,
      answer: parsed.value,
      retryAfterMs: null,
    });
    const found = await calendarsOf(session, HOME, PRINCIPAL);
    if (!found.ok) throw new Error(found.reason);
    expect(found.calendars.map((cal) => cal.name)).toContain("Cedar");
  });

  it("lists the event calendars in the server's order, and not the task list", async () => {
    if (!parsed.ok) throw new Error(parsed.reason);
    vi.mocked(askDiscovery).mockResolvedValue({
      ok: true,
      url: HOME,
      answer: parsed.value,
      retryAfterMs: null,
    });
    const found = await calendarsOf(session, HOME, PRINCIPAL);
    if (!found.ok) throw new Error(found.reason);
    expect(found.calendars.map((cal) => cal.name)).toEqual(["Cedar", "Oak"]);
  });
});
