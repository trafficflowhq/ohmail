/**
 * A CalDAV server that capitalizes the comp name attribute (NAME, Name) still takes events: the
 * attribute key is matched case-insensitively and only the value is uppercased for the comparison.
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

/** One home listing entry: one component, its name attribute written the way the server writes it. */
const response = (href: string, displayname: string, attribute: string) =>
  `<response><href>${href}</href><propstat><prop>` +
  `<resourcetype><collection/><c:calendar/></resourcetype><displayname>${displayname}</displayname>` +
  `<current-user-privilege-set/>` +
  `<c:supported-calendar-component-set><c:comp ${attribute}/></c:supported-calendar-component-set>` +
  `</prop><status>HTTP/1.1 200 OK</status></propstat></response>`;

const parsed = readMultistatus(
  new TextEncoder().encode(
    `<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">` +
      response("/home/0/", "School", 'NAME="VEVENT"') +
      response("/home/1/", "Work", 'Name="vevent"') +
      response("/home/2/", "Tasks", 'name="VTODO"') +
      response("/home/3/", "Gym", 'name="VEVENT"') +
      `</multistatus>`,
  ),
);

describe("a CalDAV server that capitalizes the component attribute", () => {
  it("keeps the event calendars whatever the casing of the name attribute", async () => {
    if (!parsed.ok) throw new Error(parsed.reason);
    vi.mocked(askDiscovery).mockResolvedValue({
      ok: true,
      url: HOME,
      answer: parsed.value,
      retryAfterMs: null,
    });
    const found = await calendarsOf(session, HOME, PRINCIPAL);
    if (!found.ok) throw new Error(found.reason);
    expect(found.calendars.map((cal) => cal.name)).toEqual(["School", "Work", "Gym"]);
  });
});
